# 0006: Task Capability — First Slice

## Context

`0004` separates the domain-agnostic engine from capabilities. `0005` sets task behavior and the SSH approach. Tasks are a capability built on the engine's conversation and execution primitives, not a new responsibility of the engine itself.

All bort capabilities are bundled in **one native Pi Durable extension, `bort-capabilities`**. We are not introducing a plugin loader, discovery mechanism, or independently installable extension for every feature. The modules inside the bundle remain independently understandable without becoming separate plugins.

## Core / capability seam

The core provides runtime infrastructure: storage, generic conversations, tool execution through a supplied callback, observation, client connections, and lifecycle. It receives models, tool definitions, agent settings, and tuning as runtime options rather than making those choices itself. It runs with other supplied options and without the capability bundle.

`core/defaults/` owns our opinionated agent setup: GitHub Copilot and the initial model/login method, shared instructions, the working-directory tool, coding tools, image handling, codemode, retries, compaction, and progress settings. `defaults/index.ts` assembles these choices. They are appliances supplied to the runtime, not hardcoded runtime infrastructure.

The capability provides task identity, ownership, metadata, delegation policy, worker integration, and task-specific commands. The application entry point `src/cli.ts` composes the core with the bundle; core modules do not import capability implementations.

The source layout expresses this boundary completely: `src/core/` contains runtime, lifecycle, storage/auth support, configuration, instructions, transport/client, and renderers; `src/extensions/bort-capabilities/` contains the bundle and its internal modules. Only the application composition entry point remains at `src/cli.ts`. There is no additional engine layer or partially populated engine directory.

Pi Durable's native extension contains the bundle's tools, prompt sections, hooks when needed, and durable task definitions. Its API does not supply environment selection or client commands. `src/core/extension.ts` therefore pairs that native extension with only the narrow host hooks we need: a complete environment callback, command handlers, runtime initialization, and resource cleanup. There is one installation point, not a custom plugin framework.

| Home | Responsibility |
| --- | --- |
| `src/core/serve.ts` | Runtime infrastructure, supplied options, native extension installation, and lifetime |
| `src/core/extension.ts` | Small installation contract and generic check for missing explicitly requested native extensions |
| `src/core/defaults/index.ts`, `models.ts` | Chosen provider/model/login method, tools, images, codemode, and runtime tuning |
| `src/core/defaults/working-directory.ts` | Chosen persistent cwd tool through the selected environment |
| `src/core/connections.ts`, `src/core/protocol.ts`, `src/core/client.ts`, `src/core/ui/` | Client connections, conversation selection, controls, and advertised extension commands |
| `src/extensions/bort-capabilities/index.ts` | Assemble one native `bort-capabilities` extension and its host hooks |
| `src/extensions/bort-capabilities/tasks/index.ts` | Public task API and finished native/tool/command/CLI registrations |
| `src/extensions/bort-capabilities/tasks/` | Task service, tools, commands, CLI semantics, instructions, configuration, and ownership |
| `src/extensions/bort-capabilities/coordinator.ts` | Main-agent identity, independent of task availability |
| `src/extensions/bort-capabilities/execution/` | Task workspace placement and coordinator-side adapter to the worker |
| `src/extensions/bort-capabilities/rex/` | Generic command viewers: Rex bindings, creation/reuse, and app display |
| `src/extensions/bort-capabilities/config.ts` | Combine the modules' public configuration and help exports |
| `src/core/defaults/instructions.ts` | Assemble shared per-request guidance, current directory, and loaded AGENTS.md instructions |

Core clients/renderers contain no `/task` implementation. They display advertised command descriptions and invoke commands through one generic request/result path. The capability owns `/task` semantics and its response text. The capability's `task-attach` command validates task identity and returns a conversation ID; the core then attaches to that conversation normally.

## Modules inside the bundle

`tasks/` is a grey-box module, not another installed extension. Its public `index.ts` supplies start/inspect operations, finished native registrations, command handlers, CLI bindings, configuration, and initialization. Creation receipts, anchors, tool behavior, argument parsing, and task instructions remain inside the module. The bundle does not implement task commands or import private task files.

`execution/` is another grey-box module. Its public `index.ts` supplies the complete environment callback, workspace binding, configuration, and cleanup. The bundle does not construct its private SSH worker connection, and tasks receives a workspace-binding function instead of importing its placement document. The binding remains part of the same native transaction as task creation.

The bundle's `index.ts` and `config.ts` are cables: they connect the public exports of these modules and coordinator identity into one native extension. The application imports only this bundle's public entry point. They are not a plugin loader or a second implementation of task behavior.

