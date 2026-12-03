import { chmod, unlink, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { createBaseExtension } from "./base-extension.js";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { FileCredentialStore } from "./credentials.js";
import {
  createLineParser,
  encodeFrame,
  type ClientMessage,
  type ModelInfo,
  type ServerMessage,
} from "./protocol.js";

function send(socket: Socket, msg: ServerMessage): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(encodeFrame(msg));
  }
}

async function removeFileIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }
}

async function listModelInfos(models: Models): Promise<ModelInfo[]> {
  let list = models.getModels();
  try {
    const avail = await models.getAvailable();
    if (avail.length > 0) list = avail;
  } catch {
    // Fall back to synchronous catalog if auth isn't configured yet.
  }
  return list.map((m) => ({
    provider: m.provider,
    id: m.id,
    name: m.name,
    contextWindow: m.contextWindow,
    reasoning: m.reasoning,
    thinkingLevels: getSupportedThinkingLevels(m),
  }));
}

export async function runServe(config: BortConfig): Promise<void> {
  await ensureDirs(config);

  const context = BACKGROUND_CONTEXT;
  const credentials = new FileCredentialStore(config.authPath);
  const models = createModels({ credentials });
  models.setProvider(githubCopilotProvider());

  const images = await createNodePhotonImages();
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });

  const registry = createRegistry();
  registry.install(createBaseExtension(config));
  registry.install(createCodingTools({ images }));
  registry.install(createFitImagesExtension(images));
  registry.install(createCodemodeExtension({ sandbox }));

  const env = ({ cwd }: { cwd?: string }) => new NodeExecutionEnv({ cwd: cwd ?? config.workDir });

  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env,
      settings: {
        retry: { maxRetries: 3 },
        compaction: {
          enabled: true,
          reserveTokens: 16384,
          keepRecentTokens: 20000,
          backgroundTokens: 32768,
        },
        progress: {
          partialIntervalMs: 100,
          outputIntervalMs: 100,
          persistWithinMs: 1000,
        },
        toolExecution: "parallel",
      },
      onReport: (report) => {
        console.error(`[bort report:${report.kind}]`, report.error);
      },
    },
    context,
  );

  const root = await harness.root(context, {
    agent: {
      model: { provider: config.providerId, modelId: config.modelId },
      cwd: config.workDir,
    },
  });

  // Resume any interrupted tasks from before a crash/restart.
  harness.resume();

  await removeFileIfExists(config.sockPath);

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
        const [watch, modelList] = await Promise.all([root.watch(context), listModelInfos(models)]);
        stopWatch = async () => {
          await watch.stop();
        };
        if (stopped) {
          await watch.stop();
          return;
        }
        send(socket, { type: "snapshot", view: watch.value, models: modelList });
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

      const sendError = (err: unknown, requestId?: string) => {
        send(socket, {
          type: "error",
          requestId,
          message: err instanceof Error ? err.message : String(err),
        });
      };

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
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "abort") {
        void root.abort(context).catch((err: unknown) => sendError(err));
      } else if (msg.type === "configure") {
        void root
          .configure(
            {
              ...(msg.model !== undefined ? { model: msg.model } : {}),
              ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
            },
            context,
          )
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "compact") {
        void root
          .compact(msg.instructions, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "reset") {
        void root
          .reset(msg.handoff, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "continue") {
        void root
          .submit({ type: "continue", requestId: msg.requestId }, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "entries") {
        void root
          .entries(msg.query, msg.limit, undefined, context)
          .then((page) => send(socket, { type: "entries_result", requestId: msg.requestId, page }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "list_models") {
        void listModelInfos(models)
          .then((modelList) => send(socket, { type: "models_result", requestId: msg.requestId, models: modelList }))
          .catch((err: unknown) => sendError(err, msg.requestId));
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
  await writeFile(config.pidPath, `${process.pid}\n`, { mode: 0o600 });

  console.log(`bort serve listening on ${config.sockPath} (pid ${process.pid})`);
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
    await removeFileIfExists(config.sockPath).catch(() => {});
    await removeFileIfExists(config.pidPath).catch(() => {});
    await harness.close(context).catch((err: unknown) => {
      console.error("Error closing harness:", err);
    });
    await sandbox.close().catch(() => {});
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
