#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { BortClient } from "./client.js";
import { runLogin } from "./login.js";
import { runServe } from "./serve.js";
import { runPlainUI } from "./ui/plain.js";

function usage(): void {
  console.log(`Usage: bort <command>

Commands:
  login   Sign in to GitHub Copilot (device code flow)
  serve   Run the durable coordinator daemon
  chat    Attach to the coordinator over its Unix socket

Environment:
  BORT_STATE_DIR  State directory (default: /var/lib/bort)
  BORT_WORK_DIR   Ephemeral working directory (default: /var/tmp/bort-work)
  BORT_MODEL      GitHub Copilot model ID (default: claude-sonnet-4.6)
`);
}

async function main(): Promise<void> {
  const [cmd] = process.argv.slice(2);
  const config = loadConfig();

  switch (cmd) {
    case "login":
      await runLogin(config);
      break;
    case "serve":
      await runServe(config);
      break;
    case "chat": {
      const client = await BortClient.connect(config.sockPath);
      await runPlainUI(client);
      break;
    }
    case "-h":
    case "--help":
    case undefined:
      usage();
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      usage();
      process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
