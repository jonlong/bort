import { defineTool, section } from "@earendil-works/pi-durable";
import { Placement } from "./execution/placement.js";
import type { TaskService } from "./tasks/index.js";

const INSTRUCTIONS = `You coordinate work from bort. Start a task with start_task whenever work could damage its execution host or brings outside code onto it: cloning repositories, installing dependencies, and running project scripts or tests, even for investigation. Reading GitHub through gh is fine locally. Keep your tools, but perform risky work in tasks. Start without asking permission and tell the user in one line, including the task ID and how to attach with bort task <id>. Starting a task does not wait for its result. Questions, planning, and checking existing work usually do not need a new task.`;

export function createTaskTool(tasks: () => TaskService) {
  return defineTool({
      name: "start_task", description: "Start a persistent task whose coding tools run on the execution host. Returns immediately with the task ID.",
      parameters: { type: "object", properties: { content: { type: "string" }, title: { type: "string" } }, required: ["content"], additionalProperties: false },
      replay: "safe",
      execute: async (args, api, context) => {
        const request = args as { content: string; title?: string };
        const task = await tasks().start(String(api.conversationId), { ...request, requestId: `tool:${api.taskId}` }, context);
        return { output: [{ type: "text", text: `Started ${task.id}: ${task.title}. Attach with: bort task ${task.id}` }], details: { taskId: task.id } };
      },
  });
}

export const delegationSection = section("delegation", async (input, context) => {
  const placement = await input.read.snapshot(Placement, input.conversationId, context);
  return placement?.target === "worker" ? undefined : INSTRUCTIONS;
});
