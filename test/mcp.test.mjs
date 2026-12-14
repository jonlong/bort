import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage, ToolResultEntry } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createMcp } from "../dist/core/defaults/mcp/index.js";
import { createDefaults } from "../dist/core/defaults/index.js";
import { loadConfig } from "../dist/core/config.js";
import { loadMcpConfig, parseMcpConfig } from "../dist/core/defaults/mcp/config.js";
import { echoTool, fixture } from "./mcp-fixture.mjs";

async function configFile(t, mcpServers) {
  const dir = await mkdtemp(join(tmpdir(), "bort-mcp-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "mcp.json");
  if (mcpServers !== undefined) await writeFile(path, JSON.stringify({ mcpServers }));
  return path;
}

async function connect(t, servers) {
  const mcp = await createMcp(await configFile(t, servers));
  t.after(() => mcp.close());
  return mcp;
}

const context = BACKGROUND_CONTEXT;

test("missing/empty configuration leaves MCP disabled; malformed files fail clearly", async t => {
  const path = await configFile(t);
  assert.deepEqual(await loadMcpConfig(path), []);
  assert.deepEqual((await createMcp(path)).extensions, []);
  assert.deepEqual(parseMcpConfig({ mcpServers: {} }), []);
  await writeFile(path, "not-json-secret");
  await assert.rejects(loadMcpConfig(path), /Invalid JSON/);
});

test("agent defaults install MCP extensions and close their connections", async t => {
  const f = await fixture(t);
  const path = await configFile(t, { home: { url: f.url } });
  const runtime = await createDefaults(loadConfig({ BORT_STATE_DIR: dirname(path), BORT_WORK_DIR: tmpdir() }));
  t.after(() => runtime.close());
  assert.ok(runtime.extensions.some(e => e.name === "mcp:home"));
  assert.ok(runtime.extensions.some(e => e.tools?.some(tool => tool.name === "codemode")));
  await runtime.close();
  assert.equal(f.requests.filter(r => r.method === "DELETE").length, 1);
});

test("configuration validates at the owner-file boundary and rejects unsupported settings", () => {
  for (const value of [null, [], {}, { mcpServers: [] }, { mcpServers: {}, typo: true }]) assert.throws(() => parseMcpConfig(value));
  const invalid = [
    { url: "ftp://example.com" }, { url: "http://u:p@example.com" },
    { url: "http://example.com", type: "sse" }, { command: "sh" },
    { url: "https://example.com", oauth: {} }, { url: "https://example.com", exposure: "direct" },
    { url: "https://example.com", headers: { Authorization: "${TOKEN}" } },
    { url: "https://example.com", headers: { Authorization: "!echo secret" } },
    { url: "https://example.com", timeout: Infinity },
    { url: "https://example.com", timeout: 0 },
  ];
  for (const entry of invalid) assert.throws(() => parseMcpConfig({ mcpServers: { server: entry } }));
  assert.throws(() => parseMcpConfig({ mcpServers: { "bad name": { url: "https://example.com" } } }));
  assert.throws(() => parseMcpConfig({ mcpServers: { "a-b": { url: "https://example.com" }, a_b: { url: "https://example.com" } } }), /namespace/);
});

test("disabled servers never connect", async t => {
  const f = await fixture(t);
  const mcp = await connect(t, { off: { url: f.url, enabled: false } });
  assert.deepEqual(mcp.extensions, []);
  assert.equal(f.requests.length, 0);
});

for (const stateless of [false, true]) {
  test(`HTTP discovery and structured calls (${stateless ? "2026-07-28" : "2025-11-25"})`, async t => {
    const f = await fixture(t, { stateless, paginated: true });
    const mcp = await connect(t, { home: { url: f.url, ...(stateless ? { protocol: "2026-07-28" } : {}) } });
    const extension = mcp.extensions[0];
    assert.equal(extension.namespace.name, "mcp__home");
    assert.equal(extension.namespace.description, "Fixture tools");
    const tool = extension.tools[0];
    assert.equal(tool.name, "mcp__home__echo");
    assert.deepEqual(tool.callers, ["tools"]);
    assert.equal(tool.replay, "unsafe");
    assert.equal(f.requests.filter(r => r.method === "tools/list").length, 2);
    const result = await tool.execute({ message: "hello" }, undefined, context);
    assert.deepEqual(result.structuredOutput, { content: [{ type: "text", text: "echoed" }], structuredContent: { echoed: "hello" } });
    assert.equal(result.isError, false);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].name, "echo");
    assert.deepEqual(f.calls[0].arguments, { message: "hello" });
    if (stateless) assert.equal(f.calls[0]._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    await mcp.close();
    await mcp.close();
    if (!stateless) assert.equal(f.requests.filter(r => r.method === "DELETE").length, 1);
    await assert.rejects(tool.execute({ message: "after-close" }, undefined, context));
    assert.equal(f.calls.length, 1);
  });
}

test("auto protocol negotiates a stateless-only server", async t => {
  const f = await fixture(t, { stateless: true });
  const mcp = await connect(t, { home: { url: f.url } });
  await mcp.extensions[0].tools[0].execute({ message: "modern" }, undefined, context);
  assert.ok(f.requests.some(r => r.method === "server/discover"));
});

test("tool naming resolves collisions within and across server prefixes", async t => {
  const f = await fixture(t, { tools: ["b__c", "a-b", "a_b", "z".repeat(100)].map(name => ({ ...echoTool, name })) });
  const g = await fixture(t, { tools: [{ ...echoTool, name: "c" }] });
  const mcp = await connect(t, { a: { url: f.url }, a__b: { url: g.url } });
  const names = mcp.extensions.flatMap(e => e.tools.map(tool => tool.name));
  assert.equal(new Set(names).size, 5);
  for (const name of names) { assert.ok(name.length <= 64); assert.match(name, /^[A-Za-z0-9_]+$/); }
});

test("tool errors remain structured results, with useful text even when content is empty", async t => {
  const f = await fixture(t, { tools: [{ ...echoTool, name: "fail", outputSchema: undefined }] });
  const mcp = await connect(t, { home: { url: f.url } });
  const result = await mcp.extensions[0].tools[0].execute({ message: "x" }, undefined, context);
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredOutput, { content: [], isError: true });
  assert.match(result.output[0].text, /returned an error/);
});

