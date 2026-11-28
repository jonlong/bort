import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface BortConfig {
  readonly stateDir: string;
  readonly workDir: string;
  readonly dbPath: string;
  readonly authPath: string;
  readonly sockPath: string;
  readonly providerId: "github-copilot";
  readonly modelId: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BortConfig {
  const stateDir = env.BORT_STATE_DIR || "/var/lib/bort";
  const workDir = env.BORT_WORK_DIR || "/var/tmp/bort-work";
  const modelId = env.BORT_MODEL || "claude-sonnet-4.6";

  return {
    stateDir,
    workDir,
    dbPath: join(stateDir, "bort.sqlite"),
    authPath: join(stateDir, "auth.json"),
    sockPath: join(stateDir, "bort.sock"),
    providerId: "github-copilot",
    modelId,
  };
}

export async function ensureDirs(config: BortConfig): Promise<void> {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  await mkdir(config.workDir, { recursive: true, mode: 0o755 });
}
