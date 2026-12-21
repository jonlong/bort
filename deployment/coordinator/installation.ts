import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BortConfig } from "../../src/core/config.js";

export interface Release { directory: string; commit: string }
export interface Receipt {
  role: "coordinator";
  sourceCommit: string;
  sourceDirectory: string;
  deploymentCommit: string;
  installedAt: string;
  previous?: Release;
}

/** The installed coordinator layout. No worker or infrastructure-host connection belongs here. */
export function installationPaths(root = "/") {
  const state = join(root, "var/lib/bort-install");
  return {
    state,
    receipt: join(state, "receipt.json"),
    operation: join(state, "update.json"),
    log: join(state, "update.log"),
    application: join(root, "opt/bort/application"),
    administration: join(root, "opt/bort/administration"),
    releases: join(root, "opt/bort/releases"),
    supervisor: join(root, "etc/supervisor/bort.conf"),
  };
}
export type InstallationPaths = ReturnType<typeof installationPaths>;

type CommandOptions = { cwd?: string; timeout?: number; stdoutFile?: string; env?: NodeJS.ProcessEnv; lockFd?: number };
export type Execute = (command: string, args: string[], options?: CommandOptions) => Promise<string>;

/** Bound subprocesses, retain diagnostics in the updater log, and never interpolate shell commands. */
export const execute: Execute = (command, args, options = {}) => new Promise((resolve, reject) => {
  console.error(`$ ${command} ${args.join(" ")}`);
  const output = options.stdoutFile ? openSync(options.stdoutFile, "wx", 0o600) : undefined;
  const child = spawn(command, args, {
    cwd: options.cwd, env: options.env ?? process.env,
    // A surviving command must keep the update lock if its parent is killed.
    stdio: ["ignore", output ?? "pipe", "pipe", ...(options.lockFd === undefined ? [] : [options.lockFd])],
    // Stop the whole build process tree on timeout, not just npm's parent.
    detached: true,
  });
  if (output !== undefined) closeSync(output);
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout?.on("data", (chunk: Buffer) => { stdout = (stdout + chunk.toString()).slice(-64 * 1024); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-64 * 1024); });
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ } }
  }, options.timeout ?? 120_000);
  child.once("error", error => { clearTimeout(timer); reject(error); });
  child.once("close", code => {
    clearTimeout(timer);
    if (code === 0 && !timedOut) resolve(stdout.trim());
    else reject(new Error(`${command} ${timedOut ? "timed out" : `exited ${code}`}: ${stderr || stdout}`));
  });
});

export async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

export function installedRelease(receipt: Receipt): Release {
  return { directory: receipt.sourceDirectory, commit: receipt.sourceCommit };
}

export class Installation {
  constructor(
    readonly config: Pick<BortConfig, "stateDir" | "sockPath">,
    readonly paths = installationPaths(),
    private readonly run: Execute = execute,
  ) {}

  async receipt(): Promise<Receipt> {
    const receipt = await readJson<Receipt>(this.paths.receipt);
    if (receipt.role !== "coordinator" || !receipt.sourceDirectory || !receipt.deploymentCommit) {
      throw new Error("Self-update requires a coordinator installed with update support. Use the hwat installation path first.");
    }
    return receipt;
  }

  async active(): Promise<string> { return realpath(this.paths.application); }

