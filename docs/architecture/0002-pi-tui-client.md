# 0002: Pi TUI Client

## Context

In `0001`, we proved the durable coordinator (`bort serve`) and the "USB-C port" seam (`bort.sock` + UI-agnostic `BortClient` + throwaway `src/ui/plain.ts`).

Now we test that seam for real: unplug `src/ui/plain.ts` and plug in a minimal TUI built on `@earendil-works/pi-tui@1.7.0` (exact-pinned to match the other `@earendil-works/*` packages), with **zero changes to `bort serve`, `client.ts`, or `protocol.ts`**.

## Goals

- Keep it minimal: scrollable Markdown transcript, live streaming answers and tool output, multiline `Editor`, and a 1-line status footer (model, busy/idle, token usage, keybinding hints).
- `Enter` sends (steers when busy, prompts when idle), `Shift+Enter` inserts newline, `Esc` aborts an active run, `Ctrl+C` detaches without stopping `bort serve`.
- Keep `--plain` on `bort chat` as a fallback flag for non-TTY / debugging use.
- Style with the Cinder Peak palette so it matches Rex.

## Deferred

- Slash commands (`/model`, `/compact`, `/status`) — will add new commands to the USB-C protocol in a follow-up initiative once the base TUI feels good.
