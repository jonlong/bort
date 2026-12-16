import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { JsonValue } from "@earendil-works/chord/json";
import type { McpClient, BlobResourceContents, TextResourceContents } from "@earendil-works/pi-mcp";
import { parseDocument } from "yaml";
import {
  canonicalUri, validateSkillsResult, type McpSkill, type SkillFrontmatter, type SkillResource,
} from "./skills-protocol.js";

export type StoredSkillContent = { [key: string]: JsonValue } & {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  _meta?: { [key: string]: JsonValue };
};

export async function readVerifiedSkillResource(
  client: McpClient,
  skill: McpSkill,
  resource: SkillResource,
  signal?: AbortSignal,
): Promise<StoredSkillContent> {
  const result = await client.readResource(resource.uri, signal ? { signal } : {});
  validateSkillsResult(result, client, "resources/read");
  if (result.contents.length !== 1) throw new Error("MCP skill resource returned an unexpected number of contents");
  const content = result.contents[0]!;
  if (("text" in content) === ("blob" in content)) throw new Error("MCP skill resource must contain exactly one content representation");
  if (canonicalUri(content.uri) !== canonicalUri(resource.uri)) {
    throw new Error("MCP skill resource returned content for a different URI");
  }
  const bytes = bytesOf(content);
  if (bytes.byteLength !== resource.size) throw new Error("MCP skill resource size does not match its manifest");
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  if (digest !== resource.digest) throw new Error("MCP skill resource digest does not match its manifest");
  if (canonicalUri(resource.uri) === canonicalUri(skill.uri)) {
    if (!("text" in content)) throw new Error("MCP SKILL.md must be text");
    const frontmatter = parseSkillFrontmatter(content.text);
    if (!isDeepStrictEqual(frontmatter, skill.frontmatter)) {
      throw new Error("MCP SKILL.md frontmatter does not match its advertised metadata");
    }
  }
  return {
    uri: content.uri,
    ...(content.mimeType === undefined ? {} : { mimeType: content.mimeType }),
    ...(contentHasText(content) ? { text: content.text } : { blob: content.blob }),
    ...(content._meta === undefined ? {} : { _meta: content._meta as { [key: string]: JsonValue } }),
  };
}

export function parseSkillFrontmatter(text: string): SkillFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error("MCP SKILL.md has no YAML frontmatter");
  const document = parseDocument(match[1]!, { schema: "core", uniqueKeys: true });
  if (document.errors.length > 0) throw new Error("MCP SKILL.md has invalid YAML frontmatter");
  let value: unknown;
  try { value = document.toJS({ maxAliasCount: 0 }); }
  catch { throw new Error("MCP SKILL.md has invalid YAML frontmatter"); }
  if (!jsonObject(value)) throw new Error("MCP SKILL.md frontmatter is not a JSON object");
  return value as SkillFrontmatter;
}

function bytesOf(content: TextResourceContents | BlobResourceContents): Buffer {
  if (contentHasText(content)) return Buffer.from(content.text, "utf8");
  if (!validBase64(content.blob)) throw new Error("MCP skill resource contains invalid base64 data");
  return Buffer.from(content.blob, "base64");
}

function contentHasText(content: TextResourceContents | BlobResourceContents): content is TextResourceContents {
  return "text" in content;
}

function validBase64(value: string): boolean {
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  return Buffer.from(value, "base64").toString("base64") === value;
}

function jsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every(jsonValue);
}

function jsonValue(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every(jsonValue)) || jsonObject(value);
}
