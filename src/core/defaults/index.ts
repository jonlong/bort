import { join } from "node:path";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { BortConfig } from "../config.js";
import type { RuntimeOptions } from "../serve.js";
import { createInstructions } from "./instructions.js";
import { createWorkingDirectory } from "./working-directory.js";
import { createModelDefaults, initialModel } from "./models.js";
import { createMcp } from "./mcp/index.js";
import { createFilesystemSkillSource } from "./skills/filesystem.js";
import { createSkills } from "./skills/index.js";

/** Our chosen equipment and behavior for an ordinary agent. The runtime accepts other choices. */
export async function createDefaults(config: BortConfig): Promise<RuntimeOptions> {
  const { models } = createModelDefaults(config);
  const model = initialModel();
  const images = await createNodePhotonImages();
  const mcp = await createMcp(join(config.stateDir, "mcp.json"));
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
  return {
    models,
    // No model unless BORT_MODEL names one; /login or /model chooses it for a new coordinator.
    agent: model ? { model } : {},
    extensions: [
      createInstructions(config.stateDir),
      createSkills(createFilesystemSkillSource()),
      createWorkingDirectory(),
      createCodingTools({ images }),
      createFitImagesExtension(images),
      createCodemodeExtension({ sandbox }),
      ...mcp.extensions,
    ],
    settings: {
      retry: { maxRetries: 3 },
      compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000, backgroundTokens: 32768 },
      progress: { partialIntervalMs: 100, outputIntervalMs: 100, persistWithinMs: 1000 },
      toolExecution: "parallel",
    },
    close: async () => { await Promise.all([sandbox.close(), mcp.close()]); },
  };
}
