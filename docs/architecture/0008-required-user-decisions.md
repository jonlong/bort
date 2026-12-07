# 0008: Tasks Asking for a Decision

**Status:** Stub. No production behavior decided yet.

## Context

A task may have useful work left but be unable to continue until the user chooses something. Ending an assistant response with a question does not itself create a durable wait. [0006](0006-task-runtime.md) distinguishes run activity from task completion and records the native parked-tool acceptance test.

## Intent

Let a task explicitly ask for a required decision, park through Pi Durable, report native Rex `blocked` with the appropriate kind/message, and resume with the user's answer. Use native tool parks, signals, and UI details. Do not infer blocking from prose or treat every unresolved choice as a blocker.

The acceptance approval tool and its commands were test-only, not a production decision system.

## To decide

- How the user answers from a task pane or through bort, and how an answer identifies the exact pending decision.
- How cancellation, repeated answers, restart, and more than one pending decision behave.
- When the agent must ask versus continue useful work and leave a non-blocking decision open.

## Neighbors

[0007](0007-coordinator-followups.md) routes ordinary follow-ups. [0009](0009-task-permissions.md) decides which actions require permission. This record concerns asking, waiting, and answering—not granting general authority or declaring the task complete.
