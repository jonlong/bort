import { defineTool } from "@earendil-works/pi-durable";
import type { TaskService } from "./service.js";

export function createTaskTool(tasks: () => TaskService) {
  return defineTool({
    name: "start_task",
    description: "Start a persistent task whose coding tools run on the execution host. Returns immediately with the task ID.",
    parameters: { type: "object", properties: { content: { type: "string" }, title: { type: "string" } }, required: ["content"], additionalProperties: false },
    replay: "safe",
    execute: async (args, api, context) => {
      const request = args as { content: string; title?: string };
      const task = await tasks().start(String(api.conversationId), { ...request, requestId: `tool:${api.taskId}` }, context);
      return { output: [{ type: "text", text: `Started ${task.id}: ${task.title}. Attach with: bort task ${task.id}` }], details: { taskId: task.id } };
    },
  });
}
