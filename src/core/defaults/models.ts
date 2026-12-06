import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { FileCredentialStore } from "../credentials.js";

const DEFAULT_MODEL = "claude-sonnet-5.5";
export const defaultsEnvironmentHelp = `  BORT_MODEL      GitHub Copilot model ID (default: ${DEFAULT_MODEL})`;

/** Our provider/model choice, shared by startup and login—not a runtime requirement. */
export function createModelDefaults(authPath: string, env: NodeJS.ProcessEnv = process.env) {
  const models = createModels({ credentials: new FileCredentialStore(authPath) });
  const provider = githubCopilotProvider();
  models.setProvider(provider);
  return { models, model: { provider: provider.id, modelId: env.BORT_MODEL || DEFAULT_MODEL }, loginMethod: "oauth" as const };
}