A removal check in a temporary worker copy deleted `tasks/` and rewired only the bundle's `index.ts` and `config.ts`. The remaining application typechecked, built, and ran with defaults, coordinator identity, execution support, client connections, and a supplied test model. Task commands and task-specific configuration disappeared. This check used fresh state; retiring or migrating previously saved tasks is a separate operational concern.

## Execution-host boundary

bort and bort-worker are separate systems. bort owns conversations, model calls, credentials, and durable state. bort-worker provides command and filesystem execution through pi-env. It does not know what a bort task is. Worker bootstrap remains in `setup.sh --worker` and VM provisioning in hwat; neither is part of the coordinator adapter.

No custom worker agent service, worker task database, or reporting channel is introduced.

## Durable task identity

A user-facing task is a persistent conversation, not one generation or remote process. Its public ID is its conversation ID rendered as a string.

```text
root conversation
  background anchor task
    task conversation
      native generation and tool tasks
```

Task creation commits the anchor, child conversation, agent configuration, workspace placement, metadata, and start receipt together. The native anchor checkpoints initial submission, submits with a stable request ID, and parks on an internal retirement signal. Completing an answer leaves the conversation available for follow-ups; retirement is not exposed in this slice.

Replaying a start request returns the existing task; reusing its ID with different content is rejected. A crash between creation and input is recovered by the anchor. This does not promise exactly-once commands or external effects: tool replay and unknown remote outcomes follow native semantics.

Root abort does not reach background tasks. Task-pane abort stops that conversation's current run, not its identity. Detaching stops observation only. Task conversations keep the capability extension but omit its delegation tool. Coordinator identity and delegation instructions apply only to the root conversation, independently of where tools execute.

## Choosing the environment and remote execution

Core and capabilities are separate grey-box modules. Core accepts the extension's complete environment callback and passes it directly to Pi Durable. It does not resolve an execution provider, inspect placement records, or choose machines for individual conversations. The former `core/environment.ts` router and its provider-binding document have been removed.

The extension's callback reads its own placement records. It supplies local execution for ordinary conversations and worker execution for task conversations. A future machine choice belongs here, not in core.

```text
Application startup
  prepare the capability bundle
  core opens Pi Durable with:
    the supplied environment callback, or its local default
  initialize the bundle's runtime-dependent services
  resume work

Tool execution
  Pi Durable calls the supplied callback
    capabilities read their own conversation placement
      local conversation -> local environment
      worker conversation -> worker adapter -> remote environment
  Pi Durable runs the tool through the returned environment
```

Missing-extension safety is separate from choosing a machine. Task conversations explicitly request `bort-capabilities` in native agent configuration. Core's generic pre-tool check blocks work when an explicitly requested extension is missing. It checks native extension names against the registry, not capability documents. Without the bundle, ordinary conversations still run locally; existing task history remains readable but its tools are blocked. Worker errors propagate from the extension callback and never trigger local retry.

Each task has a workspace under `BORT_WORKER_WORK_DIR`, default `/var/tmp/bort-tasks/<conversation-id>`. The extension selects the machine; cwd selects a directory within it. Directories share one machine and are not separate security sandboxes.

The capability adapter reads authenticated Tailscale SSH host keys before resolving an environment, maintains a dedicated derived known-hosts file, and uses pi-env's strict SSH connection. Changed node identity or keys replace the cached connection. A reset during connection can fail an operation; later resolution refreshes identity again. No presented key is blindly accepted.

Native coding tools operate through `RemoteExecutionEnv`; their implementations do not change. Resolution recreates a missing workspace. It does not replay unknown mutations or automatically pause while the worker is unavailable. Lost repository contents remain something the task must reconstruct.

`set_working_directory` is part of our chosen default toolset, not a hardcoded daemon feature. It persists cwd through the selected environment, memoizing the resolved path so replay cannot resolve it against an already-changed directory. Project AGENTS.md discovery follows that environment, never coordinator-local interpretation of remote paths.

## Shared instructions

`core/defaults/instructions.ts` owns both loading and assembling instructions before each model request: shared tool guidance, the current directory, and applicable AGENTS.md files. There is no separate base-extension module or base-extension architectural concept. Pi Durable's prompt sections are the internal mechanism used to deliver those instructions.

Shared core instructions are role-neutral. The capability supplies "You are bort, the coordinator and main agent" only to the root conversation. Task agents receive their own task instructions rather than inheriting the coordinator's identity.

## Installation, connections, and deployment

