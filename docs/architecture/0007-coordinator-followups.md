# 0007: Following Up Through bort

**Status:** Draft. Requirements below come from 0005; the first-slice proposal is not yet decided.

## Context

Tasks already have persistent conversations, worker workspaces, direct input through `bort task <id>`, and Rex views. The missing path is telling the coordinator “also do this in that task” without opening its pane or starting a replacement task.

[0005](0005-tasks.md) says follow-ups continue the same task, either from its pane or through bort, and bort asks when it cannot identify the target. [0006](0006-task-runtime.md) supplies the native conversation and capability boundaries.

## Already agreed

- Continue the existing task conversation, context, and workspace.
- The main conversation stays usable while task work continues.
- A user may identify a task by ID or describe the work. If bort cannot tell which task they mean, it asks rather than silently choosing one or starting another.
- Direct task-pane input remains available. Going through bort does not create a different kind of task or queue.
- Run activity, task completion, and open decisions remain distinct.

## Proposed first slice

Give the coordinator two small task-capability operations: discover its existing tasks and send a message to one explicit task ID. Tool names are still to be chosen.

The model resolves conversational references using its context and the returned task identities/titles. The send operation validates the target; it does not perform fuzzy matching itself. An unknown or invalid ID is an error, not permission to create a new task. Initially, discovery and routing cover tasks started from this coordinator conversation, not a system-wide search.

For example:

- “Tell the greeting task to support Spanish too.” → identify that existing task and send the request.
- “Use pnpm instead of npm in task 42.” → send to task 42 with the agreed busy-input behavior.
- Two greeting tasks with no clear target → ask which one before sending anything.

Report what was admitted: “Queued that for the greeting task” or “Sent a steering instruction to task 42.” Do not claim the work has started or finished merely because admission succeeded. Do not wait for the task's answer before returning control to the main conversation.

## Native machinery and ownership

Pi Durable already supplies conversation submission, the inbox, `whenBusy: "steer" | "followUp"`, and conversation-scoped request-ID deduplication. Reuse those. A steer is delivered after the current tool round; it does not interrupt a running command. A follow-up starts the next run after the current run answers. Either can start work in an idle conversation.

Task lookup and routing belong behind the public `tasks/` interface. Existing creation receipts and task metadata already associate tasks with their source conversation; do not add a competing task registry merely for discovery. Native submission owns delivery and persistence. Use a stable request ID for replay-safe tool calls so retrying a send does not duplicate the message.

The bundle wires registrations. Core, the socket protocol, the client, Rex, and worker placement should not need follow-up-specific behavior. Sending a message should not create or replace a Rex view.

Durable's background-subagent example 22 demonstrates native steering, follow-ups, and result reporting. Its automatic reporter tasks solve a larger problem than this slice: do not adopt them just to send a message.

## Decisions to make

1. **Busy-input default.** Queue after the current run, steer at its next tool boundary, or have bort choose from the user's wording? Both native modes are useful; we need a predictable rule. Proposal: additive work defaults to a follow-up, while an explicit correction uses a steer. Neither means immediate command cancellation.
2. **Enough information to identify a task.** IDs and titles are the starting point. Do we also need the original request or a recent response when titles are ambiguous? Add only what real routing examples require.

## Separate work

- Answering a required parked decision belongs to [0008](0008-required-user-decisions.md). Accepting a follow-up is not the same as delivering that decision's signal.
- Permission for pushes, merges, deletion, or deployment belongs to [0009](0009-task-permissions.md). Routing a request is not additional authorization.
- Automatic results posted into the coordinator, a global task dashboard, schedules, and task retirement are outside this first slice.

## What would establish the slice works?

Route an explicit ID and a clear descriptive reference; ask on ambiguity without sending; reject an invalid target; continue an idle task; exercise both native busy-input modes; retry/reopen without duplicate input; and confirm direct-pane input and coordinator responsiveness still work. No new conversation, workspace, or Rex window should appear merely because a follow-up was sent.
