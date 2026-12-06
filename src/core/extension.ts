import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Extension, Harness, HarnessOptions } from "@earendil-works/pi-durable";
import type { CommandResult } from "./protocol.js";

export type HostCommand = {
  description?: string; // Omit for commands that are not offered as slash commands.
  execute(input: string, conversation: Conversation, requestId: string, context: Context): Promise<CommandResult>;
};

/** Native extension plus only the host hooks Pi Durable does not provide. No plugin loader. */
export type ExtensionInstallation = {
  extension: Extension;
  environment?: HarnessOptions["env"];
  commands?: Record<string, HostCommand>;
  close?(): void;
};
export type InstallExtension = (harness: Harness) => ExtensionInstallation;
