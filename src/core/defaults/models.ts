import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { FileCredentialStore } from "../credentials.js";

// Copilot stays the starting provider; `openai` adds Sign in with ChatGPT (plan usage), as in Pi.
const DEFAULT_PROVIDER = "github-copilot";
const DEFAULT_MODEL = "claude-sonnet-5.5";
export const defaultsEnvironmentHelp =
  `  BORT_MODEL      Model for a new coordinator: [provider/]model (default: ${DEFAULT_PROVIDER}/${DEFAULT_MODEL});\n` +
  `                  a bare ID is a ${DEFAULT_PROVIDER} model. Switch later with /model.\n` +
  `                  Providers: github-copilot, openai (Sign in with ChatGPT; e.g. openai/gpt-6.2-sol)`;

/** `provider/model` or a bare default-provider model ID, the same form Pi's `--model` and our `/model` accept. */
export function parseModelRef(value: string | undefined): { provider: string; modelId: string } {
  const ref = value?.trim();
  if (!ref) return { provider: DEFAULT_PROVIDER, modelId: DEFAULT_MODEL };
  const slash = ref.indexOf("/");
  if (slash === -1) return { provider: DEFAULT_PROVIDER, modelId: ref };
  return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

/** Our provider/model choice, shared by startup and login—not a runtime requirement. */
export function createModelDefaults(authPath: string, env: NodeJS.ProcessEnv = process.env) {
  const models = createModels({ credentials: new FileCredentialStore(authPath) });
  for (const provider of [githubCopilotProvider(), openaiProvider()]) models.setProvider(provider);
  // Each stored credential is keyed by provider, so several providers can be signed in at once.
  return { models, model: parseModelRef(env.BORT_MODEL), loginMethod: "oauth" as const };
}
