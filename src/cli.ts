#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { runBackup, runRestore } from "./core/backup.js";
import { BortClient } from "./core/client.js";
import { loadConfig } from "./core/config.js";
import {
  ensureDaemonRunning,
  getDaemonStatus,
  readDaemonLogs,
  restartDaemon,
  stopDaemon,
} from "./core/daemon.js";
import { runLogin } from "./core/login.js";
import { runServe } from "./core/serve.js";
import { createDefaults } from "./core/defaults/index.js";
import { createModelDefaults, defaultsEnvironmentHelp } from "./core/defaults/models.js";
import {
  createCapabilities, loadCapabilitiesConfig, capabilityCli, capabilitiesEnvironmentHelp,
} from "./extensions/bort-capabilities/index.js";
import { runPlainUI } from "./core/ui/plain.js";
import { runTui } from "./core/ui/tui.js";

function usage(): void {
  console.log(`Usage: bort [command] [options]

Commands:
  (default)  Attach to the coordinator (auto-starts bort serve if needed)
  chat       Attach to the coordinator (--plain for plain text, --no-spawn to skip auto-start)
${Object.values(capabilityCli).map(command => `  ${command.usage}`).join("\n")}
  login      Sign in to a model provider: login [provider] (default: BORT_MODEL's provider)
  serve      Run the durable coordinator daemon in the foreground
  status     Show daemon status (PID, socket, log path)
  stop       Stop the background coordinator daemon
  restart    Restart the background coordinator daemon
  logs [n]   Print the last n lines of the daemon log (default: 80)
  backup     Write a consistent tar backup of state to stdout
  restore    Validate and restore a tar backup from stdin

Environment:
  BORT_STATE_DIR  State directory (default: /var/lib/bort)
  BORT_WORK_DIR   Ephemeral working directory (default: /var/tmp/bort-work)
${defaultsEnvironmentHelp}
${capabilitiesEnvironmentHelp}
`);
}

async function runChat(config: ReturnType<typeof loadConfig>, args: string[], conversationId?: string): Promise<void> {
  if (!args.includes("--no-spawn")) {
    await ensureDaemonRunning(config);
  }
  const client = await BortClient.connect(config.sockPath, conversationId);
  const usePlain = args.includes("--plain") || !process.stdin.isTTY;
  if (usePlain) {
    await runPlainUI(client);
  } else {
    await runTui(client);
  }
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const config = loadConfig();

  // Allow `bort` or `bort --plain` / `bort --no-spawn` to default directly to chat.
  if (cmd === undefined || cmd === "--plain" || cmd === "--no-spawn") {
    const chatArgs = cmd ? [cmd, ...rest] : rest;
    await runChat(config, chatArgs);
    return;
  }

  const capability = Object.hasOwn(capabilityCli, cmd) ? capabilityCli[cmd as keyof typeof capabilityCli] : undefined;
  if (capability) {
    if (!rest.includes("--no-spawn")) await ensureDaemonRunning(config);
    const client = await BortClient.connect(config.sockPath);
    let target: { id: string; args: string[] };
    try { target = await capability.conversation(client, rest); }
    finally { client.close(); }
    await runChat(config, target.args, target.id);
    return;
  }

  switch (cmd) {
    case "chat":
      await runChat(config, rest);
      break;
    case "login": {
      const { models, model, loginMethod } = createModelDefaults(config.authPath);
      const providerId = rest[0] ?? model.provider;
      if (!models.getProvider(providerId)) {
        throw new Error(`Unknown provider "${providerId}". Providers: ${models.getProviders().map(p => p.id).join(", ")}`);
      }
      await runLogin(config, models, providerId, loginMethod);
      break;
    }
    case "serve": {
      const defaults = await createDefaults(config);
      const capabilities = createCapabilities(loadCapabilitiesConfig(config.stateDir), config.workDir);
      await runServe(config, defaults, capabilities);
      break;
    }
    case "status": {
      const status = await getDaemonStatus(config);
      if (status.running) {
        console.log(`bort serve is running${status.pid ? ` (pid ${status.pid})` : ""}`);
      } else {
        console.log("bort serve is stopped");
      }
      console.log(`  socket: ${status.sockPath}`);
      console.log(`  log:    ${status.logPath}`);
      break;
    }
    case "stop": {
      const stopped = await stopDaemon(config);
      console.log(stopped ? "bort serve stopped" : "bort serve is not running");
      break;
    }
    case "restart": {
      await restartDaemon(config);
      const status = await getDaemonStatus(config);
      console.log(`bort serve restarted${status.pid ? ` (pid ${status.pid})` : ""}`);
      break;
    }
    case "logs": {
      const n = rest[0] ? Number.parseInt(rest[0], 10) : 80;
      const lines = Number.isFinite(n) && n > 0 ? n : 80;
      console.log(await readDaemonLogs(config, lines));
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
