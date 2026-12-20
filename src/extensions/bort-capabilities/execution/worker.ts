import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv, sshConnection, type Connection } from "@earendil-works/pi-env";
import { resolveAuthenticatedWorker, writeKnownHosts } from "../../../worker-connection.js";

export interface WorkerExecution {
  environment(workspace: string, cwd: string, context: Context): Promise<ExecutionEnv>;
  close(): void;
}

/** Coordinator-side adapter only. Provisioning the execution host is not its responsibility. */
export function createWorkerExecution(options: { host: string; knownHostsFile: string }): WorkerExecution {
  let connection: Connection | undefined;
  let identity = "";
  let nodeId = "";
  let closed = false;
  let pending: Promise<void> = Promise.resolve();
  const refresh = async () => {
    if (closed) throw new Error("Worker execution is closed");
    const authenticated = await resolveAuthenticatedWorker(options);
    if (connection && authenticated.identity === identity) return;
    // This file is exclusively ours. Replacement is atomic and uses only authenticated tailnet keys.
    await writeKnownHosts(authenticated);
    connection?.close();
    connection = sshConnection({
      host: authenticated.host,
      user: "root",
      knownHostsFile: authenticated.knownHostsFile,
      hostKeyAlias: authenticated.hostKeyAlias,
    }).connection;
    identity = authenticated.identity;
    nodeId = authenticated.nodeId;
  };

  return {
    async environment(workspace, cwd, context) {
      const next = pending.then(refresh);
      pending = next.catch(() => {});
      await next;
      const env = new RemoteExecutionEnv({ connection: connection!, id: `bort-worker:${nodeId}`, cwd });
      const made = await env.createDir(workspace, { recursive: true }, context);
      if (!made.ok) throw new Error(`Cannot prepare worker workspace: ${made.error.message}`);
      return env;
    },
    close() { closed = true; connection?.close(); },
  };
}
