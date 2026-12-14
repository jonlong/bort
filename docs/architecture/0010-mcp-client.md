# 0010: Remote MCP tools — first slice

## Decision

Use `@earendil-works/pi-mcp` **1.8.0**, matching bort's pinned Pi packages, to
connect remote tool servers to Durable. Do not write an MCP protocol client or
import Pi coding-agent's application-specific extension. Pi's p2 application
already adapts this client to Durable at the same version; its
`apps/p2/plugins/mcp/tools.ts` is the reference for mapping results and schemas.

This takes up the remote-tools part of 0004's deferred MCP question. It does not
replace the native task/execution/Rex bundle from 0006, move its durable state
out of bort, or introduce a plugin loader. Domain implementation can live in an
independent MCP server/repo/VM (such as the proposed bort-mcp). This change does
not implement or provision that server, access UniFi, or change tailnet policy.

## Boundary

`src/core/defaults/mcp/` owns owner configuration, connections, discovery, and
conversion into native Durable extensions. Like coding tools and codemode, it
is equipment supplied by `createDefaults`, not hardcoded into `runServe`.
The generic runtime and clients know nothing about MCP. Each configured server
contributes an extension and a codemode namespace. MCP requests run on the
coordinator, not through the conversation's coding execution environment.

Pi's client owns initialization/discovery, protocol negotiation, pagination,
timeouts, cancellation, and transport shutdown. The adapter supplies the tool's
normalized input schema, the whole MCP result schema, and an execute callback.
Durable handles validation, transcript persistence, hooks, and nested codemode
calls. The adapter drops top-level `_meta`, preserves `isError` and structured
content, and uses Pi's content converter for model-facing output. Audio/binary
blocks are placeholders in model-facing output; scripts retain the MCP blocks.
A declared output schema is validated by Durable. No tool is marked replay-safe
based on a server hint: interrupted calls have the usual unsafe-tool outcome,
not an automatic retry that might repeat an external action.

## Configuration and lifetime

Only `$BORT_STATE_DIR/mcp.json` is read. It uses `mcpServers` entries with `url`,
optional `type` (`http` or `streamable-http`), `headers` (literal strings),
`timeout` (seconds), `description`, `enabled`, and `protocol`. Pi validates the
common fields; bort rejects unsupported fields and normalized namespace
collisions rather than silently ignoring them. Tool-name collisions, including
those across server prefixes, get Pi's hash suffix. Unresolvable duplicates
are rejected. There is no project configuration and no shell execution.

A missing file means no MCP. Enabled servers connect and list tools before the
Harness opens or resumes work. A configuration or discovery failure fails
startup explicitly; partially opened connections are closed. Remote discovery
error bodies/URLs are not copied into startup logs. Configure a disabled entry
to start without an unavailable server. Discovery is a snapshot for that daemon
lifetime: restart for configuration/tool changes, an expired session, or a lost
connection. Pi handles transient GET-stream reconnection internally, but bort
adds no tool-call retry. Request cancellation uses the Durable invocation's
abort signal. Normal daemon shutdown awaits connection and sandbox cleanup.

This intentionally chooses a small explicit-startup integration over a
background connection manager. It means an unavailable configured server can
block coordinator startup. Independent server recovery and dynamic registration
can be a follow-up if needed, rather than a new state machine in this slice.

## Trust

The owner chooses trusted servers. Server instructions, schemas, and results
are untrusted relative to security policy but do enter model context. All
advertised tools are callable through codemode; neither tool exposure nor
`readOnlyHint` is access control. Enforcement and redaction must live on the
MCP server. A generic MCP client does not guarantee read-only UniFi access.

This client adds no UniFi credentials or direct LAN route. Optional MCP header
credentials live in the coordinator-readable config file, not in model tool
arguments. Existing `bort backup` only includes the database and model auth;
MCP configuration must be provisioned separately after restore.

## Verification and deferred work

`npm run test:mcp` builds and runs Node tests using loopback HTTP fixtures and
the actual Durable harness/codemode sandbox with a scripted Pi model. It covers
legacy and stateless protocols (including automatic negotiation), paginated
discovery, config validation, disabled/missing config, naming collisions,
structured/error results, cancellation, timeout, non-retry, session cleanup,
and argument rejection through Durable before a request reaches the server.
It requires no real model or service credentials. These are client integration
tests, not full MCP conformance tests or acceptance against bort-mcp.

Deferred: stdio servers, OAuth/sign-in UI, project config, MCP resources and
prompts, alternate exposure modes/tool filters, live tool-list changes,
reconnection/session recovery, and a real tailnet-server acceptance test.
No Pi upgrade or production restart is part of this PR.
