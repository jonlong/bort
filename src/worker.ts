import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  acceptHostKey,
  type Connection,
  forgetHostKey,
  RemoteExecutionEnv,
  sshConnection,
  type SshTarget,
} from "@earendil-works/pi-env";

const run = promisify(execFile);

/** How long one read of the tailnet's view of the worker is reused. */
const NODE_CACHE_MS = 5_000;

interface TailnetNode {
  /** Tailscale's stable node ID. A recreated worker gets a new one. */
  readonly id: string;
  readonly sshHostKeys: readonly string[];
}

interface Live {
  readonly nodeId: string;
  readonly connection: Connection;
  /** Working directories already created on this node. */
  readonly dirs: Set<string>;
}

/**
 * One worker machine, reached with pi-env over Tailscale SSH.
 *
 * Host keys are never trusted on first use: before connecting, the keys Tailscale publishes for the node replace
 * whatever was stored. A recreated worker (new node ID, new keys) gets a fresh connection the same way.
 */
export class WorkerHost {
  readonly #target: SshTarget;
  #live: Live | undefined;
  #connecting: Promise<Live> | undefined;
  #node: { readonly at: number; readonly value: TailnetNode } | undefined;

  constructor(
    readonly name: string,
    knownHostsFile: string,
    private readonly log: (text: string) => void = () => {},
  ) {
    this.#target = { host: name, user: "root", knownHostsFile, hostKeyAlias: `pi-env-${name}` };
  }

  /** The node ID of the worker the current connection belongs to, once connected. */
  get nodeId(): string | undefined {
    return this.#live?.nodeId;
  }

  /** An environment rooted at `cwd` on the worker; the directory is created if it is missing. */
  async env(cwd: string, context: Context): Promise<ExecutionEnv> {
    const live = await this.#connect();
    const id = `pi-env:${this.name}`;
    if (!live.dirs.has(cwd)) {
      // Run from "/": a command cannot start in a directory that does not exist yet.
      const root = new RemoteExecutionEnv({ connection: live.connection, id, cwd: "/" });
      let output = "";
      const made = await root.exec(
        ["mkdir", "-p", "--", cwd],
        {
          onOutput: (text) => {
            output += text;
          },
        },
        context,
      );
      if (!made.ok) throw new Error(`Could not reach ${this.name}: ${made.error.message}`);
      if (made.value.exitCode !== 0) throw new Error(`Could not create ${cwd} on ${this.name}: ${output.trim()}`);
      live.dirs.add(cwd);
    }
    return new RemoteExecutionEnv({ connection: live.connection, id, cwd });
  }

  close(): void {
    this.#live?.connection.close();
    this.#live = undefined;
  }

  async #connect(): Promise<Live> {
    const node = await this.#tailnetNode();
    if (this.#live?.nodeId === node.id) return this.#live;
    // Concurrent tool calls share one connection attempt.
    this.#connecting ??= this.#open(node).finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #open(node: TailnetNode): Promise<Live> {
    if (this.#live !== undefined) {
      this.log(`${this.name} was replaced (node ${this.#live.nodeId} -> ${node.id}); reconnecting`);
      this.#live.connection.close();
      this.#live = undefined;
    }
    await forgetHostKey(this.#target);
    await acceptHostKey(
      this.#target,
      node.sshHostKeys.map((key) => `${this.#target.hostKeyAlias} ${key}`),
    );
    // A login shell: the worker's host setup (hwat) gives login shells the VM's own environment, which SSH sessions
    // do not inherit: the CA bundle paths and credential placeholders that git, gh, and npm need there.
    const { connection } = sshConnection({
      ...this.#target,
      loginShell: true,
      onLog: (text) => this.log(text.trimEnd()),
    });
    this.#live = { nodeId: node.id, connection, dirs: new Set() };
    return this.#live;
  }

  async #tailnetNode(): Promise<TailnetNode> {
    const cached = this.#node;
    if (cached !== undefined && Date.now() - cached.at < NODE_CACHE_MS) return cached.value;
    let status: { Peer?: Record<string, { HostName?: string; ID?: string; sshHostKeys?: string[] }> };
    try {
      const { stdout } = await run("tailscale", ["status", "--json"], { maxBuffer: 16 * 1024 * 1024 });
      status = JSON.parse(stdout);
    } catch (err: unknown) {
      throw new Error(`Could not read the tailnet status: ${err instanceof Error ? err.message : String(err)}`);
    }
    const peer = Object.values(status.Peer ?? {}).find((p) => p.HostName === this.name);
    if (peer?.ID === undefined) throw new Error(`${this.name} is not on the tailnet`);
    if (!peer.sshHostKeys?.length) throw new Error(`${this.name} does not have Tailscale SSH turned on`);
    const value = { id: peer.ID, sshHostKeys: peer.sshHostKeys };
    this.#node = { at: Date.now(), value };
    return value;
  }
}
