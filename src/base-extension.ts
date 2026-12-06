import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type { BortConfig } from "./config.js";
import { loadInstructions } from "./instructions.js";

const PREAMBLE = `You are bort, a personal durable assistant running on Pi Durable.
Be concise, direct, and accurate.
Use your tools (read, write, edit, bash, codemode) to inspect files, run commands, and verify changes before claiming results.
Prefer read over cat/sed, and edit over rewriting whole files when making targeted changes.
Show file paths clearly when working with files.`;

/** Domain-agnostic framing. Delegation policy belongs to the task extension. */
export function createBaseExtension(config: BortConfig): Extension {
  return defineExtension({
    name: "bort.base",
    sections: [
      section("preamble", () => PREAMBLE, { tag: false }),
      section("cwd", (input) => input.env?.cwd),
      section("agents_md", (input, context) => loadInstructions(config.stateDir, input.env, context)),
    ],
  });
}
