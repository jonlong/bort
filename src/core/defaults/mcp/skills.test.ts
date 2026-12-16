import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi, Tx } from "@earendil-works/pi-durable";
import { McpClient, McpError, McpTimeoutError, STATELESS_PROTOCOL_VERSION, type JsonRpcMessage, type JsonRpcRequest, type McpClient as McpClientType } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair, type InMemoryTransport } from "@earendil-works/pi-mcp/testing";
import { createMcp } from "./index.js";
import { readVerifiedSkillResource } from "./skills-content.js";
import {
  listSkills, parseSkill, skillsCapability, type McpSkill, type SkillResource,
} from "./skills-protocol.js";
import {
  createMcpSkillsExtension, formatAvailableSkills, type LoadedSkills,
} from "./skills.js";

type Handler = (request: JsonRpcRequest) => unknown | Promise<unknown>;
type FakeServer = {
  transport: InMemoryTransport;
  messages: JsonRpcMessage[];
  set(method: string, handler: Handler): void;
};

async function connect(capabilities: Record<string, unknown>, protocol: "modern" | "legacy" = "modern"): Promise<{ client: McpClient; server: FakeServer }> {
  const pair = createInMemoryTransportPair();
  const handlers = new Map<string, Handler>();
  const messages: JsonRpcMessage[] = [];
  pair.server.onMessage(message => {
    messages.push(message);
    if (!("id" in message) || !("method" in message)) return;
    const request = message as JsonRpcRequest;
    void Promise.resolve().then(async () => {
      try {
        const handler = handlers.get(request.method);
        if (!handler) throw new McpError(-32601, "Method not found");
        await pair.server.send({ jsonrpc: "2.0", id: request.id, result: await handler(request) });
      } catch (error) {
        const failure = error instanceof McpError ? error : new McpError(-32603, "Internal error");
        await pair.server.send({ jsonrpc: "2.0", id: request.id, error: { code: failure.code, message: failure.message } });
      }
    });
  });
  await pair.server.start();
  const server: FakeServer = { transport: pair.server, messages, set: (method, handler) => handlers.set(method, handler) };
  if (protocol === "modern") {
    server.set("server/discover", () => ({
      resultType: "complete",
      supportedVersions: [STATELESS_PROTOCOL_VERSION],
      capabilities,
      ttlMs: 0,
      cacheScope: "private",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "fake", version: "1" } },
    }));
  } else {
    server.set("initialize", () => ({ protocolVersion: "2025-11-25", capabilities, serverInfo: { name: "fake", version: "1" } }));
  }
  const client = new McpClient({ name: "bort-test", version: "1", protocol: protocol === "modern" ? STATELESS_PROTOCOL_VERSION : "auto" });
  await client.connect(pair.client);
  return { client, server };
}

function digest(text: string): string {
  return `sha256:${createHash("sha256").update(Buffer.from(text)).digest("hex")}`;
}

function staticSkill(name: string, description = `${name} description`, files: Record<string, string> = {}): { skill: McpSkill; contents: Record<string, string> } {
  const markdown = `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
  const contents = { "SKILL.md": markdown, ...files };
  const skill: McpSkill = {
    uri: `skill://${name}/SKILL.md`,
    frontmatter: { name, description },
    resources: Object.entries(contents).map(([path, text]) => ({
      uri: `skill://${name}/${path}`,
      digest: digest(text),
      size: Buffer.byteLength(text),
    })),
  };
  return { skill, contents };
}

