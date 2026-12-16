import type { JsonValue } from "@earendil-works/chord/json";
import type { McpClient, McpRequestOptions } from "@earendil-works/pi-mcp";

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";
export const SKILL_LIMITS = { files: 512, bytes: 16 * 1024 * 1024 } as const;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_LIST_PAGES = 1_000;

export type SkillFrontmatter = { name: string; description: string; [key: string]: unknown };
export type SkillResource = { [key: string]: JsonValue; uri: string; digest: string; size: number };
export type McpSkill = {
  uri: string;
  frontmatter: SkillFrontmatter;
  resources: SkillResource[] | "dynamic";
  _meta?: Record<string, unknown>;
};
export type SkillsCapability = { directoryRead?: boolean };

export function skillsCapability(client: McpClient): SkillsCapability | undefined {
  const extensions = client.serverCapabilities?.extensions;
  if (!extensions || !(SKILLS_EXTENSION_ID in extensions)) return undefined;
  const value = extensions[SKILLS_EXTENSION_ID];
  if (!record(value) || (value.directoryRead !== undefined && typeof value.directoryRead !== "boolean")) {
    throw new Error("MCP server declared a malformed Skills capability");
  }
  if (!client.serverCapabilities?.resources) {
    throw new Error("MCP server declared Skills without the required resources capability");
  }
  return value as SkillsCapability;
}

export async function listSkills(client: McpClient, options: McpRequestOptions = {}): Promise<McpSkill[]> {
  const skills: McpSkill[] = [];
  const seenCursors = new Set<string>();
  const seenUris = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const result = await client.request<unknown>("skills/list", cursor === undefined ? undefined : { cursor }, options);
    const parsed = parseListResult(result, modern(client));
    for (const skill of parsed.skills) {
      const key = canonicalUri(skill.uri);
      if (seenUris.has(key)) throw new Error("MCP skills/list returned the same skill more than once");
      seenUris.add(key);
      skills.push(skill);
    }
    if (parsed.nextCursor === undefined) return skills;
    if (seenCursors.has(parsed.nextCursor)) throw new Error("MCP skills/list returned a duplicate cursor");
    seenCursors.add(parsed.nextCursor);
    cursor = parsed.nextCursor;
  }
  throw new Error(`MCP skills/list exceeded ${MAX_LIST_PAGES} pages`);
}

export async function getSkill(client: McpClient, uri: string, options: McpRequestOptions = {}): Promise<McpSkill> {
  const result = await client.request<unknown>("skills/get", { uri }, options);
  if (!record(result) || !record(result.skill)) throw new Error("Invalid MCP skills/get result");
  validateSkillsResult(result, client, "skills/get");
  const skill = parseSkill(result.skill);
  if (canonicalUri(skill.uri) !== canonicalUri(uri)) throw new Error("MCP skills/get returned a different skill URI");
  return skill;
}

function parseListResult(value: unknown, requireModernFields: boolean): { skills: McpSkill[]; nextCursor?: string } {
  if (!record(value) || !Array.isArray(value.skills)) throw new Error("Invalid MCP skills/list result");
  validateCacheableResult(value, requireModernFields, "skills/list");
  if (value.nextCursor !== undefined && typeof value.nextCursor !== "string") {
    throw new Error("Invalid MCP skills/list cursor");
  }
  return {
    skills: value.skills.map(parseSkill),
    ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
  };
}

export function validateSkillsResult(value: unknown, client: McpClient, method: string): void {
  if (!record(value)) throw new Error(`Invalid MCP ${method} result`);
  validateCacheableResult(value, modern(client), method);
}

function validateCacheableResult(value: Record<string, unknown>, required: boolean, method: string): void {
  if (value.resultType !== undefined && value.resultType !== "complete") {
    throw new Error(`Unsupported MCP ${method} result type`);
  }
  if (!required) return;
  if (value.resultType !== "complete" || !Number.isSafeInteger(value.ttlMs) || (value.ttlMs as number) < 0 ||
      (value.cacheScope !== "public" && value.cacheScope !== "private")) {
    throw new Error(`Invalid MCP ${method} cache fields`);
  }
}

export function parseSkill(value: unknown): McpSkill {
  if (!record(value) || typeof value.uri !== "string" || !record(value.frontmatter)) {
    throw new Error("Invalid MCP skill entry");
  }
  const frontmatter = parseFrontmatter(value.frontmatter);
  validateSkillUri(value.uri, frontmatter.name);
  let resources: SkillResource[] | "dynamic";
  if (value.resources === "dynamic") {
    resources = "dynamic";
  } else if (Array.isArray(value.resources)) {
    resources = parseResources(value.uri, value.resources);
  } else {
    throw new Error("Invalid MCP skill resources manifest");
  }
  if (value._meta !== undefined && !jsonObject(value._meta)) throw new Error("Invalid MCP skill metadata");
  return {
    uri: value.uri,
    frontmatter,
    resources,
    ...(value._meta === undefined ? {} : { _meta: value._meta }),
  };
}

