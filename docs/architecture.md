# bort Architecture

## Overview

`bort` is an always-on personal agent system built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), inspired by [Beep Boop](https://github.com/jessfraz/beep-boop).

Unlike the interactive `pi` coding agent (single terminal, in-memory loop), Pi Durable is a **headless, single-writer transactional engine** backed by SQLite. One daemon (`bort serve`) owns the `Harness` and database; clients attach over a local Unix socket.

```text
  bort chat (terminal 1)      bort chat (terminal 2 / future clients)
             \                       /
              +--- Unix socket ------+  (watch() deltas + submit/steer/abort)
                          |
         +----------------v-----------------+
         |       bort serve (daemon)        |
         |                                  |
         |   Pi Durable Harness             |
         |   ├── root conversation (id=1)   |
         |   ├── tasks (model, tools, etc.) |
         |   ├── extensions (tools, hooks)  |
         |   └── env (NodeExecutionEnv)     |
         +----------------+-----------------+
                          | (single writer)
                          v
             /var/lib/bort/bort.sqlite
          transcripts · checkpoints · docs
```

## Core Principles

1. **Swappable clients ("USB-C port" seam).**
   - `bort serve` exposes a Unix socket (`$STATE/bort.sock`, mode `0600`) streaming Pi Durable's `watch()` deltas and accepting commands (`submit`, `steer`, `abort`).
   - On the client side, a UI-agnostic `client.ts` owns the socket and maintains the live `ConversationView`.
   - UI renderers (`ui/plain.ts` in v0, `@earendil-works/pi-tui` in v0.1, or future web/mobile clients) only consume `client.ts` and know nothing about sockets or wire deltas. Swapping UIs never touches the coordinator.

2. **Persist records, keep workspaces ephemeral.**
   - `$STATE` (`BORT_STATE_DIR`, default `/var/lib/bort`) holds only state records and runtime control files: `bort.sqlite`, `auth.json`, and `bort.sock`.
   - Agent working files live in `BORT_WORK_DIR` (default `/var/tmp/bort-work`) on the ephemeral VM disk, never in `$STATE`.
   - Future VM-rebuild durability (outside v0): attach a dedicated virtual block volume on the host (`hwat`) mounted `noexec,nosuid,nodev` at `/var/lib/bort` (or replicate `bort.sqlite` with Litestream). Avoid shared host folders (virtiofs/9p/NFS) for SQLite WAL safety and sandbox isolation.

3. **Pure TypeScript, minimal moving parts.**
   - Single-language stack (Node + TypeScript) directly on Pi Durable and `node:sqlite` (no native builds, no FFI).
   - Pin all `@earendil-works/*` packages to the same exact version.

## v0 Vertical Slice

- **`bort login`**: GitHub Copilot device-code OAuth via `pi-ai`, persisted to `$STATE/auth.json` with serialized `modify`. Works without `bort serve` running.
- **`bort serve`**: Opens Pi Durable `Harness` over `node:sqlite` at `$STATE/bort.sqlite`, registers GitHub Copilot, installs `CodingTools` with `NodeExecutionEnv` in `BORT_WORK_DIR`, gets `harness.root()`, calls `harness.resume()`, and serves `$STATE/bort.sock`. Clean shutdown on `SIGINT`/`SIGTERM`.
- **`bort chat`**: `client.ts` + `ui/plain.ts`. Shows history and live streaming answers/tool activity; sends each line as steer (when busy) or prompt (when idle); Ctrl+C/Ctrl+D detaches without stopping the agent.

## Future Growth (not in v0)

- Swap `ui/plain.ts` for `@earendil-works/pi-tui` (v0.1).
- Multi-conversation task routing and subagents inside the same `Harness`.
- Durable app state (`defineDoc`) and hooks for instrumentation/approvals.
- Remote `ExecutionEnv` workers and Rex session orchestration.
- Persistent block volume on `hwat` for `/var/lib/bort`.
