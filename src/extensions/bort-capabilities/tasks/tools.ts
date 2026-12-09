import { defineTool, type Cursor } from "@earendil-works/pi-durable";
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

/** Model access to existing native task conversations; no separate routing or delivery engine. */
export function createFollowupTools(tasks: () => TaskService) {
  const output = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
  return [
    defineTool({
      name: "list_tasks",
      description: "List tasks started from this conversation, with IDs, titles, original requests, and whether a run is active.",
      parameters: { type: "object", properties: {}, additionalProperties: false }, replay: "safe",
      execute: async (_args, api, context) => output(await tasks().list(String(api.conversationId), context)),
    }),
    defineTool({
      name: "read_task",
      description: "Read an existing task's conversation, newest entries first. Returns native entries and a next cursor for earlier history.",
      parameters: { type: "object", properties: {
        id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 }, cursor: { type: "object", additionalProperties: true },
      }, required: ["id"], additionalProperties: false }, replay: "safe",
      execute: async (args, api, context) => {
        const { id, limit = 10, cursor } = args as { id: string; limit?: number; cursor?: Cursor };
        return output(await tasks().history(String(api.conversationId), id, limit, cursor, context));
      },
    }),
    defineTool({
      name: "send_task",
      description: "Submit an instruction to an existing task by ID without waiting for its answer. whenBusy: followUp queues after the current run; steer joins at the next tool boundary, without interrupting running commands. Either starts work if idle. This does not answer a parked decision.",
      parameters: { type: "object", properties: {
        id: { type: "string" }, content: { type: "string", minLength: 1 }, whenBusy: { type: "string", enum: ["steer", "followUp"] },
      }, required: ["id", "content", "whenBusy"], additionalProperties: false }, replay: "safe",
      execute: async (args, api, context) => {
        const { id, ...request } = args as { id: string; content: string; whenBusy: "steer" | "followUp" };
        const result = await tasks().send(String(api.conversationId), id, { ...request, requestId: `task-message:${api.taskId}` }, context);
        return output({ ...result, admitted: true, whenBusy: request.whenBusy });
      },
    }),
  ];
}
