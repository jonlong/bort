# 0009: Ways of Working

**Status:** Draft. The responsibility is identified; workflows, packaging, and permission rules are not decided.

## Context

[0005](0005-tasks.md) raised what tasks may do without asking: resetting a worker does not undo a push, merge, deletion, or deployment. Before designing approval machinery, we need to understand what carrying out a request should mean.

The discussion points toward playbooks: identify the kind of work and choose an appropriate way of doing it. An investigation, a bug fix, and shipping a change have different methods, evidence, and stopping points, even when they use many of the same tools.

## Inspiration

[pstack](https://github.com/cursor/plugins/tree/main/pstack) provides a useful broad pattern. Once its mode is invoked, the model matches the request to a playbook, reads its steps, and uses supporting skills and tools as needed. This is model-driven selection, not a deterministic classification engine.

Its investigation playbook is read-only and produces an explanation or recommendation. Its bug-fix playbook reproduces, establishes the cause, fixes, verifies, and prepares a PR. Shipping is a separate workflow. These are examples of meaningful differences between ways of working, not a proposed catalog or adopted policy for bort.

Borrow that separation, not pstack's model panels, mandatory delegation, extensive verification machinery, or full playbook catalog.

## Responsibility and boundary

This belongs above bort's machinery, in a higher-level workflow capability:

- Core runs and observes native conversations.
- Tasks provides delegation, discovery, history, follow-ups, and inspection.
- Execution and Rex provide execution environments and views.
- The workflow capability recognizes the work and supplies its approach and supporting practices.

Tasks should not know the bug-fix playbook; Rex should not know whether review passed. The workflow capability uses their small interfaces. It should be understandable independently, and bort should remain useful without its particular ways of working.

A playbook describes how to approach work. Skills can supply reusable practices within it; deterministic tools can carry out precise operations. We have not chosen how much belongs in each. This expresses our ways of working, not extra instructions to compensate for presumed weaknesses in model reasoning.

Whether this is another module in the existing capability bundle or a separately installed native Pi extension remains open. Use Pi's existing extension mechanism where appropriate; no new framework, playbook runner, or plugin loader is implied.

## Authority remains a question

A workflow's intended stopping point helps describe what the user requested: investigate, prepare a change for review, or ship it. Selecting a playbook does not itself grant permission for every action it contains.

We still need to decide what is included in a request or standing permission, what requires an explicit instruction, and what merits enforcement. No permission matrix or approval system is decided here. Worker placement limits damage to the coordinator; it does not authorize changes elsewhere. [0007](0007-coordinator-followups.md) routes requests to existing tasks without expanding their authority.

## To explore

- Which familiar ways of working do we actually want bort to follow?
- What distinguishes each one's method, evidence, and stopping point?
- What needs a playbook, a supporting skill, a precise tool, or no additional machinery at all?

Start from the work and the desired experience. Do not turn the draft into a workflow platform or enforcement system before those needs are understood.
