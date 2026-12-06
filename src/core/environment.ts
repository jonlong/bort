import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type EnvTarget, type Tx, type ConversationId } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import type { ExtensionInstallation } from "./extension.js";

// The core knows which extension supplies an environment, not how that environment is provided.
const EnvironmentBinding = defineDoc<{ provider: string }>({
  kind: "bort.environment", version: 1, scope: "conversation", history: "latest", fork: "current",
  initial: () => ({ provider: "local" }), checkpointWhen: () => true,
});
export async function bindEnvironment(tx: Tx, id: ConversationId, provider: string): Promise<void> {
  (await tx.doc(EnvironmentBinding, id)).provider = provider;
}
export async function resolveEnvironment(target: EnvTarget, context: Context, installation: ExtensionInstallation | undefined, localCwd: string) {
  const binding = await target.read.snapshot(EnvironmentBinding, target.conversationId, context);
  if (!binding || binding.provider === "local") return new NodeExecutionEnv({ cwd: target.cwd ?? localCwd });
  if (installation?.extension.name !== binding.provider || !installation.environment) {
    throw new Error(`Execution provider is not installed: ${binding.provider}`);
  }
  const env = await installation.environment(target, context);
  if (!env) throw new Error(`Execution provider did not resolve the environment: ${binding.provider}`);
  return env;
}
