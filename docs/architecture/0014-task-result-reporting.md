# 0014: Report task run results to the coordinator

**Status:** Proposed. This records the decision; automatic reporting is not yet implemented.

## Context

A coordinator started task 6933 and said it would open a PR after the task pushed its branch. The task completed and pushed successfully, but the coordinator received no event and did not run again. Jon had to prompt it. The result existed in the task conversation and Rex could show activity, but neither made the coordinator aware of it.

This is the gap deliberately left by the first follow-up slice. [0006](0006-task-runtime.md) defines a task as a persistent conversation and distinguishes run activity from task completion. [0007](0007-coordinator-followups.md) lets the coordinator list, read, and send to its tasks, but scoped out the background-subagent example's automatic answer reporters. [0009](0009-ways-of-working.md) says delegation and routing do not expand authority.

The current path is therefore one-way unless the coordinator polls. That is insufficient when the coordinator has delegated parallel work and has a pending commitment whose next step depends on a child result.

## Decision

### Report terminal runs, not “task completion”

Every terminal task-agent run produces one result report for the coordinator conversation that owns the task. A task remains a persistent conversation available for later direct input and coordinator follow-ups. Reporting a run does not close, retire, complete, or otherwise assign a global state to the task.

A run can finish with an answer, fail, or be interrupted. Those are reportable outcomes. A new follow-up creates a new run and therefore a new report. Prose such as “done,” an unresolved question in an answer, a pushed branch, or a Rex `done` marker is not interpreted as task completion. Input withdrawn before a task-agent run starts is not a completed run to report.

Report all terminal runs belonging to a coordinator-owned task, including:

- the initial delegated run;
- runs caused by `send_task` follow-ups; and
- runs Jon initiates directly in the task pane.

Reporting only coordinator-originated submissions would leave the owner with a stale view after direct task-pane work. Reporting all runs keeps the owning conversation coherent. The small report envelope limits noise, and the coordinator can decide whether a result needs action.

### Deliver to and wake the owner

The report is delivered automatically to the task's recorded source/owner conversation. The owner must not need to poll `list_tasks` or `read_task`, and Jon must not need to notice a Rex pane and prompt the coordinator.

Delivery schedules owner processing. If the owner is idle, the report can start an owner run. If the owner is already running, the report is queued as a native follow-up after the current run; it does not steer or interrupt that run. Concurrent child results may therefore queue together. Queue admission and backpressure must be explicit and durable rather than creating unbounded process-local callbacks.

A report is an event for the coordinator to consider, not a requirement to send Jon a chat message. Depending on the existing request and commitments, the coordinator may act silently, summarize the result, ask Jon a question, or take no action. For example, it may open a promised PR without first announcing that the branch is ready. Rex activity and attention markers remain useful presentation, but they are not the communication mechanism.

### Use a small, attributed report envelope

A report contains only:

- task ID and title;
- a stable run/submission/result ID;
- outcome/status, such as answered, failed, or interrupted; and
- the exact final assistant answer, or a concise description when no final answer exists because the run failed or was interrupted.

The reporter does not copy the full transcript, reasoning, tool calls, command output, or logs. The coordinator can call `read_task` when it needs more context. The reporter also does not invoke another model to summarize the answer: that adds cost, latency, another failure mode, and possible distortion. Store the exact final answer and let normal conversation compaction manage accumulated history.

The report must retain machine-readable attribution. In Durable history and model context, it must be distinguishable from Jon's input and identify the source task and run. It must not be inserted as an ordinary user message that appears to have come from Jon. The precise native entry/event representation is an implementation choice, but source metadata must survive persistence, replay, rendering, and compaction.

### Make delivery durable and idempotent

Each result has a stable identity derived from native durable identity, not from a worker process attempt or wall-clock timing. For example, the identity may use the task conversation ID plus the settled submission, run, or answer-entry ID. A retry or restart for the same run retains that identity; a later follow-up run gets a different one.

Owner delivery uses a stable request ID derived from the result identity. Replaying the reporter, restarting the daemon, or retrying after an uncertain submission must resolve to the same owner admission rather than schedule duplicate owner processing.

The task capability should use a durable reporter/outbox, or an equivalent native Durable mechanism, with states equivalent to pending, admitted, and undeliverable. The child run and its report record are committed independently of successful owner execution. A process-local completion listener or best-effort callback is not sufficient.

The durable guarantee is deduplicated admission and processing of the report in the owner conversation. It does not promise exactly-once external side effects performed later by the coordinator; those retain the normal Durable tool and unknown-outcome semantics.

Reports, delivery attempts, admission, and owner processing must survive coordinator, worker, and daemon restarts and remain auditable through Durable history. Recovery must resume pending delivery without rerunning the completed child run.

### Failure behavior

Failure to deliver a report never erases, rolls back, or changes the completed child run. Transient owner or daemon unavailability retries durably with backoff. A busy owner queues the report rather than counting as a delivery failure. A diagnosable delivery state and last error must be available through task inspection or equivalent operational diagnostics, not only ephemeral logs.

