import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { atomicJson, installedRelease, readJson, type Installation, type Release } from "./installation.js";

export interface Update {
  id: string;
  action: "update" | "rollback";
  phase: "preparing" | "activating" | "succeeded" | "failed" | "recovery-failed";
  from: Release;
  to?: Release;
  startedAt: string;
  finishedAt?: string;
  message?: string;
}

export async function lastUpdate(installation: Installation): Promise<Update | undefined> {
  try { return await readJson<Update>(installation.paths.operation); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export function needsRecovery(update: Update | undefined): boolean {
  return update !== undefined && ["preparing", "activating", "recovery-failed"].includes(update.phase);
}

/** Called under the installation lock; persist the intent before handing off to another process. */
export async function requestUpdate(installation: Installation, action: Update["action"]): Promise<Update> {
  const receipt = await installation.receipt();
  const previous = await lastUpdate(installation);
  const from = installedRelease(receipt);
  await installation.verify({ directory: await realpath(installation.paths.administration), commit: receipt.deploymentCommit });
  const interrupted = needsRecovery(previous);
  const mismatch = await installation.active().catch(() => undefined) !== from.directory;
  if (action === "update" && (interrupted || mismatch)) {
    throw new Error("The last update needs recovery. Inspect bort update status, then use bort update rollback.");
  }
  let to = action === "rollback" ? (interrupted ? previous!.from : receipt.previous) : undefined;
  if (action === "rollback" && !interrupted && mismatch) {
    // The pointer can be ahead of the receipt even if the intent record was lost.
    // Prefer the recorded application, unless it too is damaged or missing.
    try { await installation.verify(from); to = from; } catch { /* Use the retained previous release. */ }
  }
  if (action === "rollback" && !to) throw new Error("No intact recovery target is recorded");
  // Recovery must remain possible even if the active application is missing or damaged.
  if (action === "update") await installation.verify(from);
  if (to) { await installation.verify(to); await installation.compatible(to); }
  const update: Update = { id: randomUUID(), action, phase: "preparing", from, to, startedAt: new Date().toISOString() };
  await atomicJson(installation.paths.operation, update);
  return update;
}

/** Application update only. The installed administration code remains available if the app fails. */
export async function runUpdate(installation: Installation, update: Update): Promise<void> {
  const originalReceipt = await installation.receipt();
  let disturbedApplication = false;
  const save = () => atomicJson(installation.paths.operation, update);
  try {
    update.to ??= await installation.prepare(update.id, update.from);
    if (update.action === "update" && update.to.commit === update.from.commit) {
      update.message = "Already at the latest main commit; no restart performed.";
    } else {
      await installation.verify(update.to);
      await installation.backup(update.id);
      update.phase = "activating";
      await save();
      disturbedApplication = true;
      await installation.service("stop");
      await installation.select(update.to);
      await installation.service("start");
      await installation.ready();
      await installation.record(update.to, update.from, originalReceipt.deploymentCommit);
      update.message = "Application release activated and chat attachment verified.";
    }
    update.phase = "succeeded";
    update.finishedAt = new Date().toISOString();
    await save();
  } catch (error) {
    update.phase = "failed";
    update.message = String(error);
    if (disturbedApplication) {
      try {
        await installation.service("stop");
        await installation.select(update.from);
        await installation.service("start");
        await installation.ready();
        await atomicJson(installation.paths.receipt, originalReceipt);
        update.message += " Previous release restored; chat attachment verified.";
      } catch (recoveryError) {
        update.phase = "recovery-failed";
        update.message += ` Recovery also failed: ${String(recoveryError)}. Use the installed bort-update command or host access to recover.`;
      }
    }
    update.finishedAt = new Date().toISOString();
    await save();
    throw new Error(update.message);
  }
}
