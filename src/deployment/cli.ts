import { applyWorker } from "./worker.js";
import { printUpdateStatus } from "./status.js";
import { waitForCoordinator } from "./readiness.js";

// Internal entry point for deployment/coordinator/update, not a capability or daemon command.
async function main(): Promise<void> {
  const [command, argument, ...extra] = process.argv.slice(2);
  const root = process.env.BORT_DEPLOY_ROOT || "";
  const stateDir = `${root}/var/lib/bort`;
  if (extra.length === 0 && command === "apply-worker" && argument) {
    await applyWorker(argument, stateDir);
  } else if (extra.length === 0 && command === "status" && (argument === "running" || argument === "idle")) {
    await printUpdateStatus(root, argument === "running", stateDir);
  } else if (extra.length === 0 && command === "ready" && argument === undefined) {
    await waitForCoordinator(`${stateDir}/bort.sock`);
  } else {
    throw new Error("Usage: deployment CLI apply-worker <40-hex-sha> | status running|idle | ready");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