The application prepares our defaults and the capability bundle before opening core. Core accepts runtime options (models, extensions, initial agent choices, settings, and cleanup), installs the supplied native definitions, gives Pi Durable the capability's complete environment callback, and initializes the bundle before recovery starts. Login similarly receives the chosen provider and login method; it does not choose GitHub Copilot or OAuth internally. Omitting the bundle leaves an ordinary core with a local default callback, client connections, and no capability commands.

Clients attach by conversation ID and scope all input, abort, configuration, compaction, reset, continue, and history operations to that conversation. `/task` invokes the capability's command; the model's `start_task` tool uses the same task service. `bort task <id>` uses the capability's identity lookup, then the existing TUI or plain client. Rex supplies terminal panes, not execution transport.

Tasks owns its `open_task_view` tool, scoped identity lookup, CLI command, viewer environment, and automatic-view preference. It supplies a generic view description (key, title, command, environment) to a view-opening function. The bundle wires that function to `rex.open`; Rex contains no task tools, task lookup, task configuration, or `bort task` command construction. Rex's native `session.create` creates the **tasks** group and first viewer atomically; `session.new_window` adds later viewers without changing focus. Each runs the existing `bort task <id> --no-spawn`. Rex retains the windows and commands. A native Durable document saves exact owned group/view bindings and creation intents, so uncertain creation is not blindly retried. Task-start retries do not repeat the notification. The start call awaits the bounded notification after starting native work; UI failures are logged and do not undo task creation. `BORT_REX_TASK_VIEWS=0` disables this adapter.

The TUI already receives native `pi.live`; it reports native activity through pi-tui's `ProcessTerminal.setProgramStatus()`. Native pi-tui handles encoding, support negotiation, and cleanup; Rex handles Activity presentation. There is no separate status protocol, client state, or subscription. Existing task-start titles describe the work and label the windows, without status prefixes; no new title or question tool is introduced. An already-settled conversation attaches as `idle` without a message; deliberate cancellation also returns to `idle`. A viewer that observes its active run complete reports `done`, leaving seen/attention presentation to Rex. Unexpected interruption/failure reports `error`. A parked tool may explicitly supply native UI details `attention: { kind: "question" | "permission" | "auth", message: string }`; only such a real park reports `blocked`. Other sleeping/waiting work stays `working`. This is the thin host meaning adapter over Durable's native details, not another status channel or task state machine. The conventions follow Rex's [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status). Rex owns idle visibility and result acknowledgment presentation.

View creation is best-effort after task creation, not guaranteed durable delivery. A crash between the task commit and notification may leave a task without a view; a deleted group is not automatically replaced, and disconnected viewers are not automatically reattached. An explicit `open_task_view` request checks native Rex state, recreates a closed group/view or reuses its running viewer, and asks the connected app to show it. Manual `bort task <id>` remains available. Parked work alone does not imply waiting for a user; the host needs explicit tool attention details. Production approval/question behavior is not introduced in this slice.

### Run activity is not task completion

A persistent task conversation can contain many runs, questions, and follow-ups. Rex's `done` means a newly completed run has a result to inspect, not that the task's requested outcome is achieved or the feature is complete. Task completion and open decisions are separate concerns; this slice does not introduce a task-completion policy.

`blocked` is explicit, not inferred from prose. A tool must genuinely park for user action and supply the attention details above. An ordinary response that asks a question or mentions unresolved choices does not automatically block. The approval tool used in acceptance was test-only; ordinary sessions do not yet have a production parked-decision tool.

For example, “I can implement x, y, and z; A versus B can be decided later” is not blocked while useful work can continue. “x, y, and z are implemented; I cannot proceed until you choose A or B” is a required decision and should eventually use a native parked question tool. If that is merely said in prose and the run ends today, Rex reports `done` for the response, even though the task remains incomplete.

No separate required-decision capability is planned: existing native activity reporting and the demonstrated park/signal mechanism are sufficient until actual use reveals a gap. Do not infer blocking or task completion from wording, and do not treat every open decision as a blocker.

The rebuilt slice passed worker typecheck/build and 20 local tests, including saved group reopen, uncertain creation, and a real CLI/TUI in a PTY exercising all five states from native runs, tool parks/signals, failure, and cancellation. Tests are not committed. An isolated live check used real Durable conversations, the normal task CLI, and native bash on bort-worker, with scripted model responses. Rex reported working/idle/error through native support negotiation; two named viewers shared one group, adding the second preserved focus, and repeating task creation made no extra view. Only the exact newly created check session was closed; worker check directories and isolated state were removed. A temporary removal check still built after deleting tasks and changing only bundle index/config wiring. No production restart was performed.

Protocol version 3 advertises extension commands and conversation selection. New clients refuse unsupported commands/connections against older daemons. Deployment requires a verified build and a separately approved coordinator restart.

