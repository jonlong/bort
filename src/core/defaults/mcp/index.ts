// Pi MCP connections and their Durable tool adapters; protocol handling stays in pi-mcp.
import type { JsonValue } from "@earendil-works/chord/json";
import { defineExtension, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  McpClient, StreamableHttpTransport, createMcpResultSchema, createMcpToolName,
  mcpNamespace, mcpServerSummary, normalizeMcpInputSchema, toLlmContent, type Tool,
} from "@earendil-works/pi-mcp";
import { loadMcpConfig } from "./config.js";
import { listSkills, skillsCapability, type McpSkill } from "./skills-protocol.js";
import { createMcpSkillsExtension } from "./skills.js";

/** Connect and discover tools before Durable resumes. Owns every opened connection until close(). */
export async function createMcp(path: string): Promise<{ extensions: Extension[]; close(): Promise<void> }> {
  const servers = await loadMcpConfig(path);
  const clients: McpClient[] = [];
  const discovered: { name: string; client: McpClient; tools: Tool[]; skills: McpSkill[]; description?: string }[] = [];
  const close = async () => { await Promise.allSettled(clients.map(client => client.close())); };
  try {
    for (const { name, config } of servers) {
      const client = new McpClient({ name: "bort", version: "1", protocol: config.protocol, requestTimeoutMs: (config.timeout ?? 60) * 1000 });
      clients.push(client);
      let tools: Tool[];
      let skills: McpSkill[];
      try {
        await client.connect(new StreamableHttpTransport({ url: config.url, headers: config.headers }));
        tools = client.serverCapabilities?.tools ? await client.listTools() : [];
        skills = skillsCapability(client) ? await listSkills(client) : [];
      } catch {
        // Transport errors can contain response bodies or credential-bearing URLs. Do not copy them into logs.
        throw new Error(`Cannot connect to or discover MCP server "${name}"; check its availability, authentication, and configuration`);
      }
      discovered.push({ name, client, tools, skills, description: config.description });
    }
    const counts = new Map<string, number>();
    for (const { name, tools } of discovered) {
      for (const tool of tools) {
        const plain = createMcpToolName(name, tool.name);
        counts.set(plain, (counts.get(plain) ?? 0) + 1);
      }
    }
    const names = new Set<string>();
    const extensions = discovered.map(({ name, client, tools, description }) => {
      const registrations = tools.map(tool => {
        const toolName = createMcpToolName(name, tool.name, plain => counts.get(plain)! > 1);
        if (names.has(toolName)) throw new Error(`MCP server "${name}" returned duplicate tool names`);
        names.add(toolName);
        return adaptTool(client, tool, toolName);
      });
      return defineExtension({
        name: `mcp:${name}`,
        namespace: {
          name: mcpNamespace(name),
          description: mcpServerSummary(description, client.instructions) || `Tools from ${name}`,
          instructions: client.instructions,
        },
        tools: registrations,
      });
    });
    return { extensions: [createMcpSkillsExtension(discovered), ...extensions], close };
  } catch (error) {
    await close();
    throw error;
  }
}

function adaptTool(client: McpClient, tool: Tool, name: string): ToolRegistration {
  return {
    name,
    description: tool.description?.trim() || tool.title || tool.name,
    parameters: normalizeMcpInputSchema(tool.inputSchema),
    structuredOutputSchema: createMcpResultSchema(tool.outputSchema),
    callers: ["tools"],
    // Never infer replay safety or permissions from an untrusted server's readOnlyHint.
    replay: "unsafe",
    async execute(args, _api, context) {
      // Durable validated these arguments against the server's normalized object schema.
      const result = await client.callTool(tool.name, args as Record<string, unknown>, { signal: context.abortSignal });
      const { _meta: _dropped, ...whole } = result;
      const output = toLlmContent(result);
      if (result.isError && !output.some(block => block.type === "text" && block.text.trim())) {
        output.push({ type: "text", text: `MCP tool ${name} returned an error` });
      }
      return {
        output,
        isError: result.isError === true,
        // MCP responses are JSON; their interfaces lack JsonValue's index signature.
        structuredOutput: whole as unknown as JsonValue,
      };
    },
  };
}
