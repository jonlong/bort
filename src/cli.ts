#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { runBackup, runRestore } from "./backup.js";
import { loadConfig } from "./config.js";
import { BortClient } from "./client.js";
import { runLogin } from "./login.js";
import { runServe } from "./serve.js";
import { runPlainUI } from "./ui/plain.js";
import { runTui } from "./ui/tui.js";

function usage(): void {
  console.log(`Usage: bort <command>

Commands:
  login    Sign in to GitHub Copilot (device code flow)
  serve    Run the durable coordinator daemon
  chat     Attach to the coordinator over its Unix socket (--plain for plain text)
  backup   Write a consistent tar backup of state to stdout
  restore  Validate and restore a tar backup from stdin

Environment:
  BORT_STATE_DIR  State directory (default: /var/lib/bort)
  BORT_WORK_DIR   Ephemeral working directory (default: /var/tmp/bort-work)
  BORT_MODEL      GitHub Copilot model ID (default: claude-sonnet-5.5)
`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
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
      const usePlain = rest.includes("--plain") || !process.stdin.isTTY;
      if (usePlain) {
        await runPlainUI(client);
      } else {
        await runTui(client);
      }
      break;
    }
    case "backup":
      await runBackup(config);
      break;
    case "restore":
      await runRestore(config);
      break;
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
