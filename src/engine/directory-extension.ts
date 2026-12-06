import { configure, defineExtension, defineTool } from "@earendil-works/pi-durable";

/** cwd is persisted agent configuration, not a shell's transient `cd`. */
export function createDirectoryExtension() {
  return defineExtension({
    name: "bort.directory",
    tools: [defineTool({
      name: "set_working_directory",
      description: "Persist the working directory for subsequent tools and project AGENTS.md discovery. Use after cloning into a subdirectory.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
      replay: "safe",
      execute: async (args, api, context) => {
        if (!api.env) throw new Error("No execution environment");
        let path = await api.memo<string>("directory", context);
        if (path === undefined) {
          const resolved = await api.env.absolutePath((args as { path: string }).path, context);
          if (!resolved.ok) throw resolved.error;
          path = await api.memo("directory", resolved.value, context);
        }
        const info = await api.env.fileInfo(path, context);
        if (!info.ok) throw info.error;
        if (info.value.kind !== "directory") throw new Error("Working directory must be a directory");
        await api.commit(tx => configure(tx, api.conversationId, { cwd: path }), context);
        return { output: [{ type: "text", text: `Working directory: ${path}` }] };
      },
    })],
  });
}
