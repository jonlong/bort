# 0009: What Tasks May Do Without Asking

**Status:** Stub. Permission policy is not decided here yet.

## Context

[0005](0005-tasks.md) pins this question: resetting the worker does not undo a push, merge, deleted branch, or deployment. Worker placement limits damage to the coordinator; it does not grant permission to change systems elsewhere.

## Intent

Decide what tasks may do on their own and what requires user approval. Use concrete actions and understandable boundaries, not a blanket claim that disposable execution makes everything safe.

## To decide

- Which actions require approval: for example pushing a branch, merging a PR, deleting remote resources, or deploying.
- What an approval authorizes, how long it applies, and what changes require asking again.
- Where the rule is enforced and what can realistically be enforced through the existing tools.

## Neighbors

[0007](0007-coordinator-followups.md) carries user requests to an existing task; this does not automatically authorize unrelated actions. If an action requires approval, how that approval is obtained must be considered with the permission rule, not assumed from a separate decision feature. No new enforcement system is approved by this stub.
