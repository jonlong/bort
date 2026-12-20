import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { inspectWorker } from "./worker.js";

const exec = promisify(execFile);
const commitPattern = /^[0-9a-f]{40}$/;
type Installation = { activeCommit: string | null; receiptCommit: string | null; error?: string };

function receiptCommit(value: unknown, role: string): string {
  const receipt = value as { role?: unknown; sourceCommit?: unknown } | null;
  if (receipt?.role !== role || typeof receipt.sourceCommit !== "string" || !commitPattern.test(receipt.sourceCommit)) {
    throw new Error(`Invalid ${role} installation receipt`);
  }
  return receipt.sourceCommit;
}

async function inspectCoordinator(root: string): Promise<Installation> {
  const installation: Installation = { activeCommit: null, receiptCommit: null };
  const errors: string[] = [];
  try {
    installation.receiptCommit = receiptCommit(JSON.parse(await readFile(`${root}/var/lib/bort-install/receipt.json`, "utf8")), "coordinator");
  } catch (error) { errors.push(String(error)); }
  try {
    const current = `${root}/opt/bort/current`;
    const exists = await lstat(current).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    const target = exists ? await realpath(current) : `${root}/opt/bort/source`;
    const { stdout } = await exec("git", ["-C", target, "rev-parse", "--verify", "HEAD^{commit}"]);
    if (!commitPattern.test(stdout.trim())) throw new Error("Invalid active coordinator commit");
    installation.activeCommit = stdout.trim();
  } catch (error) { errors.push(String(error)); }
  if (errors.length) installation.error = errors.join("; ");
  return installation;
}

export async function printUpdateStatus(root: string, running: boolean, stateDir: string): Promise<void> {
  let saved = { phase: "never-run", sourceCommit: null as string | null, result: null as string | null, updatedAt: null as string | null };
  try {
    const value = JSON.parse(await readFile(`${root}/var/lib/bort-install/update-status.json`, "utf8"));
    if (typeof value.phase !== "string") throw new Error("Invalid update status");
    saved = { phase: value.phase, sourceCommit: value.sourceCommit ?? null, result: value.result ?? null, updatedAt: value.updatedAt ?? null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") saved = { ...saved, phase: "unknown", result: String(error) };
  }
  const coordinator = await inspectCoordinator(root);
  let worker: Installation;
  try {
    const value = await inspectWorker(stateDir) as { activeCommit?: unknown; receipt?: unknown } | null;
    if (typeof value?.activeCommit !== "string" || !commitPattern.test(value.activeCommit)) throw new Error("Invalid active worker commit");
    worker = { activeCommit: value.activeCommit, receiptCommit: receiptCommit(value.receipt, "worker") };
  } catch (error) {
    worker = { activeCommit: null, receiptCommit: null, error: String(error) };
  }
  const interrupted = !running && !["never-run", "succeeded", "failed", "unknown"].includes(saved.phase);
  const commits = [coordinator.activeCommit, coordinator.receiptCommit, worker.activeCommit, worker.receiptCommit];
  const knownCommits = commits.filter(commit => commit !== null);
  const consistency = running ? "updating" : new Set(knownCommits).size > 1 ? "mismatch"
    : commits.includes(null) ? "unverified" : "consistent";
  console.log(JSON.stringify({
    ...saved,
    phase: interrupted ? "interrupted" : saved.phase,
    ...(interrupted ? { lastPhase: saved.phase, result: "Updater stopped before recording completion; inspect the log and installation commits" } : {}),
    running, consistency, coordinator, worker,
  }));
}
