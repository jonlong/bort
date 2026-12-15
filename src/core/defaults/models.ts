import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { FileCredentialStore } from "../credentials.js";

export type ModelRef = { readonly provider: string; readonly modelId: string };

// No default provider: you sign in to one and pick it. Each provider's model for a conversation
// that has none yet, as Pi's `defaultModelPerProvider` (openai: our choice, not Pi's).
const PROVIDER_DEFAULT_MODELS: Readonly<Record<string, string>> = {
  openai: "gpt-5.6-sol",
  "github-copilot": "claude-sonnet-5.5",
};

export const defaultsEnvironmentHelp =
  `  BORT_MODEL      Optional provider/model for a new coordinator, e.g. openai/${PROVIDER_DEFAULT_MODELS.openai}.\n` +
  `                  Unset: no model until /login or /model picks one.`;

/** `provider/model`, the form Pi's `--model` and our `/model` accept. There is no default provider. */
export function parseModelRef(value: string): ModelRef {
  const ref = value.trim();
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) {
    throw new Error(`Expected provider/model (e.g. openai/${PROVIDER_DEFAULT_MODELS.openai}), got "${value}"`);
  }
  return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}

/** Our provider/model choices, shared by startup and login—not a runtime requirement. */
export function createModelDefaults(authPath: string, env: NodeJS.ProcessEnv = process.env) {
  const models = createModels({ credentials: new FileCredentialStore(authPath) });
  // Each stored credential is keyed by provider, so several providers can be signed in at once.
  for (const provider of [githubCopilotProvider(), openaiProvider()]) models.setProvider(provider);
  const model = env.BORT_MODEL?.trim() ? parseModelRef(env.BORT_MODEL) : undefined;
  const defaultModel = (providerId: string): ModelRef | undefined => {
    const modelId = PROVIDER_DEFAULT_MODELS[providerId];
    return modelId ? { provider: providerId, modelId } : undefined;
  };
  return { models, model, defaultModel, loginMethod: "oauth" as const };
}
