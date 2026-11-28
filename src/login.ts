import { createInterface } from "node:readline/promises";
import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { FileCredentialStore } from "./credentials.js";

export async function runLogin(config: BortConfig): Promise<void> {
  await ensureDirs(config);

  const credentials = new FileCredentialStore(config.authPath);
  const models = createModels({ credentials });
  models.setProvider(githubCopilotProvider());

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
      const suffix = prompt.placeholder ? ` [${prompt.placeholder}]` : "";
      const answer = await rl.question(`${prompt.message}${suffix}: `, { signal: prompt.signal });
      return answer.trim() || prompt.placeholder || "";
    },
  };

  try {
    console.log(`Logging in to GitHub Copilot (credentials -> ${config.authPath})...`);
    await models.login(config.providerId, "oauth", interaction, { agentName: "bort" });
    console.log("Login successful.");
  } finally {
    process.off("SIGINT", onSigInt);
    rl.close();
  }
}
