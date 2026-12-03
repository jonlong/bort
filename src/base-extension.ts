import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type { BortConfig } from "./config.js";

const PREAMBLE = `You are bort, a personal durable assistant running on Pi Durable.
Be concise, direct, and accurate.
Use your tools (read, write, edit, bash, codemode) to inspect files, run commands, and verify changes before claiming results.
Prefer read over cat/sed, and edit over rewriting whole files when making targeted changes.
Show file paths clearly when working with files.`;

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    const content = await readFile(filePath, "utf8");
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk from `cwd` upward, stopping at the repository root (directory containing `.git`),
 * and return directories in root-to-leaf order so closer AGENTS.md files override/append later.
 */
async function collectProjectDirs(cwd: string): Promise<string[]> {
  const dirs: string[] = [];
  let current = resolve(cwd);
  while (true) {
    dirs.push(current);
    if (await exists(join(current, ".git"))) {
      break;
    }
    const parent = dirname(current);
    if (parent === current) {
      // No .git found anywhere; only include cwd itself (matching pi behavior).
      return [resolve(cwd)];
    }
    current = parent;
  }
  return dirs.reverse();
}

async function loadAgentsMd(config: BortConfig, cwd: string | undefined): Promise<string | undefined> {
  const seen = new Set<string>();
  const sections: string[] = [];

  const addFile = async (filePath: string, label: string) => {
    const abs = resolve(filePath);
    if (seen.has(abs)) return;
    seen.add(abs);
    const content = await readIfExists(abs);
    if (content) {
      sections.push(`<!-- ${label}: ${abs} -->\n${content}`);
    }
  };

  // Global AGENTS.md locations (bort state dir, then ~/.pi/agent)
  await addFile(join(config.stateDir, "AGENTS.md"), "global");
  const home = homedir();
  if (home) {
    await addFile(join(home, ".pi", "agent", "AGENTS.md"), "global");
  }

  // Project AGENTS.md files from git root down to cwd
  if (cwd) {
    const projectDirs = await collectProjectDirs(cwd);
    for (const dir of projectDirs) {
      await addFile(join(dir, "AGENTS.md"), "project");
    }
  }

  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

/**
 * Domain-agnostic base harness extension:
 * - Minimal identity/tool-use preamble
 * - Current working directory
 * - Global and project AGENTS.md instructions
 */
export function createBaseExtension(config: BortConfig): Extension {
  return defineExtension({
    name: "bort.base",
    sections: [
      section("preamble", () => PREAMBLE, { tag: false }),
      section("cwd", (input) => input.env?.cwd),
      section("agents_md", (input) => loadAgentsMd(config, input.env?.cwd)),
    ],
  });
}
