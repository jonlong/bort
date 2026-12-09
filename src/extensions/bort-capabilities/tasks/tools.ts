import { defineTool, type Cursor } from "@earendil-works/pi-durable";
import type { TaskInfo, TaskService } from "./service.js";

/** Model access to task conversations through the task service. */
export function createTaskTools(tasks: () => TaskService, openView?: (task: TaskInfo) => Promise<{ shown: boolean; reason?: string }>) {
  const output = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
  return [
    defineTool({
      name: "start_task",
      description: "Start a persistent task whose coding tools run on the execution host. Returns immediately with the task ID.",
      parameters: { type: "object", properties: { content: { type: "string" }, title: { type: "string" } }, required: ["content"], additionalProperties: false },
      replay: "safe",
      execute: async (args, api, context) => {
        const request = args as { content: string; title?: string };
        const task = await tasks().start(String(api.conversationId), { ...request, requestId: `tool:${api.taskId}` }, context);
        return { output: [{ type: "text", text: `Started ${task.id}: ${task.title}. Attach with: bort task ${task.id}` }], details: { taskId: task.id } };
      },
    }),
    ...(openView ? [defineTool({
      name: "open_task_view", description: "Open an existing task conversation in Rex for the user to inspect. Reuse its running viewer or recreate a closed one and show it in the connected Rex app. Does not start a task or send input.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }, replay: "unsafe",
      async execute(args, api, context) {
        const task = await tasks().inspect((args as { id: string }).id, context, String(api.conversationId));
        return output({ task, opened: true, ...await openView(task) });
      },
    })] : []),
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
