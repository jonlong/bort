# bort

`bort` is a personal agent system built on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), starting with an always-on coordinator that owns the main conversation and accepts attached clients over a local Unix socket.

## Source layout

- `src/core/` — runtime infrastructure: lifecycle, storage/auth support, path configuration, client transport, and renderers.
- `src/core/defaults/` — our agent choices: provider/model and login method, instructions, working-directory tools, coding tools, images, codemode, retries, and compaction.
- `src/extensions/bort-capabilities/` — one native `bort-capabilities` extension; its `index.ts` and `config.ts` wire together coordinator identity and the public `tasks/` and `execution/` modules.
- `src/cli.ts` — application entry point composing core and capabilities.
- `deployment/` — installed-role behavior, grouped into `coordinator/` and `worker/`; scripts, configuration, and TypeScript live together, with the exact-commit installer at `deployment/install`.

Core does not import capabilities. Its startup receives runtime options; the application supplies our defaults and the capability bundle. Different agent choices do not require rewriting the daemon or protocol.

## Tasks

The native `bort-capabilities` extension supplies tasks. Core handles conversations, persistence, client connections, and tool execution through a supplied environment callback. The extension decides whether that environment is local or on the worker. The application installs one capability bundle; its task conversations and model calls stay on the coordinator, while coding tools execute on `bort-worker` through pi-env over Tailscale SSH.

- Ask bort to do work; it delegates risky work using `start_task`.
- `/task <work>` forces a task in either client.
- `bort task <id>` opens its conversation in another pane; `--plain` is supported.
- Type follow-ups in that pane. Detaching leaves work running; Esc stops the current run, not the task's identity.

Each task has a directory under `BORT_WORKER_WORK_DIR` (default `/var/tmp/bort-tasks`) on `BORT_WORKER_HOST` (default `bort-worker`). Directories share one machine, not isolated sandboxes. Task attention markers and passing follow-ups through the coordinator are not part of this first slice.

After updating, rebuild and restart the daemon before using tasks. The worker needs Tailscale SSH with the tailnet rule described in `docs/architecture/0005-tasks.md`. See `0006-task-runtime.md` for technical boundaries and remaining acceptance tests.

## Model providers

bort can use GitHub Copilot and a ChatGPT plan (OpenAI's Sign in with ChatGPT).
Neither is the default: sign in to the one you want, as in Pi. Several providers
can be signed in at once; `/model` lists the models of every signed-in provider.

In chat, run `/login` (or `/login openai`). Open the link in any browser and
approve bort's use of your plan. The browser then fails to load
`http://127.0.0.1:1455/...`, because that listener is inside the VM; copy that
final URL from the address bar and paste it into the dialog. If the conversation
has no model yet, `/login` selects the provider's default (`openai/gpt-5.6-sol`,
`github-copilot/claude-sonnet-5.5`); otherwise switch with `/model`. New tasks
inherit their creator's model. `/logout` removes a stored sign-in.

Outside chat, `bort login <provider>` does the same in a plain terminal.
`BORT_MODEL=provider/model` optionally picks the model for a newly created
coordinator. ChatGPT usage counts against your plan; set a limit for bort in
ChatGPT Settings > Usage. See [0012](docs/architecture/0012-chatgpt-sign-in.md).

## MCP tools

bort connects to owner-configured remote MCP servers using Pi's `pi-mcp` client.
Create `$BORT_STATE_DIR/mcp.json` (default `/var/lib/bort/mcp.json`):

```json
{
  "mcpServers": {
    "home": {
      "url": "https://bort-mcp.example.ts.net/mcp",
      "description": "Read-only home infrastructure tools",
      "timeout": 30
    }
  }
}
```

The URL is an example, not a deployed service. A missing file or empty
`mcpServers` leaves MCP off. Restart bort after editing configuration or changing
server tool definitions. Configured servers must be reachable at startup;
connection/discovery failure prevents startup with the server name in the error.
Set `enabled: false` to skip a server. Connections close when the daemon stops.
If a session expires or a connection is lost, calls fail; restart bort to
rediscover/reconnect. Failed calls are not automatically repeated.

Tools are named `mcp__home__<tool>` and are available through codemode's
`searchTools()`, `describeTool()`, `describeNamespace("mcp__home")`, and
`tools.mcp__home__<tool>(args)`. Scripts receive the MCP result including
`content`, `structuredContent`, and `isError`; server `_meta` is omitted.
MCP calls originate on the coordinator even when a task's coding tools run on
the worker.

This first slice supports **Streamable HTTP tools only**, optional literal
`headers`, `description`, `timeout` (seconds, default 60), `enabled`, and
`protocol` (`auto` or `2026-07-28`). Unsupported options are rejected.
There is no stdio process launching, OAuth, project-config discovery, command or
environment expansion, resource/prompt integration, or live tool-list refresh.
Pi CLI's `pi mcp` commands and `~/.pi/agent/mcp.json` do not configure bort.
`bort backup` includes `mcp.json` when present, alongside the database and model
credentials, so coordinator replacement preserves this configuration.

