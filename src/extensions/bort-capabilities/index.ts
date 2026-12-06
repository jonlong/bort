import { defineExtension } from "@earendil-works/pi-durable";
import type { ConversationCliCommand, ExtensionInstallation } from "../../core/extension.js";
import { createExecution } from "./execution/index.js";
import { createTasks, taskCli } from "./tasks/index.js";
import { coordinatorSection } from "./coordinator.js";
import type { loadCapabilitiesConfig } from "./config.js";

export { loadCapabilitiesConfig, capabilitiesEnvironmentHelp } from "./config.js";
export const capabilityCli: Record<string, ConversationCliCommand> = { ...taskCli };

/** One native extension. This is wiring, not a second implementation of task behavior. */
export function createCapabilities(config: ReturnType<typeof loadCapabilitiesConfig>, localCwd: string): ExtensionInstallation {
  const execution = createExecution({ host: config.workerHost, knownHostsFile: config.knownHostsFile }, localCwd);
  const tasks = createTasks({ workspaceRoot: config.workerWorkDir, placeWorkspace: execution.placeOnWorker });
  return {
    extension: defineExtension({
      name: "bort-capabilities",
      ...tasks.registrations,
      sections: [coordinatorSection, ...tasks.registrations.sections],
    }),
    environment: execution.environment,
    initialize: tasks.initialize,
    commands: tasks.commands,
    close: execution.close,
  };
}
