// Loopback-only MCP fixture: real JSON-RPC over HTTP, no UniFi or model credentials.
import { createServer } from "node:http";
import { once } from "node:events";

export const echoTool = {
  name: "echo", description: "Echo a message",
  inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
  outputSchema: { type: "object", properties: { echoed: { type: "string" } }, required: ["echoed"] },
};

export async function fixture(t, options = {}) {
  const requests = [];
  const calls = [];
  const called = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    res.on("error", () => {});
    if (req.method === "DELETE") {
      requests.push({ method: "DELETE" });
      res.writeHead(200).end();
      return;
    }
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    if (request.method === "notifications/cancelled") cancelled.resolve();
    const reply = result => {
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "fixture-session" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
    };
    const error = (code, message) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code, message } }));
    };
    if (request.id === undefined) { res.writeHead(202).end(); return; }
    if (request.method === "initialize") {
      if (options.stateless) return error(-32601, "Use server/discover");
      return reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" }, instructions: "Fixture tools" });
    }
    if (request.method === "server/discover") {
      return reply({ serverInfo: { name: "fixture", version: "1" }, supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, instructions: "Fixture tools" });
    }
    if (request.method === "tools/list") {
      if (options.discoveryFailure) return error(-32603, "sensitive remote error");
      if (options.paginated && !request.params?.cursor) return reply({ tools: [], nextCursor: "page2" });
      return reply({ tools: options.tools ?? [echoTool] });
    }
    if (request.method === "tools/call") {
      calls.push(request.params);
      called.resolve();
      if (options.hang) return;
      if (options.httpFailure) { res.writeHead(503).end(); return; }
      if (request.params.name === "fail") return reply({ content: [], isError: true });
      return reply({ content: [{ type: "text", text: "echoed" }], structuredContent: { echoed: request.params.arguments.message }, _meta: { private: "not-for-the-model" } });
    }
    return error(-32601, "Unknown method");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, requests, calls, called: called.promise, cancelled: cancelled.promise };
}
