import { chmod, unlink, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { type Conversation, type ConversationId, createRegistry, Harness } from "@earendil-works/pi-durable";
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
import { createTasksExtension, listTasks, TaskDoc } from "./tasks.js";
import { WorkerHost } from "./worker.js";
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

  // The main conversation works on this machine. A task (a conversation with a `bort.task` record) works on the worker.
  const worker = new WorkerHost(config.workerHost, config.knownHostsPath, (text) => console.error(`[worker] ${text}`));
  let opened: Harness | undefined;
  registry.install(
    createTasksExtension({
      harness: () => {
        if (opened === undefined) throw new Error("The harness is not open yet");
        return opened;
      },
      host: config.workerHost,
      workRoot: config.workerWorkRoot,
    }),
  );

  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: async ({ conversationId, cwd, read }, envContext) => {
        const task = (await read.snapshot(TaskDoc, conversationId, envContext))?.task;
        if (task === undefined || task === null) return new NodeExecutionEnv({ cwd: cwd ?? config.workDir });
        if (task.host !== worker.name) throw new Error(`Task host ${task.host} is not configured`);
        return worker.env(task.cwd, envContext);
      },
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

  opened = harness;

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

    // Set by the connection's first frame (`attach`): the conversation it watches and drives.
    let attached: Conversation | undefined;
    let attaching = false;

    // Attach watch() and stream initial snapshot + subsequent delta ops.
    const attach = async (conversationId: number | undefined) => {
      try {
        const conversation =
          conversationId === undefined ? root : await harness.conversation(conversationId as ConversationId, context);
        if (conversation === undefined) throw new Error(`No conversation ${conversationId}`);
        const record = (await harness.snapshot(TaskDoc, conversation.id, context))?.task ?? undefined;
        if (conversationId !== undefined && conversation.id !== root.id && record === undefined) {
          throw new Error(`Conversation ${conversationId} is not a task`);
        }
        const [watch, modelList] = await Promise.all([conversation.watch(context), listModelInfos(models)]);
        stopWatch = async () => {
          await watch.stop();
        };
        if (stopped) {
          await watch.stop();
          return;
        }
        attached = conversation;
        send(socket, {
          type: "snapshot",
          view: watch.value,
          models: modelList,
          ...(record !== undefined ? { task: { id: conversation.id, title: record.title, host: record.host } } : {}),
        });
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
        socket.end();
      }
    };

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

      if (msg.type === "list_tasks") {
        void listTasks(harness, context)
          .then((tasks) => send(socket, { type: "tasks_result", requestId: msg.requestId, tasks }))
          .catch((err: unknown) => sendError(err, msg.requestId));
        return;
      }
      if (msg.type === "attach") {
        if (attaching) {
          sendError(new Error("Already attached"));
          return;
        }
        attaching = true;
        void attach(msg.conversationId);
        return;
      }
      const conversation = attached;
      if (conversation === undefined) {
        sendError(new Error("Not attached to a conversation yet"), "requestId" in msg ? msg.requestId : undefined);
        return;
      }

      if (msg.type === "input") {
        void conversation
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
        void conversation.abort(context).catch((err: unknown) => sendError(err));
      } else if (msg.type === "configure") {
        void conversation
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
        void conversation
          .compact(msg.instructions, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "reset") {
        void conversation
          .reset(msg.handoff, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "continue") {
        void conversation
          .submit({ type: "continue", requestId: msg.requestId }, context)
          .then(() => send(socket, { type: "ack", requestId: msg.requestId }))
          .catch((err: unknown) => sendError(err, msg.requestId));
      } else if (msg.type === "entries") {
        void conversation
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
    worker.close();
    await sandbox.close().catch(() => {});
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
