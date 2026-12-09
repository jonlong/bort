# 0007: Following Up Through bort

**Status:** Implemented in PR #14; deployed with approval on 2026-12-09.

## Context

“Tell the login task to use the other approach” should continue that task, not start another one. The model can interpret the request; it needs access to tasks and their conversations.

Pi Durable already provides conversation lookup, history, input submission, steering, follow-ups, and request-ID deduplication. bort already stores task identities and their source conversations. The missing piece is exposing those operations to the coordinator model: currently its only task tool is `start_task`.

## Approach

Follow Durable's [background-subagent example 22](https://github.com/earendil-works/pi/blob/main/packages/durable/test/examples/22-subagent-background.ts): a small model-facing interface backed by native conversations. Let the model find existing tasks, read their history when needed, and submit a message to an exact task ID. Reuse our task records rather than adding a registry.

Expose native `steer` and `followUp` modes with clear descriptions. The model chooses from the conversation; we do not need a routing engine or additional reasoning instructions unless actual use demonstrates a need. A steer reaches the next tool boundary, not the middle of a running command. Native submission admits the message without waiting for the task's answer; stable request IDs prevent replay from duplicating it.

Keep this behind the public `tasks/` interface. No follow-up-specific changes should be needed in core, transport, clients, Rex, or worker placement. The existing conversation, context, workspace, and view remain in place. Tool names and whether to use actions or separate tools are implementation choices.

`/task <work>` still explicitly starts a new task. Follow-ups go through natural conversation with bort or direct input in the task pane; no send/steer slash commands are needed.

## Scope

Start with tasks belonging to the coordinator conversation. Example 22 also includes automatic answer reporters; those are not necessary just to submit a follow-up. History can use native paged reads, not another history store.

Higher-level ways of working and their authority are explored in [0009](0009-ways-of-working.md). An ordinary follow-up is neither an answer to a parked signal nor additional authorization. No separate required-decision feature is planned without a demonstrated need.

## Implementation

Three tools provide the connection: `list_tasks` returns the coordinator's existing tasks, original requests, and native busy state; `read_task` returns native paged history; `send_task` admits input with an explicit native `whenBusy` mode and a stable tool-call request ID. Lookup and send validate the task's source conversation. New task agents omit these coordinator tools along with `start_task`. There are no new prompt instructions, slash commands, registries, status channels, or reporter tasks.

“Pull up the login task” or “let me inspect it” means opening its Rex view, not merely returning history. `open_task_view` belongs to tasks, validates the task there, and constructs its CLI command and environment. It calls a supplied view opener with a key, title, command, environment, and whether to show the view. Rex implements that small view contract using native APIs to reuse a live viewer or recreate a closed viewer/group; it has no task lookup, model tools, or task command construction. It requests `session.select` in the unique connected app. A refusal or ambiguous app is reported separately from successful view creation; no preferences are changed. Opening sends no task input and does not create a new task. Automatic task creation still does not steal focus.

## Validation

Worker typecheck/build and 24 local tests passed, including source scoping, history paging, both native busy-input modes, and duplicate submission prevention across reopen. Baseline client/direct-input and ownership tests still pass. Notifications count confirmed that follow-ups did not create another task view. Tests remain uncommitted. The task-view boundary was also exercised with a substitute view host. Temporary removal checks deleted Rex and changed only the bundle entry, or deleted tasks and changed only bundle entry/config; both remaining applications built.

Isolated live checks with real Copilot Sonnet 5.5 and Opus 5.5 both found a task by description, read details available only in its conversation, and submitted a follow-up that caused real worker file write/read. Both asked for clarification between two identically titled report tasks without sending to either. Both chose `steer` for an explicit correction. No additional routing instructions were supplied. Live checks used isolated state and private credential copies, cleaned up afterward; production was not changed. In the interactive review, closing all task views exposed a missing open operation; the added Rex tool recreated the deleted group, displayed the existing login task in the connected app, and reused the same viewer on a repeated request without changing task history. Adapter tests also cover closed-window/group recreation, saved bindings across reopen, and refusing blind retries after uncertain creation.
