#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { runBackup, runRestore } from "./backup.js";
import { BortClient } from "./client.js";
import { loadConfig } from "./config.js";
import {
  ensureDaemonRunning,
  getDaemonStatus,
  readDaemonLogs,
  restartDaemon,
  stopDaemon,
} from "./daemon.js";
import { runLogin } from "./login.js";
import { runServe } from "./serve.js";
import { runPlainUI } from "./ui/plain.js";
import { runTui } from "./ui/tui.js";

function usage(): void {
  console.log(`Usage: bort [command] [options]

Commands:
  (default)  Attach to the coordinator (auto-starts bort serve if needed)
  chat       Attach to the coordinator (--plain for plain text, --no-spawn to skip auto-start)
  task <n>   Attach to task n: watch it work on the worker and talk to it directly
  tasks      List tasks
  login      Sign in to GitHub Copilot (device code flow)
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
  BORT_MODEL      GitHub Copilot model ID (default: claude-sonnet-5.5)
  BORT_WORKER     Worker machine's tailnet host name (default: bort-worker)
`);
}

async function runChat(config: ReturnType<typeof loadConfig>, args: string[], taskId?: number): Promise<void> {
  if (!args.includes("--no-spawn")) {
    await ensureDaemonRunning(config);
  }
  const client = await BortClient.connect(config.sockPath, { taskId });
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

  switch (cmd) {
    case "chat":
      await runChat(config, rest);
      break;
    case "task": {
      const id = Number(rest[0]);
      if (!Number.isSafeInteger(id) || id <= 0) {
        console.error("Usage: bort task <number>   (see: bort tasks)");
        process.exit(1);
      }
      await runChat(config, rest.slice(1), id);
      break;
    }
    case "tasks": {
      await ensureDaemonRunning(config);
      const tasks = await BortClient.listTasks(config.sockPath);
      if (tasks.length === 0) {
        console.log("No tasks yet.");
      }
      for (const task of tasks) {
        console.log(`${String(task.id).padStart(4)}  ${task.busy ? "working" : "idle   "}  ${task.title}`);
      }
      break;
    }
    case "login":
      await runLogin(config);
      break;
    case "serve":
      await runServe(config);
      break;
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
