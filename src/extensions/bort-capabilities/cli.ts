import type { BortClient } from "../../core/client.js";

// Application CLI bindings belong to the bundle, not to the generic conversation client.
export const capabilityCli = {
  task: {
    usage: "task <id>  Attach to a task conversation (--plain and --no-spawn supported)",
    async conversation(client: BortClient, args: string[]): Promise<{ id: string; args: string[] }> {
      if (!args[0] || args[0].startsWith("--")) throw new Error("Usage: bort task <id> [--plain] [--no-spawn]");
      const result = await client.runCommand("task-attach", args[0]);
      const data = result.data as { conversationId?: unknown } | undefined;
      if (typeof data?.conversationId !== "string") throw new Error("Capability did not return a conversation ID");
      return { id: data.conversationId, args: args.slice(1) };
    },
  },
};

export const capabilitiesEnvironmentHelp = `  BORT_WORKER_HOST      Tailscale execution host (default: bort-worker)
  BORT_WORKER_WORK_DIR  Remote task directories (default: /var/tmp/bort-tasks)`;
