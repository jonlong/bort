import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { loadWorkerConnectionConfig, resolveAuthenticatedWorker, writeKnownHosts } from "../worker-connection.js";

const exec = promisify(execFile);

async function runWorkerScript(name: "apply" | "status", args: string[], stateDir: string) {
  const script = await readFile(new URL(`../../deployment/worker/${name}`, import.meta.url));
  const worker = await resolveAuthenticatedWorker(loadWorkerConnectionConfig(stateDir));
  await writeKnownHosts(worker);
  const result = exec("ssh", [
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${worker.knownHostsFile}`,
    "-o", `HostKeyAlias=${worker.hostKeyAlias}`,
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=2",
    `root@${worker.host}`, "bash", "-s", "--", ...args,
  ], { timeout: name === "status" ? 10000 : 300000, maxBuffer: 4 * 1024 * 1024 });
  // An early SSH exit can close stdin before the script has been sent.
  result.child.stdin!.on("error", () => result.child.kill());
  result.child.stdin!.end(script);
  return result;
}

export async function applyWorker(sourceCommit: string, stateDir: string): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error("Worker update requires a full 40-character commit");
  const { stdout, stderr } = await runWorkerScript("apply", [sourceCommit], stateDir);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
}

export async function inspectWorker(stateDir: string): Promise<unknown> {
  const { stdout } = await runWorkerScript("status", [], stateDir);
  return JSON.parse(stdout);
}
