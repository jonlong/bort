# 0007: Following Up Through bort

**Status:** Draft.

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

Required parked decisions belong to [0008](0008-required-user-decisions.md); action permissions belong to [0009](0009-task-permissions.md). An ordinary follow-up is neither a decision signal nor additional authorization.

## Validation

Try real conversational follow-ups with our models before adding guidance: references to existing work, information found only in task history, corrections, additive requests, and ambiguous targets. Verify native busy-input behavior and retry/reopen without duplicate messages. A follow-up must not create another task or view, and the coordinator must remain usable.
