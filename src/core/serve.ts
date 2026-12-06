import { chmod, unlink, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createAttachmentServer } from "./attachments.js";
import { createBaseExtension } from "./base-extension.js";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
import { FileCredentialStore } from "./credentials.js";
import { createDirectoryExtension } from "./directory-extension.js";
import { createExtensionCheck, type ExtensionInstallation } from "./extension.js";
import type { ModelInfo } from "./protocol.js";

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

/** Domain-agnostic daemon. The application may install one native extension with narrow host hooks. */
export async function runServe(config: BortConfig, installation?: ExtensionInstallation): Promise<void> {
  await ensureDirs(config);
  const context = BACKGROUND_CONTEXT;
  const models = createModels({ credentials: new FileCredentialStore(config.authPath) });
  models.setProvider(githubCopilotProvider());
  const images = await createNodePhotonImages();
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  const registry = createRegistry();
  registry.install(createBaseExtension(config));
  registry.install(createDirectoryExtension());
  registry.install(createExtensionCheck(registry));
  registry.install(createCodingTools({ images }));
  registry.install(createFitImagesExtension(images));
  registry.install(createCodemodeExtension({ sandbox }));
  if (installation) registry.install(installation.extension);
  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(storage, {
    models, registry,
    env: installation?.environment ?? (({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? config.workDir })),
    settings: {
      retry: { maxRetries: 3 },
      compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
      progress: { partialIntervalMs: 100, outputIntervalMs: 100, persistWithinMs: 1000 },
      toolExecution: "parallel",
    },
    onReport: report => { console.error(`[bort report:${report.kind}]`, report.error); },
  }, context);
  installation?.initialize?.(harness);
  const root = await harness.root(context, {
    agent: { model: { provider: config.providerId, modelId: config.modelId }, cwd: config.workDir },
  });
  // Recovery starts after the extension's runtime initialization.
  harness.resume();

  await removeFileIfExists(config.sockPath);
  const attachments = createAttachmentServer({ harness, root, commands: installation?.commands, context, listModels: () => listModelInfos(models) });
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
    installation?.close?.();
    await sandbox.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
