# 0013: Filesystem skills through the execution environment

## Decision

Add Agent Skills to the default harness using Pi's progressive-disclosure model without importing
`@earendil-works/pi-coding-agent`. Bort is a Durable-based harness assembled from primitives; the coding agent is a
peer application, not a library boundary for this system.

`src/core/defaults/skills/` is a gray-box prompt-resource module. Its public boundary is a `SkillSource` that lists
name, description, path, and model-invocation visibility for the current `ExecutionEnv`. The Durable extension renders
those references using Pi's `<available_skills>` convention. Skill instructions and supporting files remain behind the
ordinary `read` tool. The module adds no skill-loading tool, persistent catalog, document, cache, snapshot, hashing,
replay protocol, installation mechanism, or authority model.

The first source is the active conversation filesystem. It discovers global skills at `~/.pi/agent/skills` and project
skills at `<cwd>/.pi/skills` through Durable's `ExecutionEnv`, so the same implementation follows local coordinator and
remote task placement. A directory containing `SKILL.md` is one skill and is not searched further; otherwise Markdown
files directly in a root and nested directories containing `SKILL.md` are considered. Hidden entries, `node_modules`,
and symbolic links are skipped. Global roots precede project roots and the first skill of a name wins. Invalid YAML or
a missing description omits the skill. `disable-model-invocation: true` hides it from the model's list; bort does not yet
offer explicit skill commands.

This intentionally follows Pi's core behavior rather than its complete resource-loader feature set. Explicit skill
paths, packages, `.agents/skills`, ignore-file and symlink behavior, project-trust UI, diagnostics, `/skill:name`, and
watchers are deferred. Prompt sections render for each model request, so ordinary file changes are seen without a
separate watcher or state machine.

## MCP boundary

MCP Skills are not part of this slice. A future MCP adapter is a source-specific integration outside the generic skills
module. It owns MCP discovery, server and URI identity, resource access, digest/frontmatter verification, and any
approval required by the official extension. The generic harness must not become an MCP catalog or persistence layer.
How MCP resources become readable by the model should be decided from the Pi MCP and official SDK abstractions then
available, rather than anticipated with a custom protocol now.

## Consequences

Bort owns a small asynchronous adaptation of Agent Skills discovery to Durable's `ExecutionEnv`, because Durable has no
skill abstraction and importing the coding-agent harness would obscure the application boundary. Durable continues to
own environment access, tool execution, transcript persistence, and recovery. Replacing this module or adopting a
future upstream Durable skill primitive requires changing its source and extension wiring, not the runtime or clients.
