import { defineTool, type Harness, type LiveState } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { HostCommand, ExtensionInstallation } from "../../../core/extension.js";
import type { WorkspaceBinding } from "../execution/index.js";
import { createTaskService, type TaskService, type TaskInfo } from "./service.js";
import { createTaskTool } from "./tools.js";
import { delegationSection } from "./instructions.js";
import { TaskAnchor } from "./ownership.js";
import { createQuestions, pendingQuestion } from "./questions.js";

export { taskCli } from "./cli.js";
export type { TaskInfo, TaskService } from "./service.js";

export const taskEnvironmentHelp = "  BORT_WORKER_WORK_DIR  Remote task directories (default: /var/tmp/bort-tasks)";
export function loadTaskConfig(env: NodeJS.ProcessEnv = process.env) {
  return { workerWorkDir: env.BORT_WORKER_WORK_DIR || "/var/tmp/bort-tasks" };
}

/** Public task pedal: behavior and finished registrations travel together. */
export function createTasks(options: { workspaceRoot: string; placeWorkspace: WorkspaceBinding; onTask?: (task: TaskInfo, context: Context) => Promise<void> }) {
  let service: TaskService | undefined;
  const getService = () => {
    if (!service) throw new Error("Task module is not initialized");
    return service;
  };
  let harness: Harness | undefined;
  const questions = createQuestions(() => {
    if (!harness) throw new Error("Task module is not initialized");
    return harness;
  });
  const startTask = createTaskTool(getService);
  const titleTool = defineTool({
    name: "set_task_title", description: "Set this task's short descriptive title, used by its Rex view. Use at the start of task work, not in the coordinator conversation.",
    parameters: { type: "object", properties: { title: { type: "string", minLength: 1, maxLength: 80 } }, required: ["title"], additionalProperties: false }, replay: "safe",
    async execute(args, api, context) {
      const task = await getService().rename(String(api.conversationId), (args as { title: string }).title, context);
      return { output: [{ type: "text", text: `Task title: ${task.title}` }] };
    },
  });
  const status: NonNullable<ExtensionInstallation["status"]> = async view => {
    const question = pendingQuestion(view.docs["pi.live"] as LiveState | undefined);
    if (question?.status !== "sleeping") return undefined;
    const details = question.details as { question?: string } | undefined;
    return { app: "bort", state: "blocked", kind: "question", message: details?.question || "Waiting for your answer" };
  };
  const commands: Record<string, HostCommand> = {
    task: {
      description: "Start work on the execution host (/task <work>)",
      async execute(input, conversation, requestId, context) {
        const task = await getService().start(String(conversation.id), { content: input, requestId: `client:${requestId}` }, context);
        return { message: `Started ${task.id} — attach with bort task ${task.id}`, data: task };
      },
    },
    "task-attach": {
      async execute(input, _conversation, _requestId, context) {
        const task = await getService().inspect(input, context);
        return { message: task.title, data: { conversationId: task.id } };
      },
    },
  };
  const start: TaskService["start"] = (...args) => getService().start(...args);
  const inspect: TaskService["inspect"] = (...args) => getService().inspect(...args);
  return {
    registrations: { tasks: [TaskAnchor], tools: [startTask, questions.tool, titleTool], sections: [delegationSection] },
    commands, status, input: questions.input,
    initialize(runtime: Harness) {
      harness = runtime;
      const raw = createTaskService(runtime, options.workspaceRoot, startTask, options.placeWorkspace);
      service = { ...raw,
        async start(...args) { const task = await raw.start(...args); await options.onTask?.(task, args[2]); return task; },
        async rename(...args) { const task = await raw.rename(...args); await options.onTask?.(task, args[2]); return task; },
      };
    },
    start,
    inspect,
  };
}
