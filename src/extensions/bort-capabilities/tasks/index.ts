import type { Harness } from "@earendil-works/pi-durable";
import type { HostCommand } from "../../../core/extension.js";
import type { WorkspaceBinding } from "../execution/index.js";
import { createTaskService, type TaskService, type TaskInfo } from "./service.js";
import { createTaskTool, createFollowupTools } from "./tools.js";
import { delegationSection } from "./instructions.js";
import { TaskAnchor } from "./ownership.js";

export { taskCli } from "./cli.js";
export type { TaskInfo, TaskService } from "./service.js";

export const taskEnvironmentHelp = "  BORT_WORKER_WORK_DIR  Remote task directories (default: /var/tmp/bort-tasks)";
export function loadTaskConfig(env: NodeJS.ProcessEnv = process.env) {
  return { workerWorkDir: env.BORT_WORKER_WORK_DIR || "/var/tmp/bort-tasks" };
}

/** Public task pedal: behavior and finished registrations travel together. */
export function createTasks(options: { workspaceRoot: string; placeWorkspace: WorkspaceBinding; onTask?: (task: TaskInfo) => Promise<void> }) {
  let service: TaskService | undefined;
  const getService = () => {
    if (!service) throw new Error("Task module is not initialized");
    return service;
  };
  const tools = [createTaskTool(getService), ...createFollowupTools(getService)];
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
    registrations: { tasks: [TaskAnchor], tools, sections: [delegationSection] },
    commands,
    initialize(harness: Harness) {
      service = createTaskService(harness, options.workspaceRoot, tools, options.placeWorkspace, options.onTask);
    },
    start,
    inspect,
  };
}
