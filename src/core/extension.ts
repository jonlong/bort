import type { Context } from "@earendil-works/chord/context";
import { AgentDoc, defineExtension, hook, ToolTask, type Conversation, type Extension, type Harness, type HarnessOptions, type RegistryReader } from "@earendil-works/pi-durable";
import type { CommandResult } from "./protocol.js";
import type { BortClient } from "./client.js";

export type ConversationCliCommand = {
  usage: string;
  conversation(client: Pick<BortClient, "runCommand">, args: string[]): Promise<{ id: string; args: string[] }>;
};

export type HostCommand = {
  description?: string; // Omit for commands that are not offered as slash commands.
  execute(input: string, conversation: Conversation, requestId: string, context: Context): Promise<CommandResult>;
};

/** Native extension plus only the host hooks Pi Durable does not provide. No plugin loader. */
export type ExtensionInstallation = {
  extension: Extension;
  environment?: HarnessOptions["env"];
  commands?: Record<string, HostCommand>;
  initialize?(harness: Harness): void;
  close?(): void;
};

/** Explicitly requested native extensions must be present before tools can run. No domain records are inspected. */
export function createExtensionCheck(registry: RegistryReader) {
  return defineExtension({
    name: "bort.extension-check",
    hooks: [hook(ToolTask, {
      beforeTool: async (_call, api, context) => {
        const agent = await api.snapshot(AgentDoc, api.conversationId, context);
        const requested = Array.isArray(agent?.extensions) ? agent.extensions : agent?.extensions?.add ?? [];
        const missing = requested.filter(name => !registry.snapshot().extension(name));
        if (missing.length) return { block: `Required extensions are not installed: ${missing.join(", ")}` };
      },
    })],
  });
}