test("creates plug-and-play skills from an mcp.json skills-only server", async () => {
  const skill = staticSkill("plug-in").skill;
  const methods: string[] = [];
  const http = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      const message = JSON.parse(body) as JsonRpcRequest;
      methods.push(message.method);
      const result = message.method === "server/discover" ? {
        resultType: "complete",
        supportedVersions: [STATELESS_PROTOCOL_VERSION],
        capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } },
        ttlMs: 0,
        cacheScope: "private",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "fake-http", version: "1" } },
      } : message.method === "skills/list" ? {
        resultType: "complete", skills: [skill], ttlMs: 0, cacheScope: "private",
      } : undefined;
      response.writeHead(result === undefined ? 404 : 200, { "content-type": "application/json" });
      response.end(result === undefined
        ? JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })
        : JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve, reject) => http.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = http.address();
  assert(address && typeof address === "object");
  const directory = await mkdtemp(join(tmpdir(), "bort-mcp-skills-"));
  try {
    await writeFile(join(directory, "mcp.json"), JSON.stringify({
      mcpServers: { provider: { url: `http://127.0.0.1:${address.port}/mcp`, protocol: STATELESS_PROTOCOL_VERSION } },
    }));
    const mcp = await createMcp(join(directory, "mcp.json"));
    try {
      assert.deepEqual(mcp.extensions.map(extension => extension.name), ["mcp:skills", "mcp:provider"]);
      assert.equal(mcp.extensions[0]!.namespace?.name, "skills");
      assert.deepEqual(mcp.extensions[0]!.tools?.map(tool => tool.name), ["read_skill"]);
      assert.deepEqual(methods, ["server/discover", "skills/list"]);
    } finally {
      await mcp.close();
    }
  } finally {
    await new Promise<void>(resolve => http.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("negotiates Skills and discovers paginated entries without reading content", async () => {
  const { client, server } = await connect({ resources: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } } });
  const alpha = staticSkill("alpha").skill;
  const beta = staticSkill("beta").skill;
  let reads = 0;
  server.set("skills/list", request => (request.params as { cursor?: string }).cursor === undefined
    ? { resultType: "complete", skills: [alpha], nextCursor: "two", ttlMs: 100, cacheScope: "private" }
    : { resultType: "complete", skills: [beta], ttlMs: 100, cacheScope: "private" });
  server.set("resources/read", () => { reads++; return { resultType: "complete", contents: [], ttlMs: 0, cacheScope: "private" }; });

  assert.deepEqual(skillsCapability(client), { directoryRead: true });
  assert.deepEqual((await listSkills(client)).map(skill => skill.frontmatter.name), ["alpha", "beta"]);
  assert.equal(reads, 0);
  await client.close();
});

test("accepts the official SDK's legacy initialization compatibility path", async () => {
  const { client, server } = await connect({ resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } }, "legacy");
  server.set("skills/list", () => ({ skills: [staticSkill("legacy").skill] }));
  assert.equal((await listSkills(client))[0]!.frontmatter.name, "legacy");
  await client.close();
});

test("does not probe a server that lacks the Skills capability", async () => {
  const { client, server } = await connect({ resources: {} });
  assert.equal(skillsCapability(client), undefined);
  assert.equal(server.messages.some(message => "method" in message && message.method === "skills/list"), false);
  await client.close();
});

test("rejects a Skills capability without resources", async () => {
  const { client } = await connect({ extensions: { "io.modelcontextprotocol/skills": {} } });
  assert.throws(() => skillsCapability(client), /required resources capability/);
  await client.close();
});

test("rejects malformed manifests, traversal, collisions, and oversize skills", () => {
  const valid = staticSkill("alpha").skill;
  assert.equal(parseSkill(valid).frontmatter.name, "alpha");
  assert.equal(parseSkill({
    ...valid,
    uri: "file:///catalog/alpha/SKILL.md",
    resources: [{ ...(valid.resources as SkillResource[])[0]!, uri: "file:///catalog/alpha/SKILL.md" }],
  }).frontmatter.name, "alpha");
  assert.throws(() => parseSkill({ ...valid, resources: [] }), /file limit/);
  assert.throws(() => parseSkill({ ...valid, resources: [
    { uri: valid.uri, digest: digest("x"), size: 1 },
    { uri: valid.uri, digest: digest("x"), size: 1 },
  ] }), /duplicate resource/);
  assert.throws(() => parseSkill({ ...valid, resources: [
    { uri: "skill://other/file.md", digest: digest("x"), size: 1 },
    { uri: valid.uri, digest: digest("x"), size: 1 },
  ] }), /outside the skill/);
  assert.throws(() => parseSkill({ ...valid, resources: [
    { uri: valid.uri, digest: digest("x"), size: 16 * 1024 * 1024 + 1 },
  ] }), /size limit/);
  assert.throws(() => parseSkill({ ...valid, frontmatter: { name: "other", description: "wrong" } }), /does not match/);
});