test("a failed tool call is not automatically repeated", async t => {
  const f = await fixture(t, { httpFailure: true });
  const mcp = await connect(t, { home: { url: f.url } });
  await assert.rejects(mcp.extensions[0].tools[0].execute({ message: "x" }, undefined, context));
  assert.equal(f.calls.length, 1);
});

test("cancellation reaches the MCP request", async t => {
  const f = await fixture(t, { hang: true });
  const mcp = await connect(t, { home: { url: f.url } });
  const abort = new AbortController();
  const promise = mcp.extensions[0].tools[0].execute({ message: "x" }, undefined, withAbortSignal(abort.signal, context));
  await f.called;
  abort.abort();
  await assert.rejects(promise);
  await Promise.race([f.cancelled, new Promise((_, reject) => setTimeout(() => reject(new Error("no cancellation")), 2000).unref())]);
});

test("per-server timeout bounds a hung call", async t => {
  const f = await fixture(t, { hang: true });
  const mcp = await connect(t, { home: { url: f.url, timeout: 0.1 } });
  await assert.rejects(mcp.extensions[0].tools[0].execute({ message: "x" }, undefined, context), /timed out/i);
  assert.equal(f.calls.length, 1);
});

test("discovery failure closes already opened sessions without echoing remote error bodies", async t => {
  const good = await fixture(t);
  const bad = await fixture(t, { discoveryFailure: true });
  await assert.rejects(createMcp(await configFile(t, { good: { url: good.url }, bad: { url: bad.url } })), error => {
    assert.match(error.message, /MCP server "bad"/);
    assert.ok(!error.message.includes("sensitive"));
    return true;
  });
  assert.equal(good.requests.filter(r => r.method === "DELETE").length, 1);
  assert.equal(bad.requests.filter(r => r.method === "DELETE").length, 1);
});

test("real Durable codemode discovers and calls MCP tools; invalid arguments never reach server", { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const mcp = await connect(t, { home: { url: f.url } });
  const sandbox = new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 });
  t.after(() => sandbox.close());
  const registry = createRegistry();
  registry.install(createCodemodeExtension({ sandbox }));
  for (const extension of mcp.extensions) registry.install(extension);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("codemode", { code: 'text(await describeNamespace("mcp__home")); text(await tools.mcp__home__echo({message: "hello"})); try { await tools.mcp__home__echo({}); } catch (e) { text("invalid rejected"); }' })], { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  const reports = [];
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => new NodeExecutionEnv({ cwd: tmpdir() }), onReport: r => reports.push(r) }, context);
  t.after(() => harness.close(context));
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const submission = await root.submit({ type: "input", content: "test tools" }, context);
  const settled = await submission.wait(context);
  assert.equal(settled.status, "done");
  const entries = (await root.entries({}, 100, undefined, context)).items;
  const results = entries.filter(entry => ToolResultEntry.is(entry));
  const text = JSON.stringify(results);
  assert.match(text, /hello/);
  assert.match(text, /invalid rejected/);
  assert.match(text, /Fixture tools/);
  assert.ok(!text.includes("not-for-the-model"));
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].arguments, { message: "hello" });
  assert.deepEqual(reports, []);
});
