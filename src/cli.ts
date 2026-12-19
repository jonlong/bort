#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { runServe } from "./core/serve.js";
import { createDefaults } from "./core/defaults/index.js";
import { createModelDefaults, defaultsEnvironmentHelp } from "./core/defaults/models.js";
import {
  createCapabilities, loadCapabilitiesConfig, capabilityCli, capabilitiesEnvironmentHelp,
} from "./extensions/bort-capabilities/index.js";
import { runLoginPrompt } from "./core/ui/login-prompt.js";
import { runPlainUI } from "./core/ui/plain.js";
import { runTui } from "./core/ui/tui.js";
import { updateWorkerInstallation } from "./extensions/bort-capabilities/execution/index.js";

function usage(): void {
  console.log(`Usage: bort [command] [options]

Commands:
  (default)  Attach to the coordinator (auto-starts bort serve if needed)
  chat       Attach to the coordinator (--plain for plain text, --no-spawn to skip auto-start)
${Object.values(capabilityCli).map(command => `  ${command.usage}`).join("\n")}
  login      Sign in to a model provider: login <provider> (or /login in chat)
  serve      Run the durable coordinator daemon in the foreground
  status     Show daemon status (PID, socket, log path)
  stop       Stop the background coordinator daemon
  restart    Restart the background coordinator daemon
  logs [n]   Print the last n lines of the daemon log (default: 80)
  backup     Write a consistent tar backup of state to stdout
  restore    Validate and restore a tar backup from stdin
  update     Update this coordinator and its worker from exact Bort source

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
    await runTui(client, { accounts: createModelDefaults(config).accounts });
  }
}

async function runInstalledUpdate(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/local/sbin/bort-update", args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0) resolve();
      else reject(new Error(`Bort update command exited with code ${code ?? "unknown"}`));
    });
  });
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
      await runLoginPrompt(createModelDefaults(config).accounts, rest[0]);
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
    case "update":
      await runInstalledUpdate(rest.length === 0 ? ["start"] : rest[0] === "status" ? ["status", ...rest.slice(1)] : ["start", ...rest]);
      break;
    case "_update-worker": {
      if (rest.length !== 1) throw new Error("Internal worker update requires exactly one full commit");
      const capabilities = loadCapabilitiesConfig(config.stateDir);
      const script = resolve(dirname(fileURLToPath(import.meta.url)), "../deployment/worker/update");
      await updateWorkerInstallation({
        host: capabilities.workerHost,
        knownHostsFile: capabilities.knownHostsFile,
      }, rest[0], script);
      break;
    }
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