The first production deployment used merged source commit `8203704` (PR #10). The build was verified on the worker, production state was backed up and integrity-checked, the previous build was retained, and the coordinator was restarted with approval. The production smoke task ran native bash on bort-worker. The main conversation retained all 109 entries and its existing `claude-opus-5.5` / high-thinking choices. Before/after state backups and a deployment receipt were retained privately on the coordinator; no VM reset or hwat change was needed.

The merged Rex/task-follow-up build `33782d6` (PR #14, including PR #12) was deployed on 2026-12-09 with approval. Worker typecheck/build and 24 local tests passed; before/after backups passed SQLite integrity checks. The main conversation retained all 109 entries byte-for-byte and its existing `claude-opus-5.5` / high-thinking configuration. A new production smoke task (280) ran native bash on bort-worker and automatically created its Rex view. Its test view was closed afterward; the durable task remains. Previous dist, state archives, and deployment/cleanup receipts are retained privately at `/var/tmp/bort-deploy-33782d6-wt7bnq/` for rollback.

All isolated review daemons, copied review credentials/state, saved review views, and their exact worker workspaces were cleaned up after the user finished reviewing. Process identity and socket ownership were checked before signaling; reused historical PIDs were not signaled. The user's Pi session was preserved. No worker reset was needed.

## Coordinator service lifetime

The coordinator machine definition now proposes native Supervisor ownership of Rex and `bort serve`: both start at boot without clients and recover on process exit. This closes the earlier on-demand-only startup gap; running `bort` auto-started a standalone daemon, but nothing started it at VM boot or recovered it independently of a client.

Lifecycle infrastructure accepts an optional `BORT_SERVICE_CONTROLLER` executable with `start`, `stop`, and `restart` actions. The coordinator machine supplies the Supervisor adapter and child marker; core does not know Supervisor configuration, task policy, or Rex internals. Managed clients delegate to the same supervisor instead of launching a second daemon, and the CLI refuses direct `serve` outside that managed child. Standalone installs retain their existing behavior. This is lifecycle coordination for supported entry points, not a security barrier against root intentionally bypassing the controller.

A worker-side real-process check uses the machine's actual supervisor configuration/controller with isolated paths and a harmless Rex stand-in. It verifies boot without clients, daemon-crash recovery, stop/restart, concurrent managed-client startup, rejection of unmanaged `serve`, and service shutdown/start with preserved storage. Actual VM reboot/recreation remains a separate acceptance check; no production restart or recreation is implied by merging the source.

## Change map

A Pi Durable upgrade directs investigation to the core's runtime/view/callback contracts and the capability's native task/tool implementation. Worker replacement directs investigation to capability execution/configuration and hosting/bootstrap on the other side of the machine boundary. Neither change should require teaching generic client renderers about task policy or SSH.

Native dependency types remain deliberately visible at those contracts. We do not create a parallel transcript or task engine just to conceal Pi Durable.

## Verification and remaining work

Validation harnesses are local development artifacts and are not committed. Seventeen local automated tests pass on the worker, including startup with a supplied test provider and no defaults/capabilities, default model/tool/settings assembly, core operation without capabilities, blocking missing explicitly requested native extensions, history access with tools blocked after reopening a task without capabilities, delegation, generic command/conversation routing, deduplication, SQLite reopen, abort isolation, follow-ups, native coding tools through pi-env, per-request instruction assembly, coordinator-only identity, and instruction/key selection.

Isolated live acceptance was rerun after the capability-boundary revision, after completing the `core/` layout, and after moving all environment selection into the extension, and after separating defaults from runtime infrastructure, and after containing the task pedal and its registrations. It verified native tools over Tailscale SSH, workspace placement, error output, no local task file, capability commands, task identity lookup, model delegation, distinct workspaces, follow-ups, detach/reattach, and task continuity across daemon restart. The main conversation remained responsive during remote execution. SIGKILL recovery reported the interrupted command rather than replaying it; direct worker inspection confirmed one launch and no completion file.

Before the boundary revision, human-operated worker replacement through hwat's existing `just bort-worker-reset` also passed: changed identity was authenticated, in-flight work failed without repetition, old files disappeared, and the same task restored its missing cwd and recreated a marker from retained conversation context. The worker adapter and native ownership behavior are unchanged by this revision; another VM reset was not requested or performed.

Live checks used isolated state, kept credentials on the coordinator, removed credential copies at completion, and did not restart production. No worker service or hwat code change was needed.

Attention markers, coordinator-routed follow-ups, broader task views, automatic pausing, schedules, multiple workers, and external-effect permissions remain subsequent work per `0005`.
