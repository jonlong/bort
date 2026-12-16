import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { ModelRef } from "@earendil-works/pi-durable";
import { createAccounts } from "../accounts.js";
import type { BortConfig } from "../config.js";
import { FileCredentialStore } from "../credentials.js";

// No default provider: you sign in to one and pick it. Each provider's model for a conversation
// that has none yet, as Pi's `defaultModelPerProvider` (openai: our choice, not Pi's).
const PROVIDER_DEFAULT_MODELS: Readonly<Record<string, string>> = {
  openai: "gpt-5.6-sol",
  "github-copilot": "claude-sonnet-5.5",
};

export const defaultsEnvironmentHelp =
  `  BORT_MODEL      Optional provider/model for a new coordinator, e.g. openai/${PROVIDER_DEFAULT_MODELS.openai}.\n` +
  `                  Unset: no model until /login or /model picks one.`;

/** Our providers and how to sign in to them, shared by startup, `bort login`, and the TUI. */
export function createModelDefaults(config: BortConfig) {
  const models = createModels({ credentials: new FileCredentialStore(config.authPath) });
  // Each stored credential is keyed by provider, so several providers can be signed in at once.
  for (const provider of [githubCopilotProvider(), openaiProvider()]) models.setProvider(provider);
  const accounts = createAccounts(config, models, { method: "oauth", defaultModels: PROVIDER_DEFAULT_MODELS });
  return { models, accounts };
}

/** The model a new coordinator starts with: `BORT_MODEL` if set, else none. Read only by startup. */
export function initialModel(env: NodeJS.ProcessEnv = process.env): ModelRef | undefined {
  return env.BORT_MODEL?.trim() ? parseModelRef(env.BORT_MODEL) : undefined;
}

/** `provider/model`, the form Pi's `--model` and our `/model` accept. There is no default provider. */
export function parseModelRef(value: string): ModelRef {
  const ref = value.trim();
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) {
    throw new Error(`Expected provider/model (e.g. openai/${PROVIDER_DEFAULT_MODELS.openai}), got "${value}"`);
  }
  return { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) };
}
