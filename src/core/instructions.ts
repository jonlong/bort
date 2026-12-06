import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";

const SHARED_INSTRUCTIONS = `Be concise, direct, and accurate.
Use your tools (read, write, edit, bash, codemode) to inspect files, run commands, and verify changes before claiming results.
Prefer read over cat/sed, and edit over rewriting whole files when making targeted changes.
Show file paths clearly when working with files.`;

/** Assemble shared instructions for each model request. Agent roles belong to capabilities. */
export function createInstructions(stateDir: string): Extension {
  return defineExtension({
    // Keep the native registration name stable for saved conversation selections.
    name: "bort.base",
    sections: [
      section("preamble", () => SHARED_INSTRUCTIONS, { tag: false }),
      section("cwd", input => input.env?.cwd),
      section("agents_md", (input, context) => loadInstructions(stateDir, input.env, context)),
    ],
  });
}

/** Global steering is coordinator-local; project steering follows the execution environment. */
export async function loadInstructions(stateDir: string, env: ExecutionEnv | undefined, context: Context): Promise<string | undefined> {
  const sections: string[] = [];
  const seen = new Set<string>();
  const add = (namespace: string, path: string, content: string) => {
    const key = `${namespace}:${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (content.trim()) sections.push(`<!-- ${namespace}: ${path} -->\n${content.trim()}`);
  };
  for (const path of [join(stateDir, "AGENTS.md"), join(homedir(), ".pi", "agent", "AGENTS.md")]) {
    try { add("global", path, await readFile(path, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  if (!env) return sections.join("\n\n") || undefined;
  const path = async (...parts: string[]) => {
    const result = await env.joinPath(parts, context);
    if (!result.ok) throw result.error;
    return result.value;
  };
  const resolved = await env.absolutePath(".", context);
  if (!resolved.ok) throw resolved.error;
  const cwd = resolved.value;
  const dirs: string[] = [];
  let current = cwd;
  while (true) {
    dirs.push(current);
    const git = await env.exists(await path(current, ".git"), context);
    if (!git.ok) throw git.error;
    if (git.value) break;
    const parent = await path(current, "..");
    if (parent === current) { dirs.splice(0, dirs.length, cwd); break; }
    current = parent;
  }
  for (const dir of dirs.reverse()) {
    const file = await path(dir, "AGENTS.md");
    const content = await env.readTextFile(file, context);
    if (content.ok) add(`project:${env.id}`, file, content.value);
    else if (content.error.code !== "not_found") throw content.error;
  }
  return sections.join("\n\n") || undefined;
}
