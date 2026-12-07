# 0008: Native Pi ownership audit

## Scope and basis

Audit of PR #11 and the surrounding runtime, capability, client, and UI boundaries. Findings below describe the starting implementation; the correction status is recorded at the end. This is not deployment approval.

Checked bort's installed 1.8.0 public declarations and implementation, plus Pi source pinned at `00ba0b04dd87c8b7b7db5b7c0434d327ff8f9c88`: Durable README, relevant normative spec sections, conversation-view source, background-subagent, view/registry, signal/question/park examples, and TUI terminal/status implementation. The normative spec was read selectively, not exhaustively. Upstream examples are evidence of patterns; installed APIs remain the implementation constraint.

## Ownership

| Responsibility | Owner | What bort must supply |
| --- | --- | --- |
| Conversations, entries, inbox, agent configuration, compaction, usage | Pi Durable | Agent choices, conversation selection, controls and display |
| Task graph, background ownership, checkpoints, recovery | Pi Durable | Persistent task-conversation policy and workspace placement |
| Parked tools and durable answers | Pi Durable signals/tool tasks | Question wording, which input answers which question, sender validation |
| Transcript windows, deltas, paging and merge | Durable watches and ConversationTranscript | Unix-socket framing and UI subscriptions |
| Ordinary activity | Native `pi.live` state | A small host mapping to working/idle/error; no competing lifecycle state |
| Waiting on the user | Task question capability | Semantic blocked/question override; sleeping alone does not mean user attention |
| Terminal status protocol | pi-tui ProcessTerminal | Call `setProgramStatus`; do not own encoding, detection or cleanup |
| Rex windows/group and retained bindings | Rex adapter | Exact ownership IDs, labels, best-effort external calls and uncertain-outcome policy |
| Worker filesystem/process execution | pi-env remote environment | Authenticated connection and placement choices, not a worker task engine |

## Certain correction: terminal reporting

Installed `@earendil-works/pi-tui` exports `ProgramStatus` and `formatProgramStatus`; `ProcessTerminal.setProgramStatus()` owns support negotiation, pre-start/latest-status reporting, reply filtering, control-character replacement, UTF-8 bounds and stop cleanup.

Remove bort's parallel status type, OSC encoder, raw status writes and explicit clear sequence. Use the native type across the host contract and wire protocol, and the native terminal method in the TUI. Retain only UI-specific presentation. Native `replaceControlCharacters` can sanitize on-screen labels without retaining a protocol sanitizer.

Native status has no title field. Task titles belong to the Rex window label. Removing the title field also removes the task metadata lookup on every conversation update.

The coding-agent's internal ProgramStatusReporter belongs to its AgentSession interactive host. Importing it, or switching to that host, is not appropriate for Durable's conversation lifecycle.

## Activity placement

PR #11's task module maps ordinary run/compaction/failure state for every conversation, including the coordinator. This is misplaced knowledge, even though it uses native state rather than a second state machine.

Core should supply the ordinary native-live mapping, including when no capability is installed. The extension status callback should supply capability meaning only: a real parked question means blocked/question. An absent override falls back to ordinary activity. The renderer remains ignorant of task tool names and records.

Keep status transport as a small host adapter. Durable's conversation view mounts only Agent, Live, Inbox, Provider and Usage documents, not arbitrary capability documents. Spec §7.2 explicitly treats current UI status as document state, not a public semantic event channel. Do not introduce a parallel event history or generic capability-document transport for this slice.

## Questions

The tool's signal read, details and native park are appropriate. Durable owns persistence, waking and immutable tool results; the host owns normal-input routing. Early signals are native, so there is no need to wait for a task to become sleeping once its task ID exists.

Use native `callers: ["model"]` to enforce the existing instruction that ask_user be called directly, rather than allowing a parent tool to await it in memory. Native live slots legitimately lack a task ID while pending, so immediate typing before task creation is a real attachment race, not evidence of a missing signal primitive. Replace or justify the bounded polling against native observation; do not add another question scheduler.

The current input hook ignores the input request ID. Native duplicate signal handling protects one signal key only: once the tool settles, a retried answer can fall through to ordinary submission. Route retries durably at the capability boundary, using native transactions/signals and a small request receipt rather than inventing another answer log. Check that concurrent answers and changing questions cannot silently target a different question.

Answers already persist in the signal and tool result. Separate user bubbles and broader follow-up routing remain deferred.

## Rex effects

The adapter's saved host/session/window/block IDs, serialized requests and intent-before-effect/receipt-after-effect structure are meaningful. Native Durable task phases do not make an external service exactly-once: spec §5.2 still requires safe retries, external-handle polling or interruption after an uncertain effect.

Do not blindly replace these safeguards with automatic task replay. The current best-effort policy deliberately does not recover a missing view automatically after every crash; task work and manual attachment remain usable. Durable scheduling would be warranted only if persistent automatic view delivery becomes a requirement.

Rex should declare its own narrow input contract (`id`, `title`) instead of importing TaskInfo from tasks. The bundle connects compatible interfaces; removing tasks should not require rewriting the remaining Rex module.

UI failures are logged rather than failing task creation, but the service currently awaits the serialized Rex notification after its task transaction. This can delay the command/tool receipt even though the task has already started. Keep that distinction explicit; background delivery is a separate lifetime decision, not an excuse for unowned promises.

## Why not replace the host with Chord objects?

Durable examples 36 and 37 show shared-store atomic composition, followed views, contributed registries and host-managed failure/retry. They are useful when an application needs those responsibilities. They do not remove terminal rendering, socket interaction, task policy or external Rex reconciliation.

bort currently has one writer, one native capability bundle and a small Unix-socket client seam. Retain that host unless a concrete need justifies the additional architecture. Do not build plugin discovery, a second registry, a generic document transport or a reconnect framework merely because examples offer them.

## Correction and validation

1. Replace duplicated terminal reporting with installed pi-tui APIs.
2. Put ordinary activity in core; keep question meaning in tasks and labels in Rex.
3. Enforce native question caller restrictions and protect reply routing retries.
4. Remove Rex's task-type dependency without removing its external-effect safeguards.
5. Validate typecheck/build and local tests on bort-worker, including capability removal, ordinary status without capabilities, terminal support/cleanup, question races/retries and uncertain Rex outcomes.

Local tests are validation artifacts and will not be committed. No production restart or deployment is authorized by this audit.

## Correction status

The terminal duplicate has been removed. Native ProgramStatus crosses the client contract; the TUI calls its ProcessTerminal. `core/activity.ts` maps ordinary `pi.live` activity without capability metadata. Tasks supplies only the parked-question override. Rex accepts an `id`/`title` interface without importing tasks.

Questions now enforce direct model callers. A native LiveDoc watch replaces polling while the same pending call acquires a task ID. Signal delivery and a request receipt (content digest only) commit together. Repeated request IDs remain replies after completion and reopen; changed content and different concurrent answers are rejected. Retries of prior ordinary submissions continue through native admission.

Worker typecheck/build and 26 local tests passed. Added coverage includes ordinary status without capabilities, non-user parked work, native pre-start terminal reporting/stop cleanup/disable override, SQLite reopen of reply receipts, old replies during a new question, and concurrent answers. Rex uncertain-creation/reuse checks still pass. A temporary worker copy removed tasks and changed only bundle index/config wiring; typecheck/build and CLI help succeeded with core, coordinator, execution and Rex remaining. It used no production state.

Actual Rex terminal support negotiation and the early-pending-question race still merit an isolated live check. Existing best-effort Rex delivery and its awaited notification remain deliberate limits, not persistent automatic delivery. No deployment or production restart has occurred.
