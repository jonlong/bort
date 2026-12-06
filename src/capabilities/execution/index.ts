import type { Context } from "@earendil-works/chord/context";
import { Placement, type EnvironmentTarget } from "./placement.js";
import type { WorkerExecution } from "./worker.js";

export function createEnvironmentResolver(worker: WorkerExecution) {
  return async (target: EnvironmentTarget, context: Context) => {
    const placement = await target.read.snapshot(Placement, target.conversationId, context);
    if (placement?.target === "worker") {
      return worker.environment(placement.workspace, target.cwd ?? placement.workspace, context);
    }
    return undefined; // The core supplies its default environment; capability failures are not caught.
  };
}
