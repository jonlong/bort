import { join } from "node:path";

export function loadCapabilitiesConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return {
    workerHost: env.BORT_WORKER_HOST || "bort-worker",
    workerWorkDir: env.BORT_WORKER_WORK_DIR || "/var/tmp/bort-tasks",
    knownHostsFile: join(stateDir, "worker-known-hosts"),
  };
}
