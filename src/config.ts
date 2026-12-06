import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface BortConfig {
  readonly stateDir: string;
  readonly workDir: string;
  readonly dbPath: string;
  readonly authPath: string;
  readonly sockPath: string;
  readonly pidPath: string;
  readonly logPath: string;
  readonly lockPath: string;
  readonly providerId: "github-copilot";
  readonly modelId: string;
  readonly workerHost: string;
  readonly workerWorkDir: string;
  readonly workerKnownHostsPath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BortConfig {
  const stateDir = env.BORT_STATE_DIR || "/var/lib/bort";
  const workDir = env.BORT_WORK_DIR || "/var/tmp/bort-work";
  const modelId = env.BORT_MODEL || "claude-sonnet-5.5";

  return {
    stateDir,
    workDir,
    dbPath: join(stateDir, "bort.sqlite"),
    authPath: join(stateDir, "auth.json"),
    sockPath: join(stateDir, "bort.sock"),
    pidPath: join(stateDir, "bort.pid"),
    logPath: join(stateDir, "bort.log"),
    lockPath: join(stateDir, "bort.lock"),
    providerId: "github-copilot",
    modelId,
    workerHost: env.BORT_WORKER_HOST || "bort-worker",
    workerWorkDir: env.BORT_WORKER_WORK_DIR || "/var/tmp/bort-tasks",
    workerKnownHostsPath: join(stateDir, "worker-known-hosts"),
  };
}

export async function ensureDirs(config: BortConfig): Promise<void> {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  await mkdir(config.workDir, { recursive: true, mode: 0o755 });
}
