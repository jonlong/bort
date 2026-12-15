# 0003: Backup & Restore (`bort backup` / `bort restore`)

## Context

Instead of attaching a persistent block volume on `hwat` across `smolvm` rebuilds, `bort`'s state stays inside the VM and `hwat` runs `just bort-rebuild`:
1. `agent-smolvm machine exec --name bort -- bort backup > file`
2. Recreate the VM cleanly
3. `cat file | agent-smolvm machine exec -i --name bort -- bort restore`

`hwat` only stores the opaque archive and never opens it.

## Design

- **`bort backup`**:
  - Takes a consistent SQLite snapshot using `node:sqlite`'s `backup()` API (works safely while `bort serve` is running in WAL mode—never copies raw `-wal`/`-shm` files).
  - Stages `bort.sqlite`, `auth.json` and `device-id` (each if present; see [0011](0011-chatgpt-sign-in.md)), and `manifest.json` (`{ formatVersion: 1, timestamp, files }`) in a private temp dir, streams a `tar` archive to `stdout` (all logs to `stderr`), and cleans up temp files on both success and failure.
- **`bort restore`**:
  - Refuses immediately if `bort serve` is running (probes `$STATE/bort.sock`).
  - Stages stdin into a sibling directory next to `$STATE` (same filesystem for atomic `rename()`).
  - Validates tar entries *before* extraction: regular files only (no symlinks/hardlinks/devices), no absolute paths or `..`, only `{ manifest.json, bort.sqlite, auth.json, device-id }`. Archives without `device-id` still restore.
  - Validates `manifest.json` (`formatVersion === 1`) and runs `PRAGMA integrity_check` on the extracted SQLite DB.
  - Creates `$STATE` (`0700`) if missing, removes any leftover `-wal`/`-shm`/stale `bort.sock`, and atomically swaps files in with `0600` permissions.
