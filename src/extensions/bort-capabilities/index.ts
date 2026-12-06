import { defineExtension, type Harness } from "@earendil-works/pi-durable";
import type { ExtensionInstallation } from "../../core/extension.js";
import { createEnvironmentResolver } from "./execution/index.js";
import { createWorkerExecution } from "./execution/worker.js";
import { createTaskTool, delegationSection } from "./task-tools.js";
import { createTasks, type TaskService } from "./tasks/index.js";
import { TaskAnchor } from "./tasks/ownership.js";
import type { loadCapabilitiesConfig } from "./config.js";

/** One native extension for all bort capabilities; modules inside it are not separate plugins. */
export function createCapabilities(config: ReturnType<typeof loadCapabilitiesConfig>, localCwd: string): ExtensionInstallation {
  let tasks: TaskService;
  const startTask = createTaskTool(() => tasks);
  const worker = createWorkerExecution({ host: config.workerHost, knownHostsFile: config.knownHostsFile });
  return {
    extension: defineExtension({
      name: "bort-capabilities",
      tasks: [TaskAnchor], tools: [startTask], sections: [delegationSection],
    }),
    environment: createEnvironmentResolver(worker, localCwd),
    initialize(harness: Harness) { tasks = createTasks(harness, config.workerWorkDir, startTask); },
    commands: {
      task: {
        description: "Start work on the execution host (/task <work>)",
        async execute(input, conversation, requestId, context) {
          const task = await tasks.start(String(conversation.id), { content: input, requestId: `client:${requestId}` }, context);
          return { message: `Started ${task.id} — attach with bort task ${task.id}`, data: task };
        },
      },
      "task-attach": {
        async execute(input, _conversation, _requestId, context) {
          const task = await tasks.inspect(input, context);
          return { message: task.title, data: { conversationId: task.id } };
        },
      },
    },
    close: () => worker.close(),
  };
}
