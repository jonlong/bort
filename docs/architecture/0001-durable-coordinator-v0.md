# 0001: Durable Coordinator (v0)

## Context

We have Pi running in an isolated Debian microVM on `hwat`, driven remotely over Rex. The next step is building `bort`—a personal agent system inspired by [Beep Boop](https://github.com/jessfraz/beep-boop), built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable).

Unlike the interactive `pi` coding agent (single terminal, in-memory loop), Pi Durable is a **headless, single-writer transactional engine** over SQLite. That means `bort` brings two things: a daemon (`bort serve`) that owns the `Harness` + SQLite, and an interface (`bort chat`) that attaches to it.

## Goals & Principles

- **Test durability first, keep it small.** Prove crash recovery, live detach/reattach, and multi-client attach before adding task routing, workers, or intake sources.
- **Swappable clients ("USB-C port" seam).** `bort serve` exposes a Unix socket streaming Pi Durable's `watch()` deltas. On the client, a UI-agnostic `client.ts` owns the socket and state; UI renderers sit above it and know nothing about sockets or wire formats. Swapping from a plain terminal UI to `@earendil-works/pi-tui` (or anything else) should be unplugging one renderer and plugging in another without touching the daemon.
- **Persist records, keep workspaces ephemeral.** `$STATE` (`BORT_STATE_DIR`, default `/var/lib/bort`) holds only `bort.sqlite`, `auth.json`, and `bort.sock`. Agent working files live in `BORT_WORK_DIR` (default `/var/tmp/bort-work`) on the ephemeral VM disk.
- **Pure TypeScript, minimal moving parts.** Skip Beep Boop's Rust/TS split for now—Node + TypeScript + `node:sqlite`, no native builds, exact pinned `@earendil-works/*` versions.

## Tradeoffs & Deferred Decisions

- **Plain CLI first, `pi-tui` second.** `@earendil-works/pi-tui` provides UI widgets (`Editor`, `Markdown`, `ScrollView`, etc.) while slash commands and footers are wired by the app. Building `ui/plain.ts` first lets us lock down the daemon/socket/client seam cleanly, then test that seam by swapping in `pi-tui` as the next initiative.
- **VM-rebuild durability deferred.** Local SQLite gives process/reboot durability immediately. Surviving a full VM rebuild is a host-level concern on `hwat` (attaching a dedicated virtual block volume mounted `noexec,nosuid,nodev` at `/var/lib/bort`, or Litestream—not a shared host folder, to avoid SQLite WAL issues and preserve sandbox isolation). Keeping `$STATE` records-only prepares for that without blocking v0.

## Plan (v0 Vertical Slice)

```text
  bort chat (ui/plain.ts -> client.ts)
          │
          │ Unix socket ($STATE/bort.sock, mode 0600)
          ▼
  bort serve (Pi Durable Harness + node:sqlite)
          ├── $STATE/bort.sqlite, $STATE/auth.json
          └── NodeExecutionEnv -> BORT_WORK_DIR (/var/tmp/bort-work)
```

1. **`bort login`**: GitHub Copilot device-code OAuth via `pi-ai`, saved to `$STATE/auth.json` with serialized `modify`. Works without `bort serve`.
2. **`bort serve`**: Opens `Harness` over `node:sqlite`, registers Copilot, installs `CodingTools`, gets `harness.root()`, calls `harness.resume()`, listens on `$STATE/bort.sock`. Clean shutdown on `SIGINT`/`SIGTERM`.
3. **`bort chat`**: `client.ts` + `ui/plain.ts`. Shows history + live streaming answers and tool activity; sends lines as steer (when busy) or prompt (when idle); Ctrl+C/Ctrl+D detaches cleanly.

## Intended Outcomes

- `bort login` works and `bort chat` gets answers + tool calls from a Copilot model.
- `kill -9` on `bort serve` mid-answer or mid-tool-call, followed by restart, finishes the run without resubmitting.
- Closing `bort chat` mid-answer doesn't stop the work; reopening shows the result.
- Two `bort chat` clients see the same conversation live.
- Nothing from `$STATE` shows up in `git status`.
- The `client.ts` / `ui/plain.ts` seam is clean enough that swapping in `pi-tui` next requires zero changes to `bort serve`.
