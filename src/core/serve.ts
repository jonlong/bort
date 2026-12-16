import { chmod, unlink, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, type AgentChange, type Extension, type HarnessSettings } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createConnections } from "./connections.js";
import { isSocketLive } from "./daemon.js";
import type { BortConfig } from "./config.js";
import { ensureDirs } from "./config.js";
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

export type RuntimeOptions = {
  models: Models;
  extensions?: readonly Extension[];
  agent?: AgentChange;
  settings?: HarnessSettings;
  close?(): void | Promise<void>;
};

/** Runtime infrastructure receives agent choices; it does not choose the provider, tools, or tuning. */
export async function runServe(config: BortConfig, runtime: RuntimeOptions, installation?: ExtensionInstallation): Promise<void> {
  await ensureDirs(config);
  // One daemon per state directory, however it was started: a second would resume the same
  // durable work beside the first and then take over its socket. A crashed daemon's socket does not answer.
  if (await isSocketLive(config.sockPath)) {
    throw new Error(`bort serve is already running for ${config.stateDir} (${config.sockPath}); use bort restart`);
  }
  const context = BACKGROUND_CONTEXT;
  const { models } = runtime;
  const registry = createRegistry();
  for (const extension of runtime.extensions ?? []) registry.install(extension);
  registry.install(createExtensionCheck(registry));
  if (installation) registry.install(installation.extension);
  const storage = await openNodeSqliteStorage(config.dbPath);
  const harness = await Harness.open(storage, {
    models, registry,
    env: installation?.environment ?? (({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? config.workDir })),
    settings: runtime.settings,
    onReport: report => { console.error(`[bort report:${report.kind}]`, report.error); },
  }, context);
  installation?.initialize?.(harness);
  const root = await harness.root(context, {
    agent: { ...runtime.agent, cwd: runtime.agent?.cwd ?? config.workDir },
  });
  // Recovery starts after the extension's runtime initialization.
  harness.resume();

  await removeFileIfExists(config.sockPath);
  const connections = createConnections({ harness, root, commands: installation?.commands, context, listModels: () => listModelInfos(models) });
  const { server } = connections;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.sockPath, () => { server.off("error", reject); resolve(); });
  });
  await chmod(config.sockPath, 0o600);
  await writeFile(config.pidPath, `${process.pid}\n`, { mode: 0o600 });
  console.log(`bort serve listening on ${config.sockPath} (pid ${process.pid})`);
  console.log(`  state: ${config.stateDir}`);
  console.log(`  work:  ${config.workDir}`);
  const agent = await root.agent(context);
  if (agent.model) console.log(`  model: ${agent.model.provider}/${agent.model.modelId}`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\nReceived ${signal}, shutting down...`);
    connections.disconnect();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeFileIfExists(config.sockPath).catch(() => {});
    await removeFileIfExists(config.pidPath).catch(() => {});
    await harness.close(context).catch(error => { console.error("Error closing harness:", error); });
    installation?.close?.();
    try { await runtime.close?.(); }
    catch (error) { console.error("Error closing runtime resources:", error); }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
