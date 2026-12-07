import { loadExecutionConfig, executionEnvironmentHelp } from "./execution/index.js";
import { loadTaskConfig, taskEnvironmentHelp } from "./tasks/index.js";

import { loadRexConfig, rexEnvironmentHelp } from "./rex/index.js";

// Bundle configuration is wiring: each module owns its settings and help text.
export const capabilitiesEnvironmentHelp = [executionEnvironmentHelp, taskEnvironmentHelp, rexEnvironmentHelp].join("\n");

export function loadCapabilitiesConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { ...loadExecutionConfig(stateDir, env), ...loadTaskConfig(env), ...loadRexConfig(stateDir, env) };
}