test("verifies bytes, digest, size, and verbatim frontmatter", async () => {
  const { client, server } = await connect({ resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } });
  const { skill, contents } = staticSkill("alpha");
  const resource = (skill.resources as Exclude<McpSkill["resources"], "dynamic">)[0]!;
  server.set("resources/read", () => ({
    resultType: "complete", contents: [{ uri: resource.uri, mimeType: "text/markdown", text: contents["SKILL.md"] }], ttlMs: 0, cacheScope: "private",
  }));
  assert.equal((await readVerifiedSkillResource(client, skill, resource)).text, contents["SKILL.md"]);

  server.set("resources/read", () => ({
    resultType: "complete", contents: [{ uri: resource.uri, text: `${contents["SKILL.md"]}changed` }], ttlMs: 0, cacheScope: "private",
  }));
  await assert.rejects(readVerifiedSkillResource(client, skill, resource), /size does not match/);

  const sameSizeWrongFrontmatter = contents["SKILL.md"]!.replace("description", "descriptioN");
  const changed = { ...skill, resources: [{ ...resource, digest: digest(sameSizeWrongFrontmatter) }] };
  server.set("resources/read", () => ({
    resultType: "complete", contents: [{ uri: resource.uri, text: sameSizeWrongFrontmatter }], ttlMs: 0, cacheScope: "private",
  }));
  await assert.rejects(readVerifiedSkillResource(client, changed, changed.resources[0]!), /frontmatter does not match/);

  server.set("resources/read", () => ({ contents: [{ uri: resource.uri, text: contents["SKILL.md"] }] }));
  await assert.rejects(readVerifiedSkillResource(client, skill, resource), /cache fields/);
  await client.close();
});

test("namespaces collisions in the normal available-skills catalog", () => {
  const one = staticSkill("review", "first").skill;
  const two = { ...staticSkill("review", "second").skill, uri: "skill://team/review/SKILL.md" };
  const prompt = formatAvailableSkills([
    { name: "one", client: null as unknown as McpClientType, skills: [one] },
    { name: "two", client: null as unknown as McpClientType, skills: [two] },
  ], undefined)!;
  assert.match(prompt, /<name>one\/review<\/name>/);
  assert.match(prompt, /<name>two\/review<\/name>/);
  assert.match(prompt, /<server>one<\/server>/);
  assert.match(prompt, /<server>two<\/server>/);

  const sameServer = formatAvailableSkills([
    { name: "one", client: null as unknown as McpClientType, skills: [
      { ...one, uri: "skill://team-a/review/SKILL.md" },
      { ...two, uri: "skill://team-b/review/SKILL.md" },
    ] },
  ], undefined)!;
  assert.match(sameServer, /<name>one\/team-a\/review<\/name>/);
  assert.match(sameServer, /<name>one\/team-b\/review<\/name>/);
});

