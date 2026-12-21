# 0015: Update completion means the coordinator can serve chat

## Context

[0014](0014-bort-owned-updates.md) keeps self-update in installed-role
administration, outside tasks and the durable conversation engine. It checks
Supervisor before recording success. Supervisor's `RUNNING` state establishes
process survival, not application readiness: Bort can still be initializing
MCP connections or opening durable state. The same distinction matters when
claiming that rollback recovered the coordinator.

## Decision

Keep the existing local administration command as the chat agent's interface.
Do not introduce an update tool, task, service, or conversation-specific update
protocol. The explicit owner request authorizes deployment; asking an agent to
implement this feature does not. The steering policy is not a security sandbox:
the coordinator already has local administration authority.

Deployment now waits for the ordinary client's initial conversation snapshot
after Supervisor applies a release, before committing its receipt. It also
checks readiness during rollback. This uses the existing client contract rather
than adding a health endpoint or teaching core about releases. Core's only
change is cancellable client attachment, including socket cleanup on failure;
the retry policy and deadline belong to deployment.

The probe observes chat without submitting input, invoking tools, starting a
daemon, or opening another writer on the database. Waiting is bounded so that a
process stuck in startup causes recovery rather than an indefinitely held update
lock. This establishes a usable chat connection, not the health of every provider
or capability. Source consistency in update status remains distinct from live
application health. Neither readiness nor release rollback makes incompatible
database migrations reversible.

The worker also checks its own installed Node runtime before switching role
content. The coordinator's runtime check cannot establish that a separate guest
satisfies the release's runtime contract. Foundational runtime changes remain
infrastructure administration, not something this updater repairs.

## Verification

Typecheck, build, shell syntax, and isolated local harnesses passed. A real
credential-free durable daemon served the readiness probe and preserved its
conversation across restart. Client checks covered cancellation, a server that
accepts but never replies, attachment errors, and a missing socket.

Deployment fixtures used real Git, file locks, detached sessions, and the built
administration entry point, with simulated Supervisor and SSH. They checked a
`RUNNING` process without a snapshot, an unready rollback, worker runtime
mismatch, build failure, first-install migration, pre-updater recovery, state and
workspace preservation, helper failure, TERM cleanup, SIGKILL interruption,
receipt/pointer mismatch recovery, incomplete rollback, unreachable-worker
status, concurrent updates, and lock retention across the detached handoff.
These are local verification artifacts as in 0006 and 0014, not production
acceptance. No live coordinator or worker installation was updated.