**Trust:** only configure servers you trust. Their descriptions and results reach
the model, and every tool they advertise is callable. Codemode is not a permission
boundary, and `readOnlyHint` does not enforce read-only behavior. Authentication,
access policy, read-only enforcement, and secret redaction belong on the server.
Literal header credentials, if used, are readable inside bort; keep that file
mode 0600. This does not put the UDM login in bort.

See [the MCP design record](docs/architecture/0010-mcp-client.md) for boundaries
and the deliberately limited first slice.

## Development verification

Run dependency installation, `npm run typecheck`, and `npm run build` in the worker workspace, not on the durable coordinator. Live acceptance should use separate coordinator state and keep model credentials on bort. Coordinate worker replacement through hwat with anyone using the shared worker.

Run `npm test` for the committed deployment checks. They use temporary installations, simulated build/service actions, and a real credential-free daemon; they do not deploy anything. The installed-command and installer tests require root and are skipped otherwise.

Earlier task validation results are recorded in `docs/architecture/0006-task-runtime.md`; those validation harnesses are local development artifacts.

## Updating Bort

Ask the main coordinator to update itself. It runs `bort update` locally; this is
not a coding task. Only an explicit request to update the running installation
authorizes it—asking for code changes or a review does not.

The update prepares the latest `main` from the installed checkout's `origin`,
builds it separately, saves a state backup, and restarts only the coordinator
application. Conversations, credentials, settings, and the VM stay in place.
The worker and Rex are not updated or restarted.

Chat disconnects during activation. Reattach without starting another daemon:

```sh
bort chat --no-spawn
bort update status
```

“Started” is not success. The updater checks that the replacement can serve a
normal chat attachment before recording success. If startup fails, it tries to
restore the previous application and checks that it serves chat too. Status
reports the result, installed commits, and active pointer; it is not an ongoing
health check. While an update is running, status observations may change.

For an explicitly requested rollback or recovery from an interrupted update:

```sh
bort update rollback
```

If the application CLI is broken, use the independent installed commands
`bort-update status` and `bort-update rollback` through host access. Concurrent
updates are refused. An interrupted update is not automatically retried.

### Installation and recovery notes

- Existing installations need a one-time installation of this feature through
  hwat. A source pull alone does not install it. hwat still installs latest main
  when creating or rebuilding the machine.
- Self-update replaces application code, not the installed environment. Changes
  to Node, bootstrap, coordinator deployment scripts, or administration code
  require the hwat installation path. The check is conservative: even a
  compatible edit to those files can require installation. There is no automatic
  VM rebuild or silent downgrade when latest main cannot be applied.
- Installation, the daemon, and update commands use the shared `BORT_STATE_DIR`
  configuration (default `/var/lib/bort`). Set it consistently when installing,
  starting the coordinator, or running administration commands manually, just as
  for ordinary chat and backup commands. Supervisor does not override it.
- `/var/lib/bort-install/update.json` and `update.log` retain the latest operation
  and diagnostics. `receipt.json` records the application `sourceCommit` and the
  environment's `deploymentCommit`; these may differ normally.
- Pre-activation backups live in `/var/lib/bort-install/backups/<update-id>.tar`.
  They contain credentials as well as durable state; protect them accordingly.
  A failed backup may leave a partial archive and prevents activation.
- A rollback restores **code**, not database contents or external effects. New
  code may have already migrated state or resumed work. Incompatible migrations
  need a recovery plan; restoring a backup is a separate, deliberate operation
  with the daemon stopped, never an automatic fallback.
- Releases and backups are retained, without automatic pruning. Before removing
  old releases, ensure no update is running and retain the targets of
  `/opt/bort/application`, `/opt/bort/administration`, and the receipt's previous
  release. Administration still needs its original checkout, build, dependencies,
  and Git origin even after several application updates.

See [0014](docs/architecture/0014-coordinator-application-updates.md) for the
ownership and recovery decisions.

## VM bootstrap (`setup.sh`)

`setup.sh` is an idempotent root bootstrap script for a fresh Debian stable-slim VM:

1. Ensures `curl`, `ca-certificates`, `xz-utils`, and `openssh-client` are present (the SSH client is how the coordinator reaches `bort-worker` over Tailscale SSH).
2. Configures git identity as `bort-agent[bot]`.
3. Installs the pinned Node.js version from `.nvmrc` (`22.23.5`, satisfying both Pi and Pi Durable's `>=22.19.0` requirement) into `/usr/local/lib/node/` with SHA-256 verification and symlinks `node`, `npm`, `npx`, and `corepack` into `/usr/local/bin`.
4. Installs Pi via the official installer (`https://pi.dev/install.sh`) and builds/links `bort`.

Pass `--worker` (`setup.sh --worker`) for the disposable `bort-worker` VM: it installs `ripgrep` and `jq` alongside `curl`/`ca-certificates`/`xz-utils`, configures the `bort-agent[bot]` git identity, and installs pinned Node.js, skipping Pi and `bort`.
