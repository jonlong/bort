// Owner-supplied remote MCP servers. Never reads project configuration or executes commands.
import { readFile } from "node:fs/promises";
import { mcpNamespace, validateMcpServerConfig, type McpHttpServerConfig } from "@earendil-works/pi-mcp";

export type McpServer = { name: string; config: McpHttpServerConfig };

/** Missing configuration disables MCP; malformed or unsupported configuration fails startup. */
export async function loadMcpConfig(path: string): Promise<McpServer[]> {
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error(`Invalid JSON in MCP configuration: ${path}`); }
  return parseMcpConfig(value);
}

/** Validate the supported subset of Pi's mcpServers format without silently ignoring options. */
export function parseMcpConfig(value: unknown): McpServer[] {
  if (!record(value) || Object.keys(value).some(key => key !== "mcpServers") || !record(value.mcpServers)) {
    throw new Error('MCP configuration must be an object containing only "mcpServers"');
  }
  const servers: McpServer[] = [];
  const namespaces = new Set<string>();
  for (const [name, raw] of Object.entries(value.mcpServers)) {
    const result = validateMcpServerConfig(name, raw);
    if (result.kind === "invalid") throw new Error(result.error);
    if (result.kind !== "http") throw new Error(`MCP server "${name}": only Streamable HTTP is supported`);
    const allowed = new Set(["url", "type", "headers", "timeout", "protocol", "enabled", "description"]);
    for (const key of Object.keys(result.config)) {
      if (!allowed.has(key)) throw new Error(`MCP server "${name}": unsupported option "${key}"`);
    }
    const url = new URL(result.config.url);
    if (url.username || url.password || url.hash) throw new Error(`MCP server "${name}": URL credentials and fragments are not supported`);
    const seconds = result.config.timeout ?? 60;
    if (!Number.isFinite(seconds) || seconds * 1000 > 2_147_483_647) throw new Error(`MCP server "${name}": timeout is too large`);
    for (const header of Object.values(result.config.headers ?? {})) {
      if (header.startsWith("!") || header.includes("${")) throw new Error(`MCP server "${name}": headers must be literal values, not commands or variable references`);
    }
    const namespace = mcpNamespace(name);
    if (namespaces.has(namespace)) throw new Error(`MCP server "${name}": duplicate normalized namespace`);
    namespaces.add(namespace);
    if (result.config.enabled !== false) servers.push({ name, config: result.config });
  }
  return servers;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
