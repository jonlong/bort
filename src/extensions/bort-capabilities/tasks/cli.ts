import type { ConversationCliCommand } from "../../../core/extension.js";

// Task command semantics stay with the task module; the bundle registers this export.
export const taskCli: Record<string, ConversationCliCommand> = {
  task: {
    usage: "task <id>  Attach to a task conversation (--plain and --no-spawn supported)",
    async conversation(client, args) {
      if (!args[0] || args[0].startsWith("--")) throw new Error("Usage: bort task <id> [--plain] [--no-spawn]");
      const result = await client.runCommand("task-attach", args[0]);
      const data = result.data as { conversationId?: unknown } | undefined;
      if (typeof data?.conversationId !== "string") throw new Error("Capability did not return a conversation ID");
      return { id: data.conversationId, args: args.slice(1) };
    },
  },
};