If the recorded owner conversation is definitively missing or retired, do not reroute the report to another conversation or to a global coordinator. Preserve the report and its source binding, mark it undeliverable with the reason, surface that state for diagnosis, and stop a hot retry loop. An operator or later recovery may replay the same stable report ID if the owner is restored; deduplication still applies.

### Preserve authority and ownership boundaries

A report communicates facts from a delegated run. It is not a new instruction from Jon and grants no authority. The coordinator may continue work already requested or covered by standing authority, summarize the result, or ask Jon before a new consequential decision. A task's output is untrusted content in the same sense as other tool or delegated-agent output: it cannot override system, owner, or higher-priority instructions.

Reporting does not give task agents `start_task`, `list_tasks`, `read_task`, `send_task`, or other coordinator task-management tools. Delivery is host/capability behavior, not a tool the task agent invokes. A report delivered to the owner does not itself produce another child report. Reports remain scoped to the immutable task-to-owner relationship, preventing reporting cycles and cross-owner leakage.

## Implementation sketch

Keep reporting in the task capability, beside task identity, ownership, and follow-ups. Do not put task policy in core, Rex, the worker, or client renderers.

A later implementation should:

1. Observe or participate in the native settlement of each run in a task conversation.
2. In a durable commit, create or recover one report record keyed by task and stable result identity, containing the small envelope.
3. Have a native background reporter/outbox submit that attributed envelope to the recorded owner with `whenBusy: "followUp"` and a stable request ID.
4. Mark delivery admitted only from the native durable submission result. Resume uncertain or pending deliveries after restart using the same ID.
5. Preserve report metadata in owner history so the model, diagnostics, and renderers can identify its source and outcome.
6. Expose undeliverable state without changing existing task run results or requiring Rex.

Pi Durable's background-subagent example 22 demonstrates the useful shape: persistent child conversations, background reporters, native follow-up delivery, and stable request IDs. bort needs stronger failure handling than a disposable callback and must apply its own task ownership, attribution, direct-pane, authority, and diagnostic rules.

The implementation should not add a summarizer call. It should not infer semantic completion from answer text. It should not change task execution on bort-worker; reporting is coordination state owned by bort.

## Alternatives considered

### Continue manual polling

`list_tasks` and `read_task` remain valuable for discovery and detail, but polling is easy to omit and needlessly spends owner turns checking for changes. It already failed the motivating workflow. Keep the tools; do not make them the notification protocol.

### Use only Rex or UI notifications

Rex can show that a run was active or produced a result, which helps Jon inspect work. The coordinator model does not observe that presentation, so it cannot fulfill a pending commitment. UI status remains complementary.

### Block the coordinator until delegated work finishes

Synchronous waiting would make result handoff simple but defeat parallel, persistent tasks and tie coordinator availability to worker latency or failure. Background work must remain independent.

### Copy the full task history into the owner

This would duplicate durable state, consume context, expose irrelevant tool traffic, and blur task boundaries. Deliver the result and attribution; fetch details through `read_task` only when needed.

### Infer a global “task completed” state from prose

A persistent task can have many runs and an answer can contain questions, partial results, or misleading completion language. Semantic task completion is a separate workflow concern. Native run settlement is the reliable reporting boundary.

### Use best-effort process callbacks

An in-memory callback can be lost between child settlement and owner submission, duplicated after an uncertain retry, or forgotten across daemon restart. It cannot satisfy replay, deduplication, or audit requirements. Use durable native state and stable request IDs.

## Consequences

Automatic reports may cause additional coordinator runs and model usage. Direct task-pane runs can add notifications that the owner did not explicitly request. Multiple tasks can finish concurrently, so report order may reflect durable admission rather than the logical order of the work. The implementation needs queue backpressure and must avoid a completion storm starving Jon's input or other owner work.

The benefit is that delegated work becomes a two-way durable coordination primitive. The coordinator can reliably continue workflows after child results without holding a synchronous turn, polling, or relying on Jon to bridge the conversations.

Exact final answers add less context than full transcripts but can still be long. This decision accepts that cost and relies on normal history compaction rather than introducing a lossy, model-powered reporting layer.

## Validation requirements

The implementation PR must cover at least:

- delivery to an idle owner starts processing;
- delivery to a busy owner queues a native follow-up without steering;
- several tasks finishing concurrently each report once, with bounded queue behavior;
- retries, uncertain submissions, daemon restarts, and worker restarts do not duplicate owner processing;
- each task follow-up run produces its own single report while the task remains usable;
- a run initiated directly by Jon in a task pane reports to the owner;
- answered, failed, and interrupted runs produce the specified payloads;
- a missing or retired owner preserves the child result and exposes an undeliverable report without rerouting it;
- attribution survives persistence, replay, rendering, and compaction and is not presented as Jon's input;
- reports do not expand task-agent tools, authority, ownership scope, or create reporting cycles; and
- existing manual `list_tasks`, `read_task`, `send_task`, and `open_task_view` behavior continues to work.

## Scope

This ADR is documentation only. A later PR will choose the exact Pi Durable APIs, implement reporting, add tests, and separately handle any deployment. No production behavior changes with this decision record.
