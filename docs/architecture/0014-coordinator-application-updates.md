# 0014: Owner-requested coordinator application updates

## Context

The owner should be able to ask the running coordinator to update itself without
recreating its machine. [0013](0013-deployment-boundary.md) already gives Bort
ownership of installed role behavior and hwat ownership of the machine. Its
source-selection policy described installation, but did not provide this
operation.

hwat continues to select current Bort main for installation or rebuild. An
explicit owner request also authorizes the installed coordinator to select
current main for an application update. Neither happens merely because main
moves. Implementing or reviewing update support does not authorize deployment.

## One source home for deployment

Deployment is organized by installed role, not implementation language. The
coordinator's scripts and TypeScript cooperate in one update lifecycle, including
the lock handoff, so they belong together. Keeping TypeScript under `src/` would
avoid build changes but make that responsibility harder to locate and follow.
We accept the one-time build-path changes instead; the compiler layout follows
the responsibility, while the public `deployment/install` contract stays intact.

Putting this code together does not combine the application and administration
lifetimes. Their separation is expressed by the installed entry points and
release references, not by splitting the source across two deployment directories.

## Two lifetimes within the coordinator installation

The application and its installed environment have different lifetimes. The
application owns conversations and capabilities. Installed administration owns
preparing and selecting application code, stopping and starting the process,
and recovering if the selected application does not work.

Administration must remain usable when the application is broken. The installer
therefore retains its checkout as the administration implementation; application
updates do not replace it. The small installed `bort-update` command is also
usable without the application CLI or daemon. The receipt distinguishes the
application source commit from the deployment commit that established its
environment. No separate updater service or durable job engine is introduced.

This first slice updates application code and its packaged steering, not Node,
packages, Supervisor configuration, or deployment machinery. A candidate whose
installed requirements differ is refused and needs installation through hwat.
The comparison is deliberately conservative, including the shared bootstrap and
installer: it can refuse changes that would in fact be compatible. We prefer a
visible refusal over guessing how to mutate the environment of a running agent.
There is no compatibility-version scheme or fallback to a silently older release.

State-directory selection remains in core's existing configuration. The installer
uses it for packaged steering; the daemon and update command use the same
`BORT_STATE_DIR` setting, with deployment receiving the configured state and socket
paths rather than choosing its own. Supervisor does not override the setting.

The bootstrap checkout must have a reachable `origin` containing `main`, and
must be retained with its build and dependencies. It defines the source to trust;
the updater does not accept repository URLs or arbitrary commands from chat.
Build scripts from that source execute locally with administration privileges.
Preparation is separation from active code, not a security sandbox.

## Chat and runtime boundaries

The shared `AGENTS.md` supplies this operation's instructions through the existing
instruction loader, explicitly restricting deployment to the main coordinator.
The coordinator uses the ordinary local shell tool and application CLI. Explicit
self-administration is a narrow exception to delegating risky coding work. Tasks
never acquire coordinator deployment authority. This is an authority policy, not
a new sandbox or a general approval framework; it needs no separate capability
module or prompt-section registration.

The update runs outside the process it stops. A kernel lock is inherited through
that handoff and by subprocesses, so neither the initiating tool's exit nor an
interrupted runner permits a concurrent mutation while its command still runs.
An atomic intent/result record is for administration and recovery, not another
conversation or task lifecycle. Interrupted operations require explicit recovery;
they are not automatically retried at boot or by a model.

Completion means the replacement can serve an ordinary chat attachment, not just
that Supervisor reports a running process. The bounded probe uses the existing
client and sends no work. No update protocol, database writer, model call, or
health endpoint is added to core. Clients still detach when the daemon stops;
the owner reattaches normally. Automatic reattachment or a proactive completion
message is not promised by this slice.

## Failure and state

Preparation and the existing online state backup precede stopping the application.
Activation switches one application pointer; the installed service configuration
and administration stay fixed. Only the Bort program is stopped, not Rex or the
VM. Startup failure attempts to restore the previous application and verifies
chat there too. A failure of that recovery is reported as such.

A code rollback is not a state rollback. A new application may already have
migrated durable state, resumed tasks, or caused external effects before its
readiness check. The updater never restores the backup automatically, which could
silently erase work. Incompatible migrations still need an explicit recovery
plan; a failed rollback can require host access and a deliberate state restore.
The pre-activation archive and retained releases support that recovery.

## Why the worker is absent

The worker supplies remote execution, not the coordinator application. Sharing a
repository does not require matching source commits. This operation does not
connect to, update, reset, or inspect the worker. A change to the execution
contract or worker facilities needs its own coordinated deployment; it should
not turn every application update into a two-machine transaction.

## Verification

Committed tests exercise the administration interfaces with real Git checkouts,
filesystem pointers, and kernel locks, with builds and Supervisor actions stubbed
where they would modify an installation. They cover preparation failures,
requirement changes, readiness failure, recovery failure, interrupted activation,
lost active code, explicit rollback, worker-role rejection, concurrent starts,
installation into a configured state directory, administration status with a
missing application, and lock retention after the launcher and runner exit.
Separate tests exercise the real client probe and backup against an isolated
credential-free durable daemon using a non-default state directory, including
conversation continuity across restart. These tests do not replace owner-authorized
acceptance on an installed coordinator.
