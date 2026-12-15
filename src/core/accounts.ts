import type { AuthInteraction, AuthType } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { getOrCreateDeviceId } from "./device-id.js";

export type LoginProvider = { readonly id: string; readonly name: string };

/**
 * Sign-in to model providers, used by `bort login` and the TUI's `/login` and `/logout` (as in Pi).
 * It writes `auth.json` directly, like Pi's login; the daemon reads credentials per request, so a
 * new sign-in applies without a restart or protocol message.
 */
export interface Accounts {
  readonly providers: readonly LoginProvider[];
  login(providerId: string, interaction: AuthInteraction): Promise<void>;
  logout(providerId: string): Promise<void>;
  /** Providers with a stored sign-in. */
  signedIn(): Promise<readonly LoginProvider[]>;
  /** The model to give a conversation that has none after signing in (Pi's `defaultModelPerProvider`). */
  defaultModel(providerId: string): ModelRef | undefined;
}

/** Our choices, supplied by the defaults: how to sign in, and each provider's default model ID. */
export type AccountChoices = {
  readonly method: AuthType;
  readonly defaultModels: Readonly<Record<string, string>>;
};

export function createAccounts(config: BortConfig, models: Models, choices: AccountChoices): Accounts {
  const { method, defaultModels } = choices;
  const providers = models.getProviders()
    .filter(provider => method === "oauth" ? provider.auth.oauth : provider.auth.apiKey?.login)
    .map(provider => ({ id: provider.id, name: provider.auth.oauth?.name ?? provider.name }));
  return {
    providers,
    async login(providerId, interaction) {
      await ensureDirs(config);
      await models.login(providerId, method, interaction, {
        agentName: "bort",
        getDeviceId: () => getOrCreateDeviceId(config.deviceIdPath),
      });
    },
    logout: providerId => models.logout(providerId),
    async signedIn() {
      const checks = await Promise.all(providers.map(async p => ((await models.checkAuth(p.id))?.type === method ? p : undefined)));
      return checks.filter(p => p !== undefined);
    },
    defaultModel(providerId) {
      const modelId = defaultModels[providerId];
      return modelId ? { provider: providerId, modelId } : undefined;
    },
  };
}

/** Find a provider by ID or name, case-insensitively; a unique ID prefix matches too. */
export function findProvider(providers: readonly LoginProvider[], ref: string): LoginProvider | undefined {
  const query = ref.trim().toLowerCase();
  const exact = providers.find(p => p.id.toLowerCase() === query || p.name.toLowerCase() === query);
  if (exact) return exact;
  const prefixed = providers.filter(p => p.id.toLowerCase().startsWith(query));
  return prefixed.length === 1 ? prefixed[0] : undefined;
}
