# bort

`bort` is a personal agent system built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), starting with an always-on coordinator that owns the main conversation and accepts attached clients over a local Unix socket.

## Source layout

- `src/core/` — runtime infrastructure: lifecycle, storage/auth support, path configuration, client transport, and renderers.
- `src/core/defaults/` — our agent choices: provider/model and login method, instructions, working-directory tools, coding tools, images, codemode, retries, and compaction.
- `src/extensions/bort-capabilities/` — one native `bort-capabilities` extension; its `index.ts` and `config.ts` wire together coordinator identity and the public `tasks/` and `execution/` modules.
- `src/cli.ts` — application entry point composing core and capabilities.

Core does not import capabilities. Its startup receives runtime options; the application supplies our defaults and the capability bundle. Different agent choices do not require rewriting the daemon or protocol.

## Tasks

The native `bort-capabilities` extension supplies tasks. Core handles conversations, persistence, client connections, and tool execution through a supplied environment callback. The extension decides whether that environment is local or on the worker. The application installs one capability bundle; its task conversations and model calls stay on the coordinator, while coding tools execute on `bort-worker` through pi-env over Tailscale SSH.

- Ask bort to do work; it delegates risky work using `start_task`.
- `/task <work>` forces a task in either client.
- New tasks open named views under **bort tasks** in Rex when its local server is available. `BORT_REX_TASK_VIEWS=0` disables this.
- `bort task <id>` still opens its conversation manually; `--plain` is supported.
- Tasks can use `ask_user` to wait for a decision; type your answer normally in the task view.
- Type follow-ups in that pane. Detaching leaves work running; Esc stops the current run, not the task's identity.

Each task has a directory under `BORT_WORKER_WORK_DIR` (default `/var/tmp/bort-tasks`) on `BORT_WORKER_HOST` (default `bort-worker`). Directories share one machine, not isolated sandboxes. Rex's Activity view can show working, blocked, idle, and error states. Unread-result attention policy and passing follow-ups through the coordinator remain subsequent work.

After updating, rebuild and restart the daemon before using tasks. The worker needs Tailscale SSH with the tailnet rule described in `docs/architecture/0005-tasks.md`. See `0006-task-runtime.md` for technical boundaries and remaining acceptance tests.

See `docs/architecture/0007-rex-task-views.md` for the task/Rex/core seams, saved view bindings, and failure behavior. Titles are supplied by tasks; Rex owns badge and icon presentation. No separate prototype runtime is needed.

## Development verification

Run dependency installation, `npm run typecheck`, and `npm run build` in the worker workspace, not on the durable coordinator. Live acceptance should use separate coordinator state and keep model credentials on bort. Coordinate worker replacement through hwat with anyone using the shared worker.

Validation results are recorded in `docs/architecture/0006-task-runtime.md`; the validation harnesses are local development artifacts, not part of this repository.

## VM bootstrap (`setup.sh`)

`setup.sh` is an idempotent root bootstrap script for a fresh Debian stable-slim VM:

1. Ensures `curl`, `ca-certificates`, `xz-utils`, and `openssh-client` are present (the SSH client is how the coordinator reaches `bort-worker` over Tailscale SSH).
2. Configures git identity as `bort-agent[bot]`.
3. Installs the pinned Node.js version from `.nvmrc` (`22.23.5`, satisfying both Pi and Pi Durable's `>=22.19.0` requirement) into `/usr/local/lib/node/` with SHA-256 verification and symlinks `node`, `npm`, `npx`, and `corepack` into `/usr/local/bin`.
4. Installs Pi via the official installer (`https://pi.dev/install.sh`) and builds/links `bort`.

Pass `--worker` (`setup.sh --worker`) for the disposable `bort-worker` VM: it installs `ripgrep` and `jq` alongside `curl`/`ca-certificates`/`xz-utils`, configures the `bort-agent[bot]` git identity, and installs pinned Node.js, skipping Pi and `bort`.
