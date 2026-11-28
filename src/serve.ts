import { chmod, unlink } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { FileCredentialStore } from "./credentials.js";
import { createLineParser, encodeFrame, type ClientMessage, type ServerMessage } from "./protocol.js";

function send(socket: Socket, msg: ServerMessage): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(encodeFrame(msg));
  }
}

async function removeStaleSocket(sockPath: string): Promise<void> {
  try {
    await unlink(sockPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
}

export async function runServe(config: BortConfig): Promise<void> {
  await ensureDirs(config);

  const context = BACKGROUND_CONTEXT;
  const credentials = new FileCredentialStore(config.authPath);
  const models = createModels({ credentials });
  models.setProvider(githubCopilotProvider());

  const registry = createRegistry();
  registry.install(CodingTools);

  const env = ({ cwd }: { cwd?: string }) => new NodeExecutionEnv({ cwd: cwd ?? config.workDir });

  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(storage, { models, registry, env }, context);

  const root = await harness.root(context, {
    agent: {
      model: { provider: config.providerId, modelId: config.modelId },
      cwd: config.workDir,
    },
  });

  // Resume any interrupted tasks from before a crash/restart.
  harness.resume();

  await removeStaleSocket(config.sockPath);

  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);

    let stopped = false;
    let stopWatch: (() => Promise<void>) | undefined;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clients.delete(socket);
      if (stopWatch) {
        void stopWatch().catch(() => {});
      }
    };

    socket.on("close", cleanup);
    socket.on("error", cleanup);

    // Attach watch() and stream initial snapshot + subsequent delta ops.
    void (async () => {
      try {
        const watch = await root.watch(context);
        stopWatch = async () => {
          await watch.stop();
        };
        if (stopped) {
          await watch.stop();
          return;
        }
        send(socket, { type: "snapshot", view: watch.value });
        watch.start(async (call) => {
          if (stopped) return;
          if (call.kind === "value") {
            send(socket, { type: "ops", ops: call.ops });
          } else {
            send(socket, { type: "error", message: String(call.error) });
          }
        });
      } catch (err: unknown) {
        send(socket, {
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        });
        socket.destroy();
      }
    })();

    const parse = createLineParser((line) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(line) as ClientMessage;
      } catch {
        send(socket, { type: "error", message: "Invalid JSON frame" });
        return;
      }

      if (msg.type === "input") {
        void root
          .submit(
            {
              type: "input",
              content: msg.content,
              whenBusy: msg.whenBusy,
              requestId: msg.requestId,
            },
            context,
          )
          .then(() => {
            send(socket, { type: "ack", requestId: msg.requestId });
          })
          .catch((err: unknown) => {
            send(socket, {
              type: "error",
              requestId: msg.requestId,
              message: err instanceof Error ? err.message : String(err),
            });
          });
      } else if (msg.type === "abort") {
        void root.abort(context).catch((err: unknown) => {
          send(socket, {
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        });
      }
    });

    socket.on("data", parse);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.sockPath, () => {
      server.off("error", reject);
      resolve();
    });
  });

  await chmod(config.sockPath, 0o600);
  console.log(`bort serve listening on ${config.sockPath}`);
  console.log(`  state: ${config.stateDir}`);
  console.log(`  work:  ${config.workDir}`);
  console.log(`  model: ${config.providerId}/${config.modelId}`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}, shutting down...`);

    for (const client of clients) {
      client.destroy();
    }
    clients.clear();

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await removeStaleSocket(config.sockPath).catch(() => {});
    await harness.close(context).catch((err: unknown) => {
      console.error("Error closing harness:", err);
    });
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
