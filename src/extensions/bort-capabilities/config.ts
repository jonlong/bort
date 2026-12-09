import { loadExecutionConfig, executionEnvironmentHelp } from "./execution/index.js";
import { loadTaskConfig, taskEnvironmentHelp } from "./tasks/index.js";

// Bundle configuration is wiring: each module owns its settings and help text.
export const capabilitiesEnvironmentHelp = [executionEnvironmentHelp, taskEnvironmentHelp].join("\n");

export function loadCapabilitiesConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { stateDir, ...loadExecutionConfig(stateDir, env), ...loadTaskConfig(env) };
}
