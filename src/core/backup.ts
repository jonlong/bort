import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { backup, DatabaseSync } from "node:sqlite";
import type { BortConfig } from "./config.js";

const FORMAT_VERSION = 1;
// Optional state carried when present: credentials and the installation's stable device ID.
const OPTIONAL_FILES: Readonly<Record<string, (config: BortConfig) => string>> = {
  "auth.json": config => config.authPath,
  "device-id": config => config.deviceIdPath,
  "mcp.json": config => join(config.stateDir, "mcp.json"),
};
const ALLOWED_FILES = new Set<string>(["manifest.json", "bort.sqlite", ...Object.keys(OPTIONAL_FILES)]);

interface BackupManifest {
  readonly formatVersion: number;
  readonly timestamp: string;
  readonly files: readonly string[];
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function isServeRunning(sockPath: string): Promise<boolean> {
  if (!(await fileExists(sockPath))) return false;
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(sockPath);
    const done = (running: boolean) => {
      socket.destroy();
      resolve(running);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

function runCommand(
  cmd: string,
  args: string[],
  options: { stdout?: "pipe" | "inherit"; captureStdout?: boolean } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["ignore", options.stdout ?? "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    if (options.captureStdout && child.stdout) {
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
    }
    if (child.stderr) {
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
    }
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}: ${stderr.trim()}`));
      }
    });
  });
}

/**
 * `bort backup`: writes a consistent tar archive of bort's state to stdout.
 * Safe to run while `bort serve` is active. Logs go to stderr only.
 */
export async function runBackup(config: BortConfig): Promise<void> {
  if (!(await fileExists(config.dbPath))) {
    throw new Error(`Database not found at ${config.dbPath}`);
  }

  const stageDir = await mkdtemp(join(tmpdir(), "bort-backup-"));
  await chmod(stageDir, 0o700);

  try {
    const destDb = join(stageDir, "bort.sqlite");
    const sourceDb = new DatabaseSync(config.dbPath, { readOnly: true });
    try {
      await backup(sourceDb, destDb);
    } finally {
      sourceDb.close();
    }
    await chmod(destDb, 0o600);

    const files = ["manifest.json", "bort.sqlite"];

    for (const [name, statePath] of Object.entries(OPTIONAL_FILES)) {
      const source = statePath(config);
      if (!(await fileExists(source))) continue;
      const dest = join(stageDir, name);
      await copyFile(source, dest);
      await chmod(dest, 0o600);
      files.push(name);
    }

    const manifest: BackupManifest = {
      formatVersion: FORMAT_VERSION,
      timestamp: new Date().toISOString(),
      files,
    };
    const manifestPath = join(stageDir, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

    // Stream tar archive directly to stdout; nothing else may touch stdout.
    await runCommand("tar", ["-cf", "-", "-C", stageDir, ...files], { stdout: "inherit" });
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

function validateTarListing(listing: string): string[] {
  const lines = listing
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    throw new Error("Backup archive is empty");
  }

  const found: string[] = [];
  for (const line of lines) {
    // GNU tar -tvf format: "-rw------- user/group size date time name"
    const typeChar = line[0];
    if (typeChar !== "-") {
      throw new Error(`Archive contains non-regular file entry: ${line}`);
    }
    // Extract the filename (6th+ whitespace-separated field)
    const match = line.match(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/);
    if (!match) {
      throw new Error(`Could not parse tar entry: ${line}`);
    }
    const rawName = match[1]!;
    if (rawName.includes(" -> ")) {
      throw new Error(`Archive contains link entry: ${rawName}`);
    }
    if (rawName.startsWith("/") || rawName.split("/").includes("..")) {
      throw new Error(`Archive contains unsafe path: ${rawName}`);
    }
    const normalized = rawName.startsWith("./") ? rawName.slice(2) : rawName;
    if (!ALLOWED_FILES.has(normalized)) {
      throw new Error(`Archive contains unexpected file: ${rawName}`);
    }
    found.push(normalized);
  }

  if (!found.includes("manifest.json")) {
    throw new Error("Archive is missing manifest.json");
  }
  if (!found.includes("bort.sqlite")) {
    throw new Error("Archive is missing bort.sqlite");
  }
  return found;
}

function verifySqliteIntegrity(dbPath: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check;").all() as Array<{ integrity_check?: string }>;
    if (rows.length !== 1 || rows[0]?.integrity_check !== "ok") {
      throw new Error(`SQLite integrity_check failed: ${JSON.stringify(rows)}`);
    }
  } finally {
    db.close();
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
}

/**
 * `bort restore`: reads a backup tar archive from stdin, validates it fully,
 * and atomically replaces state in $STATE. Refuses if `bort serve` is running.
 */
export async function runRestore(config: BortConfig): Promise<void> {
  if (await isServeRunning(config.sockPath)) {
    throw new Error(`Refusing to restore: bort serve is currently running (${config.sockPath})`);
  }

  const parentDir = dirname(config.stateDir);
  await mkdir(parentDir, { recursive: true });
  const stageDir = await mkdtemp(join(parentDir, ".bort-restore-"));
  await chmod(stageDir, 0o700);

  try {
    const archivePath = join(stageDir, "archive.tar");
    await pipeline(process.stdin, createWriteStream(archivePath, { mode: 0o600 }));

    // Validate archive entries before extracting anything.
    const { stdout: listing } = await runCommand("tar", ["-tvf", archivePath], {
      captureStdout: true,
    });
    const entries = validateTarListing(listing);

    const extractDir = join(stageDir, "extracted");
    await mkdir(extractDir, { mode: 0o700 });
    await runCommand("tar", ["-xf", archivePath, "-C", extractDir]);

    // Validate manifest.json
    const manifestRaw = await readFile(join(extractDir, "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw) as Partial<BackupManifest>;
    if (manifest.formatVersion !== FORMAT_VERSION) {
      throw new Error(`Unsupported backup formatVersion: ${String(manifest.formatVersion)}`);
    }

    // Validate SQLite integrity before touching $STATE
    const extractedDb = join(extractDir, "bort.sqlite");
    verifySqliteIntegrity(extractedDb);
    await chmod(extractedDb, 0o600);

    const optional = Object.entries(OPTIONAL_FILES).filter(([name]) => entries.includes(name));
    for (const [name] of optional) await chmod(join(extractDir, name), 0o600);

    // Ensure $STATE exists with 0700, clear stale WAL/SHM/sock, and atomically swap files in.
    await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
    await chmod(config.stateDir, 0o700);

    await unlinkIfExists(`${config.dbPath}-wal`);
    await unlinkIfExists(`${config.dbPath}-shm`);
    await unlinkIfExists(config.sockPath);

    await rename(extractedDb, config.dbPath);
    for (const [name, statePath] of optional) await rename(join(extractDir, name), statePath(config));

    console.error(`Restored bort state into ${config.stateDir}`);
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}
