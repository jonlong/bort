import { chmod, unlink, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { createAttachmentServer } from "./attachments.js";
import { createBaseExtension } from "./base-extension.js";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { FileCredentialStore } from "./credentials.js";
import { createEnvironmentResolver } from "./execution/index.js";
import { createDirectoryExtension } from "./execution/directory-extension.js";
import { createWorkerExecution } from "./execution/worker.js";
import type { ModelInfo } from "./protocol.js";
import { createTaskExtension } from "./task-extension.js";
import { createTasks } from "./tasks/index.js";
import { TaskAnchor } from "./tasks/ownership.js";

async function removeFileIfExists(path: string): Promise<void> {
  try { await unlink(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function listModelInfos(models: Models): Promise<ModelInfo[]> {
  let list = models.getModels();
  try {
    const available = await models.getAvailable();
    if (available.length > 0) list = available;
  } catch { /* Fall back to the catalog before login. */ }
  return list.map(model => ({
    provider: model.provider, id: model.id, name: model.name,
    contextWindow: model.contextWindow, reasoning: model.reasoning,
    thinkingLevels: getSupportedThinkingLevels(model),
  }));
}

/** Composition and daemon lifetime. Task management, execution, and attachment own their internals. */
export async function runServe(config: BortConfig): Promise<void> {
  await ensureDirs(config);
  const context = BACKGROUND_CONTEXT;
  const models = createModels({ credentials: new FileCredentialStore(config.authPath) });
  models.setProvider(githubCopilotProvider());
  const images = await createNodePhotonImages();
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  const registry = createRegistry();
  registry.install(createBaseExtension(config));
  registry.install(createDirectoryExtension());
  registry.install(createCodingTools({ images }));
  registry.install(createFitImagesExtension(images));
  registry.install(createCodemodeExtension({ sandbox }));
  registry.install(defineExtension({ name: "bort.task-ownership", tasks: [TaskAnchor] }));
  const worker = createWorkerExecution({ host: config.workerHost, knownHostsFile: config.workerKnownHostsPath });
  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(storage, {
    models, registry, env: createEnvironmentResolver(config.workDir, worker),
    settings: {
      retry: { maxRetries: 3 },
      compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
      progress: { partialIntervalMs: 100, outputIntervalMs: 100, persistWithinMs: 1000 },
      toolExecution: "parallel",
    },
    onReport: report => { console.error(`[bort report:${report.kind}]`, report.error); },
  }, context);
  const root = await harness.root(context, {
    agent: { model: { provider: config.providerId, modelId: config.modelId }, cwd: config.workDir },
  });
  const tasks = createTasks(harness, config.workerWorkDir);
  registry.install(createTaskExtension(tasks));
  // Recovery sees the complete registry and the persisted execution placement.
  harness.resume();

  await removeFileIfExists(config.sockPath);
  const attachments = createAttachmentServer({ harness, root, tasks, context, listModels: () => listModelInfos(models) });
  const { server } = attachments;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.sockPath, () => { server.off("error", reject); resolve(); });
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
    attachments.disconnect();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeFileIfExists(config.sockPath).catch(() => {});
    await removeFileIfExists(config.pidPath).catch(() => {});
    await harness.close(context).catch(error => { console.error("Error closing harness:", error); });
    worker.close();
    await sandbox.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
