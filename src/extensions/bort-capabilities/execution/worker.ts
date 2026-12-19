import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv, sshConnection, type Connection } from "@earendil-works/pi-env";

const exec = promisify(execFile);
export interface WorkerExecution {
  environment(workspace: string, cwd: string, context: Context): Promise<ExecutionEnv>;
  close(): void;
}

type Peer = { ID: string; HostName: string; DNSName: string; sshHostKeys?: string[] };

export interface AuthenticatedWorker {
  readonly host: string;
  readonly nodeId: string;
  readonly identity: string;
  readonly knownHostsFile: string;
  readonly hostKeyAlias: string;
}

/** Trust the tailnet's authenticated host keys, never keys scanned from the SSH endpoint. */
export function workerIdentity(status: { Peer?: Record<string, Peer> }, host: string): Peer {
  const peers = Object.values(status.Peer ?? {}).filter(p => p.HostName === host || p.DNSName.replace(/\.$/, "") === host);
  if (peers.length !== 1 || !peers[0].ID || !peers[0].sshHostKeys?.length) {
    throw new Error(`No unique Tailscale SSH identity for ${host}`);
  }
  const peer = peers[0];
  if (peer.sshHostKeys!.some(key => !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+$/.test(key))) {
    throw new Error(`Invalid Tailscale SSH host keys for ${host}`);
  }
  return peer;
}

async function resolveAuthenticatedWorker(options: { host: string; knownHostsFile: string }): Promise<AuthenticatedWorker & { hostKeys: string[] }> {
  const { stdout } = await exec("tailscale", ["status", "--json"], { timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
  const peer = workerIdentity(JSON.parse(stdout), options.host);
  return {
    host: options.host,
    nodeId: peer.ID,
    identity: JSON.stringify([peer.ID, peer.sshHostKeys]),
    knownHostsFile: options.knownHostsFile,
    hostKeyAlias: "bort-execution-worker",
    hostKeys: peer.sshHostKeys!,
  };
}

async function writeKnownHosts(worker: AuthenticatedWorker & { hostKeys: string[] }): Promise<void> {
  await mkdir(dirname(worker.knownHostsFile), { recursive: true, mode: 0o700 });
  const temporary = `${worker.knownHostsFile}.${process.pid}.tmp`;
  await writeFile(temporary, worker.hostKeys.map(key => `${worker.hostKeyAlias} ${key}\n`).join(""), { mode: 0o600 });
  await rename(temporary, worker.knownHostsFile);
}

export async function updateWorkerInstallation(
  options: { host: string; knownHostsFile: string }, sourceCommit: string, script: string,
): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error("Worker update requires a full 40-character commit");
  const worker = await resolveAuthenticatedWorker(options);
  await writeKnownHosts(worker);
  await new Promise<void>((resolve, reject) => {
    const child = spawn("ssh", [
      "-o", "BatchMode=yes",
      "-o", "StrictHostKeyChecking=yes",
      "-o", `UserKnownHostsFile=${worker.knownHostsFile}`,
      "-o", `HostKeyAlias=${worker.hostKeyAlias}`,
      `root@${worker.host}`,
      "bash", "-s", "--", sourceCommit,
    ], { stdio: ["pipe", "inherit", "inherit"] });
    child.once("error", reject);
    child.once("close", code => code === 0
      ? resolve()
      : reject(new Error(`Worker update failed with SSH exit code ${code ?? "unknown"}`)));
    const input = createReadStream(script);
    input.once("error", reject);
    input.pipe(child.stdin);
  });
}

/** Coordinator-side adapter only. Provisioning the execution host is not its responsibility. */
export function createWorkerExecution(options: { host: string; knownHostsFile: string }): WorkerExecution {
  let connection: Connection | undefined;
  let identity = "";
  let nodeId = "";
  let closed = false;
  let pending: Promise<void> = Promise.resolve();
  const refresh = async () => {
    if (closed) throw new Error("Worker execution is closed");
    const authenticated = await resolveAuthenticatedWorker(options);
    if (connection && authenticated.identity === identity) return;
    // This file is exclusively ours. Replacement is atomic and uses only authenticated tailnet keys.
    await writeKnownHosts(authenticated);
    connection?.close();
    connection = sshConnection({
      host: authenticated.host,
      user: "root",
      knownHostsFile: authenticated.knownHostsFile,
      hostKeyAlias: authenticated.hostKeyAlias,
    }).connection;
    identity = authenticated.identity;
    nodeId = authenticated.nodeId;
  };

  return {
    async environment(workspace, cwd, context) {
      const next = pending.then(refresh);
      pending = next.catch(() => {});
      await next;
      const env = new RemoteExecutionEnv({ connection: connection!, id: `bort-worker:${nodeId}`, cwd });
      const made = await env.createDir(workspace, { recursive: true }, context);
      if (!made.ok) throw new Error(`Cannot prepare worker workspace: ${made.error.message}`);
      return env;
    },
    close() { closed = true; connection?.close(); },
  };
}
