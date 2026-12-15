import { createInterface } from "node:readline/promises";
import type { AuthEvent, AuthInteraction, AuthPrompt, AuthType } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { getOrCreateDeviceId } from "./device-id.js";

export type LoginProvider = { readonly id: string; readonly name: string };

/**
 * Sign-in to model providers, shared by `bort login` and the TUI's `/login` and `/logout` (as in Pi).
 * It writes `auth.json` directly, like Pi's login; the daemon reads credentials per request, so a
 * new sign-in applies without a restart or protocol message.
 */
export interface Accounts {
  readonly authPath: string;
  readonly providers: readonly LoginProvider[];
  login(providerId: string, interaction: AuthInteraction): Promise<void>;
  logout(providerId: string): Promise<void>;
  /** Providers with a stored sign-in. */
  signedIn(): Promise<readonly LoginProvider[]>;
}

export function createAccounts(config: BortConfig, models: Models, method: AuthType): Accounts {
  const providers = models.getProviders()
    .filter(provider => method === "oauth" ? provider.auth.oauth : provider.auth.apiKey?.login)
    .map(provider => ({ id: provider.id, name: provider.auth.oauth?.name ?? provider.name }));
  return {
    authPath: config.authPath,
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
  };
}

/** Find a provider by ID or name, case-insensitively; unique prefixes match too. */
export function findLoginProvider(providers: readonly LoginProvider[], ref: string): LoginProvider | undefined {
  const query = ref.trim().toLowerCase();
  const exact = providers.find(p => p.id.toLowerCase() === query || p.name.toLowerCase() === query);
  if (exact) return exact;
  const prefixed = providers.filter(p => p.id.toLowerCase().startsWith(query));
  return prefixed.length === 1 ? prefixed[0] : undefined;
}

/** `bort login <provider>`: the line-based sign-in, like Pi's `pi auth login <provider>`. */
export async function runLogin(accounts: Accounts, providerRef: string | undefined): Promise<void> {
  const list = accounts.providers.map(p => `  ${p.id.padEnd(16)} ${p.name}`).join("\n");
  if (!providerRef) throw new Error(`Usage: bort login <provider>\nProviders:\n${list}`);
  const provider = findLoginProvider(accounts.providers, providerRef);
  if (!provider) throw new Error(`Unknown provider "${providerRef}". Providers:\n${list}`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ac = new AbortController();
  const onSigInt = () => ac.abort(new Error("Login cancelled"));
  process.once("SIGINT", onSigInt);

  const interaction: AuthInteraction = {
    signal: ac.signal,
    notify(event: AuthEvent) {
      switch (event.type) {
        case "device_code":
          console.log("");
          console.log(`Open: ${event.verificationUri}`);
          console.log(`Code: ${event.userCode}`);
          console.log("");
          break;
        case "auth_url":
          console.log(`Open: ${event.url}`);
          if (event.instructions) console.log(event.instructions);
          break;
        case "info":
          console.log(event.message);
          for (const link of event.links ?? []) {
            console.log(`  ${link.label ? `${link.label}: ` : ""}${link.url}`);
          }
          break;
        case "progress":
          console.log(event.message);
          break;
      }
    },
    async prompt(prompt: AuthPrompt): Promise<string> {
      if (prompt.type === "select") {
        console.log(prompt.message);
        prompt.options.forEach((opt, i) => {
          console.log(`  ${i + 1}. ${opt.label}${opt.description ? ` — ${opt.description}` : ""}`);
        });
        const answer = (await rl.question("Select option (number): ", { signal: prompt.signal })).trim();
        const idx = Number.parseInt(answer, 10) - 1;
        const chosen = prompt.options[idx];
        if (!chosen) {
          throw new Error(`Invalid selection: ${answer}`);
        }
        return chosen.id;
      }
      const suffix = prompt.placeholder ? ` (e.g. ${prompt.placeholder})` : "";
      const answer = await rl.question(`${prompt.message}${suffix}: `, { signal: prompt.signal });
      return answer.trim();
    },
  };

  try {
    console.log(`Logging in to ${provider.name} [${provider.id}] (credentials -> ${accounts.authPath})...`);
    await accounts.login(provider.id, interaction);
    console.log(`Logged in to ${provider.name}. Pick a model in bort with /model.`);
  } finally {
    process.off("SIGINT", onSigInt);
    rl.close();
  }
}
