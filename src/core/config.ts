import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface BortConfig {
  readonly stateDir: string;
  readonly workDir: string;
  readonly dbPath: string;
  readonly authPath: string;
  readonly deviceIdPath: string;
  readonly sockPath: string;
  readonly pidPath: string;
  readonly logPath: string;
  readonly lockPath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BortConfig {
  const stateDir = env.BORT_STATE_DIR || "/var/lib/bort";
  const workDir = env.BORT_WORK_DIR || "/var/tmp/bort-work";

  return {
    stateDir,
    workDir,
    dbPath: join(stateDir, "bort.sqlite"),
    authPath: join(stateDir, "auth.json"),
    deviceIdPath: join(stateDir, "device-id"),
    sockPath: join(stateDir, "bort.sock"),
    pidPath: join(stateDir, "bort.pid"),
    logPath: join(stateDir, "bort.log"),
    lockPath: join(stateDir, "bort.lock"),
  };
}

export async function ensureDirs(config: BortConfig): Promise<void> {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  await mkdir(config.workDir, { recursive: true, mode: 0o755 });
}
