import type { Context } from "@earendil-works/chord/context";
import { loadWorkerConnectionConfig } from "../../../worker-connection.js";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Placement, placeOnWorker, type EnvironmentTarget } from "./placement.js";
import { createWorkerExecution, type WorkerExecution } from "./worker.js";

export { placeOnWorker };
export type WorkspaceBinding = typeof placeOnWorker;

export const executionEnvironmentHelp = "  BORT_WORKER_HOST      Tailscale execution host (default: bort-worker)";
export function loadExecutionConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  const { host, knownHostsFile } = loadWorkerConnectionConfig(stateDir, env);
  return { workerHost: host, knownHostsFile };
}

/** Public entry point: callers do not construct connections or inspect placement documents. */
export function createExecution(options: { host: string; knownHostsFile: string }, localCwd: string) {
  const worker = createWorkerExecution(options);
  return {
    environment: createEnvironmentResolver(worker, localCwd),
    placeOnWorker,
    close: () => worker.close(),
  };
}

export function createEnvironmentResolver(worker: WorkerExecution, localCwd: string) {
  return async (target: EnvironmentTarget, context: Context) => {
    const placement = await target.read.snapshot(Placement, target.conversationId, context);
    if (placement?.target === "worker") {
      return worker.environment(placement.workspace, target.cwd ?? placement.workspace, context);
    }
    return new NodeExecutionEnv({ cwd: target.cwd ?? localCwd });
  };
}
