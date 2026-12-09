import type { Harness } from "@earendil-works/pi-durable";
import type { HostCommand } from "../../../core/extension.js";
import type { WorkspaceBinding } from "../execution/index.js";
import { createTaskService, type TaskService, type TaskInfo } from "./service.js";
import { createTaskTools } from "./tools.js";
import { delegationSection } from "./instructions.js";
import { TaskAnchor } from "./ownership.js";

export { taskCli } from "./cli.js";
export type { TaskInfo, TaskService } from "./service.js";

export const taskEnvironmentHelp = "  BORT_WORKER_WORK_DIR  Remote task directories (default: /var/tmp/bort-tasks)\n  BORT_REX_TASK_VIEWS  Show new tasks in Rex (default: on; 0 disables)";
export function loadTaskConfig(env: NodeJS.ProcessEnv = process.env) {
  return { workerWorkDir: env.BORT_WORKER_WORK_DIR || "/var/tmp/bort-tasks", taskViewsEnabled: env.BORT_REX_TASK_VIEWS !== "0", taskViewLabel: "bort tasks" };
}
export type TaskViewOpener = (view: { key: string; title: string; command: readonly string[]; env: Record<string, string> }, show: boolean) => Promise<{ shown: boolean; reason?: string }>;

/** Public task pedal: behavior and finished registrations travel together. */
export function createTasks(options: {
  workspaceRoot: string; placeWorkspace: WorkspaceBinding;
  stateDir?: string; entrypoint?: string; autoViews?: boolean; openView?: TaskViewOpener;
}) {
  let service: TaskService | undefined;
  const getService = () => {
    if (!service) throw new Error("Task module is not initialized");
    return service;
  };
  const openView = async (task: TaskInfo, show: boolean) => {
    if (!options.openView || !options.stateDir) throw new Error("Task views are not configured");
    return options.openView({ key: task.id, title: task.title,
      command: [process.execPath, options.entrypoint ?? process.argv[1], "task", task.id, "--no-spawn"],
      env: { BORT_STATE_DIR: options.stateDir },
    }, show);
  };
  const tools = createTaskTools(getService, options.openView ? task => openView(task, true) : undefined);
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
      service = createTaskService(harness, options.workspaceRoot, tools, options.placeWorkspace, async task => {
        if (options.autoViews && options.openView) {
          await openView(task, false).catch(error => { console.error(`[bort task ${task.id} view] ${error.message}`); });
        }
      });
    },
    start,
    inspect,
  };
}