function parseFrontmatter(value: Record<string, unknown>): SkillFrontmatter {
  const { name, description, compatibility, metadata, license, "allowed-tools": allowedTools } = value;
  if (typeof name !== "string" || name.length < 1 || name.length > 64 || !NAME.test(name)) {
    throw new Error("Invalid MCP skill name");
  }
  if (typeof description !== "string" || description.length < 1 || description.length > 1024) {
    throw new Error("Invalid MCP skill description");
  }
  if (compatibility !== undefined && (typeof compatibility !== "string" || compatibility.length < 1 || compatibility.length > 500)) {
    throw new Error("Invalid MCP skill compatibility");
  }
  if (license !== undefined && typeof license !== "string") throw new Error("Invalid MCP skill license");
  if (allowedTools !== undefined && typeof allowedTools !== "string") throw new Error("Invalid MCP skill allowed-tools");
  if (metadata !== undefined && (!record(metadata) || Object.values(metadata).some(item => typeof item !== "string"))) {
    throw new Error("Invalid MCP skill metadata frontmatter");
  }
  if (!jsonObject(value)) throw new Error("MCP skill frontmatter is not JSON data");
  return value as SkillFrontmatter;
}

function parseResources(skillUri: string, values: unknown[]): SkillResource[] {
  if (values.length === 0 || values.length > SKILL_LIMITS.files) throw new Error("MCP skill exceeds the supported file limit");
  const root = skillRoot(skillUri);
  const skill = canonicalUri(skillUri);
  const seen = new Set<string>();
  let total = 0;
  let includesSkill = false;
  const resources = values.map(value => {
    if (!record(value) || typeof value.uri !== "string" || typeof value.digest !== "string" ||
        !DIGEST.test(value.digest) || !Number.isSafeInteger(value.size) || (value.size as number) < 0) {
      throw new Error("Invalid MCP skill resource entry");
    }
    const uri = canonicalUri(value.uri);
    if (!withinRoot(uri, root)) throw new Error("MCP skill manifest contains a resource outside the skill");
    if (seen.has(uri)) throw new Error("MCP skill manifest contains a duplicate resource");
    seen.add(uri);
    includesSkill ||= uri === skill;
    total += value.size as number;
    if (total > SKILL_LIMITS.bytes) throw new Error("MCP skill exceeds the supported size limit");
    return { uri: value.uri, digest: value.digest, size: value.size as number };
  });
  if (!includesSkill) throw new Error("MCP skill manifest does not include SKILL.md");
  return resources;
}

function validateSkillUri(uri: string, name: string): void {
  const parsed = parseUri(uri);
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.at(-1) !== "SKILL.md") throw new Error("MCP skill URI does not name SKILL.md");
  const encodedParent = parts.at(-2) ?? parsed.hostname;
  let parent: string;
  try { parent = decodeURIComponent(encodedParent); }
  catch { throw new Error("MCP skill URI has invalid encoding"); }
  if (parent !== name) throw new Error("MCP skill URI does not match its name");
}

export function skillRoot(uri: string): URL {
  const parsed = parseUri(uri);
  parsed.pathname = parsed.pathname.slice(0, -"SKILL.md".length);
  parsed.search = "";
  parsed.hash = "";
  return parsed;
}

export function resolveSkillPath(skillUri: string, path: string): string {
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some(part => part === ".." || part === ".")) {
    throw new Error("Skill paths must be relative paths within the skill");
  }
  const resolved = new URL(path, skillRoot(skillUri)).href;
  relativeSkillPath(skillUri, resolved);
  return resolved;
}

export function relativeSkillPath(skillUri: string, resourceUri: string): string {
  const root = skillRoot(skillUri);
  const resource = parseUri(resourceUri);
  if (!withinRoot(resource.href, root)) throw new Error("Resource is outside the skill");
  return decodeURIComponent(resource.pathname.slice(root.pathname.length));
}

function withinRoot(uri: string, root: URL): boolean {
  const parsed = parseUri(uri);
  return parsed.protocol === root.protocol && parsed.username === root.username && parsed.password === root.password &&
    parsed.host === root.host && parsed.pathname.startsWith(root.pathname) && parsed.pathname.length > root.pathname.length;
}

function parseUri(uri: string): URL {
  try {
    const value = new URL(uri);
    if (!value.protocol || value.username || value.password) throw new Error();
    for (const segment of value.pathname.split("/")) {
      const decoded = decodeURIComponent(segment);
      if (decoded.includes("/") || decoded.includes("\\")) throw new Error();
    }
    return value;
  } catch {
    throw new Error("Invalid MCP skill resource URI");
  }
}

export function canonicalUri(uri: string): string {
  return parseUri(uri).href;
}

function modern(client: McpClient): boolean {
  return typeof client.protocolVersion === "string" && client.protocolVersion >= "2026-07-28";
}

function jsonObject(value: unknown): value is Record<string, unknown> {
  if (!record(value)) return false;
  return Object.values(value).every(jsonValue);
}

function jsonValue(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every(jsonValue)) || jsonObject(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
