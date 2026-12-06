# 0006: Task Runtime — First Slice

## Context

`0005` sets task behavior and the SSH approach. This record describes the first implementation. Its purpose is to keep task management, conversation attachment, and execution independently understandable and changeable.

## System boundary

bort and bort-worker are separate systems. bort owns conversations, model calls, credentials, and durable state. bort-worker provides command and filesystem execution through the pi-env daemon. It does not know what a bort task is. Worker bootstrap remains in `setup.sh --worker` and VM provisioning in hwat; neither is part of the coordinator's connection adapter. Sharing a repository does not make these one deployment.

No custom worker agent service, task database, or reporting channel is introduced.

## Contracts and implementation homes

| Home | Responsibility | Contract |
| --- | --- | --- |
| `src/tasks/index.ts` | Task creation, metadata, request deduplication | `TaskService.start` and `inspect`, using public string IDs |
| `src/tasks/ownership.ts` | Native durable ownership and initial submission | Registered Pi Durable background anchor |
| `src/execution/placement.ts` | Persist where a conversation executes | Explicit local/worker placement, distinct from cwd |
| `src/execution/index.ts` | Route an environment request | Pi Durable environment factory |
| `src/execution/worker.ts` | Coordinator adapter to the execution host | `WorkerExecution.environment` and `close` |
| `src/attachments.ts` | Bind one socket to one conversation | Initial attach, then ordinary conversation controls |
| `src/task-extension.ts` | Agent-facing delegation mechanism and policy | `start_task` and coordinator instructions |
| `src/instructions.ts` | Obtain steering from the appropriate filesystem | Coordinator-local global instructions; environment-local project instructions |
| `src/serve.ts` | Compose these systems and own daemon lifetime | Existing serve entry point |

These boundaries do not conceal all dependency types. The environment and conversation transport deliberately use Pi Durable contracts. The existing client and renderers also deliberately use its views and transcript utilities.

## Durable task identity

A user-facing task is a persistent conversation, not one generation or remote process. Its public ID is its conversation ID rendered as a string.

```text
root conversation
  background anchor task
    task conversation
      native generation and tool tasks
```

Task creation commits the anchor, child conversation, agent configuration, execution placement, metadata, and start receipt together. The anchor then durably checkpoints the initial submission step, submits with a stable request ID, and parks on a retirement signal. The signal is an internal lifetime primitive; this slice does not expose task retirement. Completing an answer leaves the anchor and conversation available for follow-ups.

A replay of the same start request returns the existing task. The same request ID with different content is rejected. A crash between creation and initial input is recovered by the anchor; a crash after input admission reuses that submission. This is not an exactly-once guarantee for commands or external effects: tool replay and unknown remote outcomes follow the native primitives' semantics.

An ordinary abort of the root does not reach the background anchor. An abort in the task pane stops the task conversation's current run, not its persistent identity. Closing a client stops only its observation.

## Remote execution

Each task has a stable workspace under `BORT_WORKER_WORK_DIR`, default `/var/tmp/bort-tasks/<conversation-id>`. Placement selects the host; agent cwd selects a directory within that host. Directories are organizational boundaries, not separate security sandboxes.

The worker adapter reads Tailscale's authenticated SSH host keys before resolving an environment. It maintains a dedicated derived known-hosts file and uses pi-env's strict SSH connection. A changed node identity or key set replaces the cached connection. A reset between discovery and connection can fail the operation; the next environment resolution refreshes identity again. Nothing accepts a presented SSH key blindly.

The native coding tools operate through `RemoteExecutionEnv`; their implementations do not change. Environment resolution recreates a missing workspace. It does not retry unknown mutations or silently execute locally when the worker is unavailable. Lost repository contents remain something the task must reconstruct. Automatic pausing is deferred.

`set_working_directory` persists cwd through the selected environment, including after cloning into a subdirectory. The resolved path is memoized so replay cannot resolve a relative path against an already-changed cwd. Project AGENTS.md discovery follows that environment; it never interprets remote paths through coordinator-local filesystem APIs.

## Attachment and user entry points

Clients send an initial `attach` selecting root or a task. The server resolves the task once, then binds all input, abort, configure, compact, reset, continue, and history operations to that conversation.

`bort task <id>` reuses both TUI and plain clients. `/task <work>` bypasses model discretion and calls the same task service as `start_task`. Task creation returns without waiting for worker connectivity or task completion. Rex supplies terminal panes, not task execution transport.

The snapshot advertises protocol version 2. New clients refuse task operations against older daemons rather than silently treating a requested task as the root. Deploying this slice requires rebuilding and restarting the daemon.

## Change map

A major Pi Durable upgrade directs investigation to task ownership/persistence, environment integration, attachment, and the explicitly native client/view consumers. The agent delegation policy should not need to understand changed transaction or anchor APIs.

Replacing bort-worker or moving off hwat directs investigation to infrastructure/bootstrap and `execution/worker.ts`. The task service and client attachment do not need SSH or provisioning knowledge. No general cloud-provider framework is introduced to anticipate that replacement.

## Verification and remaining work

Nine local automated tests passed on bort-worker, with a scripted model rather than production credentials. The validation harnesses are retained locally and are not committed. They cover creation through agent tools and sockets, deduplication, SQLite reopen, abort isolation, follow-ups, detach/reattach, environment placement, native coding tools through a separate pi-env daemon process, and instruction/host-key selection.

The automated native-tool test uses pi-env's local daemon transport on the worker. Separate live acceptance on bort used a temporary database, socket, work directory, and coordinator-local credential copy. It verified native write/edit/read/bash over Tailscale SSH, exit/error output, no coordinator-local task file, direct follow-ups, detach/reattach, live model delegation, distinct task workspaces, and task continuity across an isolated daemon restart. The main conversation answered while a remote command remained running. Killing only the temporary coordinator with SIGKILL produced the native interrupted-tool diagnostic; recovery did not replay the long command. A direct remote read confirmed exactly one launch and no completion file.

Live acceptance was explicitly authorized, removed its credential copy at the end, and retained temporary diagnostics/workspaces. It did not restart the production daemon or reset the worker.

Worker replacement acceptance also passed, with a human running hwat's existing `just bort-worker-reset`. The test staged a marker file inside a nested working directory and left a remote command in flight. Replacement changed the Tailscale node identity; the old command failed without being repeated. The adapter authenticated the replacement and changed its file namespace. Direct remote inspection confirmed the old files were gone. A follow-up in the same task restored the missing working directory and recreated a new file using the marker remembered from the original conversation. No coordinator restart, worker-side service, or infrastructure code change was needed.

The local reset harness observed a human-operated replacement; it contained no provisioning/reset command. Both live checks used isolated state and removed their credential copies on completion. Production deployment remains a separate step.

Attention markers, coordinator-routed follow-ups, task summaries/status inspection beyond the task pane, schedules, multiple workers, and external-effect permissions remain subsequent work per `0005`.
