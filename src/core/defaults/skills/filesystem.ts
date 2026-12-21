import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv, FileInfo } from "@earendil-works/pi-durable/env";
import { parse } from "yaml";
import type { SkillReference, SkillSource } from "./index.js";

type SkillCandidate = { path: string; defaultName: string };
export type SkillRoots = (env: ExecutionEnv, context: Context) => Promise<readonly string[]>;

/** Pi's global and project skill locations, resolved inside the conversation's execution environment. */
export async function defaultSkillRoots(env: ExecutionEnv, context: Context): Promise<readonly string[]> {
  const [global, project] = await Promise.all([
    env.absolutePath("~/.pi/agent/skills", context),
    env.absolutePath(".pi/skills", context),
  ]);
  if (!global.ok) throw global.error;
  if (!project.ok) throw project.error;
  return [...new Set([global.value, project.value])];
}

/** Filesystem Agent Skills discovered and read through the active local or remote ExecutionEnv. */
export function createFilesystemSkillSource(roots: SkillRoots = defaultSkillRoots): SkillSource {
  return {
    async list(env, context) {
      return loadFilesystemSkills(env, await roots(env, context), context);
    },
  };
}

/**
 * Discover skills using Pi's core rules: a directory containing SKILL.md is one skill and is not
 * searched further; otherwise root Markdown files and nested SKILL.md files are considered.
 * Hidden entries, node_modules, and symbolic links are skipped.
 */
export async function loadFilesystemSkills(
  env: ExecutionEnv,
  roots: readonly string[],
  context: Context,
): Promise<SkillReference[]> {
  const candidates = (await Promise.all(roots.map(root => discover(env, root, true, context)))).flat();
  const skills = new Map<string, SkillReference>();
  const paths = new Set<string>();
  for (const candidate of candidates) {
    if (paths.has(candidate.path)) continue;
    const skill = await loadSkill(env, candidate, context);
    if (!skill || skills.has(skill.name)) continue;
    paths.add(candidate.path);
    skills.set(skill.name, skill);
  }
  return [...skills.values()];
}

async function discover(
  env: ExecutionEnv,
  directory: string,
  includeRootMarkdown: boolean,
  context: Context,
): Promise<SkillCandidate[]> {
  const entries = await entriesOrEmpty(env, directory, context);
  const declared = entries.find(entry => entry.kind === "file" && entry.name === "SKILL.md");
  if (declared) return [{ path: declared.path, defaultName: baseName(directory) }];

  const found: SkillCandidate[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.kind === "symlink") continue;
    if (entry.kind === "directory") {
      found.push(...await discover(env, entry.path, false, context));
    } else if (includeRootMarkdown && entry.kind === "file" && entry.name.endsWith(".md")) {
      found.push({ path: entry.path, defaultName: baseName(directory) });
    }
  }
  return found;
}

async function entriesOrEmpty(env: ExecutionEnv, path: string, context: Context): Promise<FileInfo[]> {
  const result = await env.listDir(path, context);
  if (result.ok) return result.value;
  if (result.error.code === "not_found") return [];
  throw result.error;
}

async function loadSkill(
  env: ExecutionEnv,
  candidate: SkillCandidate,
  context: Context,
): Promise<SkillReference | undefined> {
  const result = await env.readTextFile(candidate.path, context);
  if (!result.ok) {
    if (result.error.code === "not_found") return undefined;
    throw result.error;
  }

  let frontmatter: Record<string, unknown>;
  try { frontmatter = parseFrontmatter(result.value); }
  catch { return undefined; }
  const description = frontmatter.description;
  if (typeof description !== "string" || description.trim() === "") return undefined;
  const name = typeof frontmatter.name === "string" && frontmatter.name !== ""
    ? frontmatter.name
    : candidate.defaultName;

  return {
    name: copyString(name),
    description: copyString(description),
    path: candidate.path,
    disableModelInvocation: frontmatter["disable-model-invocation"] === true,
  };
}

/** Pi-compatible YAML frontmatter extraction for the metadata needed to list a skill. */
function parseFrontmatter(content: string): Record<string, unknown> {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---")) return {};
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return {};
  const value: unknown = parse(normalized.slice(4, end));
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return trimmed.slice(at + 1);
}

// Avoid retaining a whole SKILL.md through a long parsed substring in V8.
function copyString(value: string): string {
  return ` ${value}`.slice(1);
}