  async verify(release: Release): Promise<void> {
    const head = await this.run("git", ["rev-parse", "HEAD"], { cwd: release.directory });
    if (head !== release.commit || !/^[0-9a-f]{40}$/.test(head)) throw new Error("Release checkout does not match its recorded commit");
    const dirty = await this.run("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: release.directory });
    if (dirty) throw new Error(`Release has modified tracked files: ${release.directory}`);
  }

  async prepare(id: string, current: Release): Promise<Release> {
    const origin = await this.run("git", ["remote", "get-url", "origin"], { cwd: this.paths.administration });
    await mkdir(this.paths.releases, { recursive: true, mode: 0o700 });
    const directory = join(this.paths.releases, id);
    await this.run("git", ["clone", "--depth", "1", "--single-branch", "--branch", "main", "--", origin, directory]);
    const commit = await this.run("git", ["rev-parse", "HEAD"], { cwd: directory });
    await this.run("git", ["checkout", "--detach", commit], { cwd: directory });
    const release = { directory, commit };
    if (commit === current.commit) {
      await rm(directory, { recursive: true });
      return current;
    }
    await this.compatible(release);
    await this.run("npm", ["ci", "--no-audit", "--no-fund"], { cwd: directory, timeout: 600_000 });
    await this.run("npm", ["run", "build"], { cwd: directory, timeout: 600_000 });
    await this.verify(release);
    await this.run(process.execPath, [join(directory, "dist/src/cli.js"), "--help"]);
    return release;
  }

  async compatible(release: Release): Promise<void> {
    const requiredNode = (await readFile(join(release.directory, ".nvmrc"), "utf8")).trim();
    if (process.version !== `v${requiredNode}`) throw new Error(`Release needs Node ${requiredNode}; use hwat to update the installed environment`);
    // These files describe the installed environment, not the replaceable application.
    // Conservatively require installation if they change, rather than rerunning bootstrap during chat.
    for (const path of ["setup.sh", "deployment/install", "deployment/coordinator"]) {
      const tree = (cwd: string) => this.run("git", ["rev-parse", `HEAD:${path}`], { cwd });
      if (await tree(release.directory) !== await tree(this.paths.administration)) {
        throw new Error(`Installed deployment requirements changed (${path}); use the hwat installation path`);
      }
    }
  }

  async backup(id: string): Promise<void> {
    const directory = join(this.paths.state, "backups");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.run(process.execPath, [join(this.paths.administration, "dist/src/cli.js"), "backup"], {
      stdoutFile: join(directory, `${id}.tar`), timeout: 120_000,
      env: { ...process.env, BORT_STATE_DIR: this.config.stateDir },
    });
  }

  async select(release: Release): Promise<void> {
    const temporary = `${this.paths.application}.${randomUUID()}`;
    try {
      await symlink(release.directory, temporary);
      await rename(temporary, this.paths.application);
    } finally { await unlink(temporary).catch(() => {}); }
  }

  async service(action: "stop" | "start"): Promise<void> {
    const args = ["-c", this.paths.supervisor];
    try { await this.run("supervisorctl", [...args, action, "bort"], { timeout: 60_000 }); }
    catch (error) {
      // STOPPED/EXITED/FATAL are safe to activate over, including after a failed startup.
      if (action !== "stop") throw error;
      let status = "";
      try { status = await this.run("supervisorctl", [...args, "status", "bort"]); }
      catch (statusError) { status = String(statusError); }
      if (!/\bbort\s+(STOPPED|EXITED|FATAL)\b/.test(status)) throw error;
    }
  }

  async ready(timeout = 60_000): Promise<void> {
    const deadline = Date.now() + timeout;
    let lastError: unknown;
    do {
      try {
        const status = await this.run("supervisorctl", ["-c", this.paths.supervisor, "status", "bort"], { timeout: Math.min(5000, Math.max(1, deadline - Date.now())) });
        if (!/^bort\s+RUNNING\b/.test(status)) throw new Error(status);
        await this.run(process.execPath, [join(this.paths.administration, "dist/deployment/coordinator/probe.js"), this.config.sockPath], {
          timeout: Math.min(5000, Math.max(1, deadline - Date.now())),
        });
        return;
      } catch (error) { lastError = error; }
      if (Date.now() < deadline) await delay(Math.min(250, deadline - Date.now()));
    } while (Date.now() < deadline);
    throw new Error(`Coordinator did not become ready: ${String(lastError)}`);
  }

  async record(release: Release, previous: Release, deploymentCommit: string): Promise<void> {
    await atomicJson(this.paths.receipt, {
      role: "coordinator", sourceCommit: release.commit, sourceDirectory: release.directory,
      deploymentCommit, installedAt: new Date().toISOString(), previous,
    } satisfies Receipt);
  }
}
