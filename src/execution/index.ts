import type { Context } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Placement, type EnvironmentTarget } from "./placement.js";
import type { WorkerExecution } from "./worker.js";

export function createEnvironmentResolver(localCwd: string, worker: WorkerExecution) {
  return async (target: EnvironmentTarget, context: Context) => {
    const placement = await target.read.snapshot(Placement, target.conversationId, context);
    if (placement?.target === "worker") {
      return worker.environment(placement.workspace, target.cwd ?? placement.workspace, context);
    }
    return new NodeExecutionEnv({ cwd: target.cwd ?? localCwd });
  };
}
