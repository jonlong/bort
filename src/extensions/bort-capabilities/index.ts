import { defineExtension } from "@earendil-works/pi-durable";
import type { ConversationCliCommand, ExtensionInstallation } from "../../core/extension.js";
import { createExecution } from "./execution/index.js";
import { createTasks, taskCli } from "./tasks/index.js";
import { createRex } from "./rex/index.js";
import { coordinatorSection } from "./coordinator.js";
import type { loadCapabilitiesConfig } from "./config.js";

export { loadCapabilitiesConfig, capabilitiesEnvironmentHelp } from "./config.js";
export const capabilityCli: Record<string, ConversationCliCommand> = { ...taskCli };

/** One native extension. This is wiring, not a second implementation of task behavior. */
export function createCapabilities(config: ReturnType<typeof loadCapabilitiesConfig>, localCwd: string): ExtensionInstallation {
  const execution = createExecution({ host: config.workerHost, knownHostsFile: config.knownHostsFile }, localCwd);
  const rex = createRex({ enabled: config.rexEnabled === true, stateDir: config.rexStateDir,
    lookup: (id, sourceId, context) => tasks.inspect(id, context, sourceId),
  });
  const tasks = createTasks({ workspaceRoot: config.workerWorkDir, placeWorkspace: execution.placeOnWorker, onTask: rex.onTask });
  return {
    extension: defineExtension({
      name: "bort-capabilities",
      ...tasks.registrations,
      tools: [...tasks.registrations.tools, ...rex.tools],
      sections: [coordinatorSection, ...tasks.registrations.sections],
    }),
    environment: execution.environment,
    initialize(harness) { rex.initialize(harness); tasks.initialize(harness); },
    commands: tasks.commands,
    close: execution.close,
  };
}
