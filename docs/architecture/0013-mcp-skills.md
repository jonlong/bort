# 0013: MCP skills as ordinary bort skills

## Decision

Consume the MCP Skills extension (`io.modelcontextprotocol/skills`, SEP-2640)
from every configured server that advertises it. A connected server's static
skills join bort's ordinary available-skill catalog. There is no installation,
filesystem copy, separate remote-skills mode, or server-specific integration.
Source names are normally background metadata and disambiguate collisions.

Keep this inside `src/core/defaults/mcp/`. Use the existing
`@earendil-works/pi-mcp` client and its generic `request` and `readResource`
operations rather than adding a second MCP client or a bort-specific server
contract. Capability discovery is the boundary: bort does not call Skills
methods unless the server advertises the extension and the required resources
capability.

## Progressive disclosure

At daemon startup, list and validate skill metadata and complete manifests only.
The system prompt receives the familiar name/description catalog. `read_skill`
loads `SKILL.md` when a task matches, and reads a relative supporting file only
when requested. Directory views are derived from the retained static manifest,
so they need no extra server request. The model cannot use the tool to fetch an
arbitrary URI.

The extension permits `resources: "dynamic"`, but this slice does not expose
such entries. Dynamic content cannot provide the content-bound, reproducible
snapshot required by bort conversations. Supporting it later requires an
explicit persistence model rather than silently weakening replay.

Discovery remains a daemon-lifetime snapshot, as in 0010. Restart discovers
catalog changes. `skills/get` still permits a server-instruction or user-supplied
known URI to be loaded without having appeared in the startup page.

## Validation and identity

Bort validates the official Skills shapes, pagination, modern cache fields,
frontmatter limits, URI/name relationship, complete manifest, SHA-256 digests,
file count, and total bytes. The interoperability floor is 512 files and 16 MiB
per skill. `SKILL.md` must be text, its parsed YAML frontmatter must exactly
match advertised frontmatter, and every fetched resource must match its
advertised URI, byte size, and digest.

The internal identity is the configured server name plus canonical skill URI.
Names are presentation, not identity. Duplicate names are qualified with their
server in the prompt. This allows independent servers to publish the same skill
name without overwriting one another.

The 2026-07-28 wire form is preferred and its result/cache fields are required
when negotiated. Pi and the official server SDK can also expose the extension
while using the legacy initialization exchange; bort accepts the same skill
payload there without modern envelope fields for that compatibility path.

## Durable conversation snapshots

The first successful load commits the exact advertised frontmatter, manifest,
extension metadata, and verified `SKILL.md` content to the conversation-scoped
`bort.mcp-skills` document. Supporting files are fetched and committed lazily.
Subsequent reads use those retained bytes, never a newer remote version. After
a restart, the catalog also presents retained metadata for an already-loaded
server/URI rather than advertising newer metadata beside older content. A
removed or disconnected server prevents new uncached reads but does not rewrite
already loaded conversation state.

The document is rewindable and inherited by conversation forks as of their fork
point. Independent task conversations do not inherit it. Because it is ordinary
Durable database state, backup and restore retain it without a separate skill
archive or restore-time network request. MCP read calls are replay-unsafe: an
interrupted read is not automatically repeated against mutable remote state.

## Trust and authority

The owner chooses which MCP servers to connect, but skill text remains untrusted
model context. Skills are instructions and assets, not code, credentials,
authorization, tools, or permission grants. Bort ignores `allowed-tools` as an
authority mechanism and does not change the set of exposed tools after loading
a skill. Skill text cannot authorize adding servers, fetching arbitrary URLs,
revealing secrets, or executing commands.

Reading a skill is not approval for skill-directed host-side code execution.
The prompt requires explicit user approval naming the skill before such
execution unless the current user request already names it. This keeps normal
instruction-only skills plug-and-play while preserving the Skills security
boundary for executable guidance.

## Deferred work

Deferred: dynamic skill snapshots, live catalog change notifications, resource
subscriptions, a richer owner inspection UI, and upstream typed Skills helpers
in pi-mcp. This change does not modify production MCP configuration, provision a
server, or change server-side credentials or permissions.