test("loading records an immutable conversation snapshot and lazily caches supporting files", async () => {
  const { client, server } = await connect({ resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } });
  const description = "Build consistently";
  const markdown = `---\nname: build\ndescription: ${description}\nallowed-tools: Bash\n---\n\n# Original instructions\n`;
  const guide = "# Guide\nOriginal guide\n";
  const unused = "Not loaded before disconnect\n";
  const skill: McpSkill = {
    uri: "skill://build/SKILL.md",
    frontmatter: { name: "build", description, "allowed-tools": "Bash" },
    resources: [
      { uri: "skill://build/SKILL.md", digest: digest(markdown), size: Buffer.byteLength(markdown) },
      { uri: "skill://build/references/guide.md", digest: digest(guide), size: Buffer.byteLength(guide) },
      { uri: "skill://build/references/unused.md", digest: digest(unused), size: Buffer.byteLength(unused) },
    ],
  };
  let skillReads = 0;
  let guideReads = 0;
  server.set("resources/read", request => {
    const uri = (request.params as { uri: string }).uri;
    if (uri.endsWith("SKILL.md")) skillReads++;
    else guideReads++;
    return { resultType: "complete", contents: [{ uri, text: uri.endsWith("SKILL.md") ? markdown : uri.endsWith("guide.md") ? guide : unused }], ttlMs: 0, cacheScope: "private" };
  });

  const extension = createMcpSkillsExtension([{ name: "provider", client, skills: [skill] }]);
  assert.deepEqual(extension.tools?.map(tool => tool.name), ["read_skill"]);
  const tool = extension.tools![0]!;
  let state: LoadedSkills | undefined;
  const api = {
    conversationId: "conversation" as never,
    now: () => 123,
    snapshot: async () => state,
    commit: async (change: (tx: Pick<Tx, "doc">) => unknown) => change({
      doc: async () => (state ??= { skills: {} }),
    } as Pick<Tx, "doc">),
  } as unknown as ToolExecutionApi;

  const first = await tool.execute({ server: "provider", uri: skill.uri }, api, BACKGROUND_CONTEXT);
  assert.equal("kind" in first && first.kind !== undefined, false);
  assert.match((first as { output: { type: "text"; text: string }[] }).output[0]!.text, /Original instructions/);
  assert.equal(skillReads, 1);
  assert.equal(Object.keys(state!.skills).length, 1);

  const repeated = await tool.execute({ server: "provider", uri: skill.uri }, api, BACKGROUND_CONTEXT);
  assert.match((repeated as { output: { type: "text"; text: string }[] }).output[0]!.text, /Original instructions/);
  assert.equal(skillReads, 1, "a loaded skill is replayed from its durable snapshot");
  const changedCatalog = formatAvailableSkills([{ name: "provider", client, skills: [{
    ...skill,
    frontmatter: { name: "build", description: "Newer remote description" },
  }] }], state)!;
  assert.match(changedCatalog, /Build consistently/);
  assert.doesNotMatch(changedCatalog, /Newer remote description/);
  assert.match(changedCatalog, /<retained_snapshot>true<\/retained_snapshot>/);

  const directory = await tool.execute({ server: "provider", uri: skill.uri, path: "references" }, api, BACKGROUND_CONTEXT);
  assert.match((directory as { output: { type: "text"; text: string }[] }).output[0]!.text, /guide\.md/);
  assert.equal(guideReads, 0, "directory discovery comes from the retained manifest");

  const support = await tool.execute({ server: "provider", uri: skill.uri, path: "references/guide.md" }, api, BACKGROUND_CONTEXT);
  assert.match((support as { output: { type: "text"; text: string }[] }).output[0]!.text, /Original guide/);
  assert.equal(guideReads, 1);
  await tool.execute({ server: "provider", uri: skill.uri, path: "references/guide.md" }, api, BACKGROUND_CONTEXT);
  assert.equal(guideReads, 1, "supporting content is cached only after it is requested");

  const disconnected = createMcpSkillsExtension([]).tools![0]!;
  const afterRemoval = await disconnected.execute({ server: "provider", uri: skill.uri }, api, BACKGROUND_CONTEXT);
  assert.match((afterRemoval as { output: { type: "text"; text: string }[] }).output[0]!.text, /Original instructions/);
  const uncachedAfterRemoval = await disconnected.execute({ server: "provider", uri: skill.uri, path: "references/unused.md" }, api, BACKGROUND_CONTEXT);
  assert.equal((uncachedAfterRemoval as { isError?: boolean }).isError, true);
  await client.close();
});

test("surfaces request timeouts without substituting content", async () => {
  const { client, server } = await connect({ resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } });
  server.set("skills/list", () => new Promise(() => {}));
  await assert.rejects(listSkills(client, { timeoutMs: 5 }), McpTimeoutError);
  await client.close();
});
