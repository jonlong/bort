# 0004: Harness v1 (Daily-Driver Parity)

## Context

`0001`–`0003` established `bort`’s durable coordinator (`bort serve`), minimal Pi TUI client (`bort chat`), and backup/restore flow. The next goal is to **replace our local interactive `pi` instance with `bort`** as our daily driver on this VM.

To keep the mental model clean as `bort` evolves—and to keep diffs contained when `@earendil-works/pi-durable` changes APIs—we draw a hard architectural boundary between two layers:

- **Harness (domain-agnostic):** The runtime, storage, daemon lifecycle, socket protocol, TUI, and system-level defaults (`CodingTools`, image handling, `codemode`, compaction, `AGENTS.md`). Knows nothing about specific domains.
- **Capabilities (domain-specific):** Pluggable bundles that steer domain outcomes (e.g., coding workflows, home automation, personal ops) via skills, domain instructions, domain tools, and hooks.

This record scopes **Harness v1** only. The capability seam itself is intentionally deferred so we can first live in `bort` daily and evaluate whether capabilities should plug in via MCP (now that MCP supports skills) or a custom `bort` capability loader.

## Goals & Principles

- **Follow native `pi` defaults.** Match `pi`’s standard keybindings and slash commands so switching from `pi` to `bort` has zero muscle-memory friction.
- **Zero manual daemon babysitting.** Running `bort` (or `bort chat`) should "just work" in this `/run/smolvm/init` VM (no `systemd`) without manually launching `bort serve` first.
- **Preserve the USB-C seam.** Keep `src/client.ts` UI-agnostic and `src/ui/plain.ts` (`--plain`) working as a fallback.
- **Keep v1 tight.** Ship the ~15–20% of `pi`’s UX that makes daily driving pleasant, not a full clone of `pi-coding-agent`.

## Design

### 1. Runtime Defaults (`src/serve.ts`)
- **Provider:** Stick with `github-copilot` only for v1 (other providers deferred until needed).
- **Base system prompt & `AGENTS.md`:** Add a minimal, domain-agnostic harness extension providing `cwd` + base framing and loading global and project `AGENTS.md` files (stopping at `.git` root, matching `pi`).
- **Tools & images:** Keep `CodingTools` (`read`, `write`, `edit`, `bash`) and wire `createNodePhotonImages()` + `createFitImagesExtension()` so images resize/orient cleanly before entering the transcript.
- **Code mode:** Install `@earendil-works/pi-durable/codemode` with `CodemodeSandbox` (`@earendil-works/pi-codemode`) as a Harness v1 default.
- **Settings:** Configure explicit `settings` (compaction thresholds, retries, progress intervals) rather than relying on implicit defaults.

### 2. Daemon Ergonomics (`src/cli.ts`, `src/serve.ts`)
Because this VM runs `/run/smolvm/init` with no `systemd`:
- **Auto-spawn on connect:** Running `bort` (defaulting to `chat`) or `bort chat` probes `$STATE/bort.sock`. If `bort serve` is not running, it spawns `bort serve` as a detached background process (logging to `$STATE/bort.log`, guarded against concurrent double-start), waits for the socket to become ready, and attaches.
- **Stay alive on detach:** Detaching from `bort chat` (`Ctrl+C` / `Ctrl+D`) leaves `bort serve` running so work continues and subsequent attaches are instant.
- **Lifecycle subcommands:** Add `bort status`, `bort stop`, `bort restart`, and `bort logs` for inspecting or bouncing the daemon.

### 3. Protocol & Client (`src/protocol.ts`, `src/client.ts`)
Extend the Unix-socket protocol beyond `input` and `abort`:
- **Control commands:**
  - `configure` — update conversation model and/or thinking level (`root.configure`)
  - `compact` — trigger manual compaction with optional instructions (`root.compact`)
  - `reset` — start a fresh context while keeping storage intact (`root.reset`)
  - `continue` — resume an interrupted/failed run without sending a new user message (`root.submit({ type: "continue" })`)
  - `entries` — fetch older transcript pages (`root.entries`) to back client-side paging
- **Explicit queue mode:** Support both `whenBusy: "steer"` and `whenBusy: "followUp"` from the client.
- **Transcript paging:** Wire `ConversationTranscript` in `client.ts` so history beyond `watch()`’s 50–100 entry rolling window stays accessible instead of falling off the top.

### 4. Native-Pi-Aligned TUI (`src/ui/tui.ts`)
- **Keybindings (matching `pi` defaults):**
  - `Enter` — send (or steer when busy)
  - `Alt+Enter` — queue follow-up when busy
  - `Shift+Enter` / `Ctrl+J` — insert newline
  - `Esc` — abort active run / manual compaction
  - `Ctrl+O` — expand/collapse tool output
  - `Ctrl+T` — expand/collapse thinking blocks
  - `Shift+Tab` — cycle thinking level
  - `Ctrl+C` / `Ctrl+D` — clear/detach without stopping `bort serve`
- **Slash commands:** `/model`, `/thinking`, `/compact`, `/new`, `/continue`, `/hotkeys`.
- **Rendering:**
  - Render thinking blocks (collapsible)
  - Render tool calls with their arguments, `edit` diffs, and expandable results (replacing the current `[tool:name]` + 300-char truncation)
  - Show queued messages from `docs["pi.inbox"]` and active compactions from `docs["pi.live"].compactions`
  - Upgrade footer to show busy/idle state, model, thinking level, context window %, and token usage

## Deferred / Non-Goals

- **Capability seam / MCP decision:** Parked for the next architecture record (evaluate MCP server with skills vs. a custom `bort` capability loader).
- **Additional model providers:** Deferred beyond `github-copilot`. (Later: [0011](0011-chatgpt-sign-in.md) adds Sign in with ChatGPT.)
- **Multi-task orchestration:** `delegate_task` / multiple conversations / task search stay out of Harness v1.
- **Extra `pi` TUI features:** Custom theme files, `@file` fuzzy picker, `!` local bash escape, `/tree` branching navigator, image clipboard paste.
- **Unattended boot-time startup:** Auto-spawn covers interactive use; starting `bort serve` on VM boot before any client connects can be added later if unattended background triggers are introduced.

## Intended Outcomes

- Typing `bort` in a fresh shell attaches immediately (auto-starting `bort serve` if needed) and feels natural coming from `pi`.
- Thinking blocks, tool arguments, `edit` diffs, queued messages, and compaction state are legible and controllable via native `pi` shortcuts and slash commands.
- `AGENTS.md`, image reading/fitting, and `codemode` work out of the box without any domain-specific code in `src/`.
- Older conversation history scrolls back cleanly past the 50-entry `watch()` window.
- `bort chat --plain` continues to work cleanly for non-TTY / debugging use.
