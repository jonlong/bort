import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from "@earendil-works/pi-ai";

type AuthFileData = Record<string, Credential>;

/**
 * File-backed CredentialStore keyed by provider ID. Read-modify-write is serialized within this
 * process so concurrent OAuth refreshes cannot race; each write replaces only its provider's entry.
 * There is no cross-process lock (Pi uses one): only the daemon refreshes, and logins write once.
 */
export class FileCredentialStore implements CredentialStore {
  readonly #filePath: string;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.#filePath = filePath;
  }

  async read(providerId: string, _options?: AuthOperationOptions): Promise<Credential | undefined> {
    const data = await this.#readAll();
    return data[providerId];
  }

  async list(_options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    const data = await this.#readAll();
    return Object.entries(data).map(([providerId, cred]) => ({
      providerId,
      type: cred.type,
    }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    _options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.#serialize(async () => {
      const current = (await this.#readAll())[providerId];
      const next = await fn(current);
      if (next !== undefined) {
        // `fn` may wait on the network (an OAuth refresh). Re-read so another process's write
        // for a different provider, such as `bort login` beside a running daemon, survives.
        const data = await this.#readAll();
        data[providerId] = next;
        await this.#writeAll(data);
        return next;
      }
      return current;
    });
  }

  async delete(providerId: string, _options?: AuthOperationOptions): Promise<void> {
    await this.#serialize(async () => {
      const data = await this.#readAll();
      if (providerId in data) {
        delete data[providerId];
        await this.#writeAll(data);
      }
    });
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#writeChain.then(task, task);
    this.#writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #readAll(): Promise<AuthFileData> {
    try {
      const raw = await readFile(this.#filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as AuthFileData;
      }
      return {};
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return {};
      }
      throw err;
    }
  }

  async #writeAll(data: AuthFileData): Promise<void> {
    await mkdir(dirname(this.#filePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${this.#filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, this.#filePath);
  }
}
