import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";

const execute = promisify(execFile);

/** Optional host-owned controller; standalone installs keep on-demand startup. */
async function controlService(action: "start" | "stop" | "restart"): Promise<boolean> {
  const controller = process.env.BORT_SERVICE_CONTROLLER;
  if (!controller) return false;
  await execute(controller, [action], { timeout: 60000 });
  return true;
}

export interface DaemonStatus {
  readonly running: boolean;
  readonly pid?: number;
  readonly sockPath: string;
  readonly logPath: string;
}

export async function isSocketLive(sockPath: string, timeoutMs = 500): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(sockPath);
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export async function readLivePid(config: BortConfig): Promise<number | undefined> {
  try {
    const raw = (await readFile(config.pidPath, "utf8")).trim();
    const pid = Number.parseInt(raw, 10);
    return isPidAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

export async function getDaemonStatus(config: BortConfig): Promise<DaemonStatus> {
  const [running, pid] = await Promise.all([isSocketLive(config.sockPath), readLivePid(config)]);
  return {
    running,
    pid,
    sockPath: config.sockPath,
    logPath: config.logPath,
  };
}

async function acquireStartLock(lockPath: string, timeoutMs = 10_000): Promise<() => Promise<void>> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const fh = await open(lockPath, "wx", 0o600);
      await fh.writeFile(`${process.pid}\n`);
      await fh.close();
      return async () => {
        await unlink(lockPath).catch(() => {});
      };
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
        throw err;
      }
      // Clear stale lock (> 30s old or dead owner PID).
      try {
        const info = await stat(lockPath);
        const ownerRaw = (await readFile(lockPath, "utf8")).trim();
        const ownerPid = Number.parseInt(ownerRaw, 10);
        const stale = Date.now() - info.mtimeMs > 30_000 || !isPidAlive(ownerPid);
        if (stale) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for daemon start lock (${lockPath})`);
      }
      await delay(100);
    }
  }
}

/**
 * Ensures `bort serve` is running and accepting connections on `config.sockPath`.
 * Spawns a detached background daemon logging to `config.logPath` if not already running.
 * Returns `true` if a new daemon was spawned, `false` if one was already running.
 */
export async function ensureDaemonRunning(config: BortConfig, timeoutMs = 15_000): Promise<boolean> {
  if (await isSocketLive(config.sockPath)) {
    return false;
  }

  await ensureDirs(config);
  const releaseLock = await acquireStartLock(config.lockPath, timeoutMs);
  try {
    if (await isSocketLive(config.sockPath)) {
      return false;
    }

    if (!await controlService("start")) {
      const entryScript = process.argv[1];
      if (!entryScript) throw new Error("Cannot determine bort CLI entry script to spawn daemon");
      const nodeArgs: string[] = ["--disable-warning=ExperimentalWarning"];
      if (entryScript.endsWith(".ts")) nodeArgs.push("--experimental-strip-types");
      nodeArgs.push(entryScript, "serve");
      const logFh = await open(config.logPath, "a", 0o600);
      try {
        const child = spawn(process.execPath, nodeArgs, {
          detached: true,
          stdio: ["ignore", logFh.fd, logFh.fd],
          env: process.env,
        });
        child.unref();
      } finally {
        await logFh.close();
      }
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await isSocketLive(config.sockPath, 300)) {
        return true;
      }
      await delay(100);
    }

    throw new Error(`bort serve did not become ready within ${timeoutMs}ms (see ${config.logPath})`);
  } finally {
    await releaseLock();
  }
}

export async function stopDaemon(config: BortConfig, timeoutMs = 8_000): Promise<boolean> {
  if (await controlService("stop")) return true;
  const pid = await readLivePid(config);
  const live = await isSocketLive(config.sockPath);
  if (!pid && !live) {
    return false;
  }
  if (!pid) {
    throw new Error(
      `Socket ${config.sockPath} is live, but no running PID was found in ${config.pidPath}`,
    );
  }

  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid) && !(await isSocketLive(config.sockPath, 200))) {
      return true;
    }
    await delay(100);
  }

  throw new Error(`Timed out waiting for bort serve (pid ${pid}) to stop`);
}

export async function restartDaemon(config: BortConfig): Promise<void> {
  if (await controlService("restart")) {
    await ensureDaemonRunning(config);
    return;
  }
  await stopDaemon(config);
  await ensureDaemonRunning(config);
}

export async function readDaemonLogs(config: BortConfig, maxLines = 80): Promise<string> {
  try {
    const content = await readFile(config.logPath, "utf8");
    const lines = content.split("\n");
    return lines.slice(-maxLines).join("\n");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return `(no log file at ${config.logPath})`;
    }
    throw err;
  }
}
