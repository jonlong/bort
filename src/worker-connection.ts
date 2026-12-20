import { execFile } from "node:child_process";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

const exec = promisify(execFile);
type Peer = { ID: string; HostName: string; DNSName: string; sshHostKeys?: string[] };

/** Coordinator-side access to the configured host, shared by execution and deployment. */
export function loadWorkerConnectionConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { host: env.BORT_WORKER_HOST || "bort-worker", knownHostsFile: join(stateDir, "worker-known-hosts") };
}

export interface AuthenticatedWorker {
  readonly host: string;
  readonly nodeId: string;
  readonly identity: string;
  readonly knownHostsFile: string;
  readonly hostKeyAlias: string;
  readonly hostKeys: readonly string[];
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

export async function resolveAuthenticatedWorker(options: { host: string; knownHostsFile: string }): Promise<AuthenticatedWorker> {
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

export async function writeKnownHosts(worker: AuthenticatedWorker): Promise<void> {
  await mkdir(dirname(worker.knownHostsFile), { recursive: true, mode: 0o700 });
  const temporary = `${worker.knownHostsFile}.${randomUUID()}.tmp`;
  await writeFile(temporary, worker.hostKeys.map(key => `${worker.hostKeyAlias} ${key}\n`).join(""), { mode: 0o600 });
  await rename(temporary, worker.knownHostsFile);
}
