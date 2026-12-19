import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../core/config.js";
import { authenticateWorker, loadExecutionConfig } from "../extensions/bort-capabilities/execution/index.js";

const FULL_COMMIT = /^[0-9a-f]{40}$/;

/** Apply one exact Bort commit to the configured execution worker over its authenticated SSH boundary. */
export async function updateExecutionWorker(sourceCommit: string): Promise<void> {
  if (!FULL_COMMIT.test(sourceCommit)) throw new Error("Worker update requires a full 40-character commit");

  const config = loadConfig();
  const execution = loadExecutionConfig(config.stateDir);
  const worker = await authenticateWorker({ host: execution.workerHost, knownHostsFile: execution.knownHostsFile });
  const sourceDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const script = resolve(sourceDir, "deployment/worker/update");

  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn("ssh", [
      "-o", "BatchMode=yes",
      "-o", "StrictHostKeyChecking=yes",
      "-o", `UserKnownHostsFile=${worker.knownHostsFile}`,
      "-o", `HostKeyAlias=${worker.hostKeyAlias}`,
      `root@${worker.host}`,
      "bash", "-s", "--", sourceCommit,
    ], { stdio: ["pipe", "inherit", "inherit"] });
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0) resolvePromise();
      else reject(new Error(`Worker update failed with SSH exit code ${code ?? "unknown"}`));
    });
    const input = createReadStream(script);
    input.once("error", reject);
    input.pipe(child.stdin);
  });
}
