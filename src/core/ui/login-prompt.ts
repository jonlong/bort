import { createInterface } from "node:readline/promises";
import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { findProvider, type Accounts } from "../accounts.js";

/** `bort login <provider>`: the line-based sign-in, like Pi's `pi auth login <provider>`. */
export async function runLoginPrompt(accounts: Accounts, providerRef: string | undefined): Promise<void> {
  const list = accounts.providers.map(p => `  ${p.id.padEnd(16)} ${p.name}`).join("\n");
  if (!providerRef) throw new Error(`Usage: bort login <provider>\nProviders:\n${list}`);
  const provider = findProvider(accounts.providers, providerRef);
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
    console.log(`Logging in to ${provider.name} [${provider.id}]...`);
    await accounts.login(provider.id, interaction);
    console.log(`Logged in to ${provider.name}. Pick a model in bort with /model.`);
  } finally {
    process.off("SIGINT", onSigInt);
    rl.close();
  }
}
