import { spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../src/core/config.js";
import { Installation, atomicJson, execute } from "./installation.js";
import { lastUpdate, needsRecovery, requestUpdate, runUpdate, type Update } from "./update.js";

async function launch(installation: Installation, action: Update["action"]): Promise<void> {
  // FD 9 is the kernel lock held by deployment/coordinator/update. Pass that same
  // open description to the detached runner: there is no unlocked handoff.
  fstatSync(9);
  const log = await open(installation.paths.log, "a", 0o600);
  try {
    const update = await requestUpdate(installation, action);
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "run", update.id], {
        detached: true, stdio: ["ignore", log.fd, log.fd, 9],
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
    } catch (error) {
      await atomicJson(installation.paths.operation, { ...update, phase: "failed", message: String(error), finishedAt: new Date().toISOString() });
      throw error;
    }
    console.log(`Started ${action} ${update.id}. This is not a success report. Chat will disconnect during activation. Reattach with bort chat --no-spawn, then inspect bort update status. Log: ${installation.paths.log}`);
  } finally { await log.close(); }
}

async function main(): Promise<void> {
  if (process.getuid?.() !== 0) throw new Error("Installed coordinator administration requires root");
  const [command, argument, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("Unexpected arguments");
  let commandLock: number | undefined = 9;
  const installation = new Installation(loadConfig(), undefined, (command, args, options) => execute(command, args, { ...options, lockFd: commandLock }));
  if (command === "run") {
    commandLock = 3;
    fstatSync(commandLock);
    const update = await lastUpdate(installation);
    if (!update || update.id !== argument || update.phase !== "preparing") throw new Error("Missing or changed update intent");
    console.error(`\n${update.startedAt} ${update.action} ${update.id}`);
    await runUpdate(installation, update);
  } else if (command === "status" && (argument === "locked" || argument === "idle")) {
    // The wrapper holds a shared lock when idle. During an update, each record is
    // atomic but observations can span phases; explicitly label that case.
    commandLock = undefined;
    const receipt = await installation.receipt();
    const update = await lastUpdate(installation);
    const activeDirectory = await installation.active().catch(() => "unavailable");
    console.log(JSON.stringify({
      activity: argument === "locked" ? "running (observations may change)"
        : needsRecovery(update) || activeDirectory !== receipt.sourceDirectory ? "interrupted or recovery required" : "idle",
      activeDirectory, pointerMatchesReceipt: activeDirectory === receipt.sourceDirectory,
      receipt, update, log: installation.paths.log,
    }, null, 2));
  } else if ((command === "start" || command === "rollback") && argument === undefined) {
    await launch(installation, command === "start" ? "update" : "rollback");
  } else {
    throw new Error("Use the installed bort-update start|status|rollback entry point");
  }
}

main().catch(error => { console.error(String(error)); process.exitCode = 1; });
