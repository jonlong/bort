import { spawn } from "node:child_process";

/** Application-side client of installed administration. Also usable when no daemon is running. */
export async function runUpdateCommand(args: string[]): Promise<void> {
  if (args.length > 1 || (args[0] !== undefined && args[0] !== "status" && args[0] !== "rollback")) {
    throw new Error("Usage: bort update [status|rollback]");
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/local/sbin/bort-update", [args[0] ?? "start"], { stdio: "inherit" });
    child.once("error", error => reject((error as NodeJS.ErrnoException).code === "ENOENT"
      ? new Error("Self-update is not installed on this machine. Install the coordinator through hwat first.") : error));
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`bort-update exited ${code}`)));
  });
}
