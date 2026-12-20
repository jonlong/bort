# 0014: Bort-owned in-place updates

## Context

0013 established that hwat owns VM lifecycle and Bort owns installing its roles.
This decision extends its source policy: routine Bort updates are explicit
in-place operations, not VM recreation. Recreation unnecessarily replaces
machine and Tailscale identity and requires state handoff. The already-installed
guests have an exact Bort checkout, Git, Node/npm, Supervisor on the coordinator,
and an authenticated coordinator-to-worker SSH boundary.

The owner also talks directly to the coordinator. An update should therefore be
an explicit Bort operation, not a hwat deployment policy, background updater, or
new administration service.

## Decision

The owner-facing interface is:

```text
bort update
bort update --commit <40-hex-commit>
bort update status
```

Only an explicit owner request authorizes the coordinator to run it. The normal
form fetches `origin/main` once and fixes that result as a full commit. The
recovery form accepts only a full commit. The coordinator creates a clean exact
candidate from `/opt/bort/source`, checks the installed Node version, runs
`npm ci` and the normal build, and verifies the role content before changing the
active installation.

Installed role content is addressed through `/opt/bort/current`. Fresh installs
continue to use `deployment/install` and point that link at the bootstrap
checkout. The first update of an older installation migrates its direct files
and executable link behind the same pointer while they still resolve to the old
checkout. The final pointer replacement switches executable code, `AGENTS.md`,
Supervisor configuration, and coordinator scripts together.

The administration entry point is deliberately separate from that pointer.
`bort-update` refers directly to a retained, built checkout and uses that
checkout's deployment code, even when applying an older application release.
Successful updates advance this entry point when the candidate supplies it;
rolling back to a release that predates updates does not remove recovery access.
Existing installations first invoke the updater from a separate retained build,
not by modifying the active bootstrap checkout.

Before switching the coordinator, the updater applies the candidate's exact
commit to the configured execution worker. It uses the existing Tailscale-authenticated SSH
identity and fixed execution-worker configuration; the update command has no
host argument and is not a generic remote updater. The worker fetches that exact
commit in its existing checkout and switches only Bort-owned worker content. It
does not restart the worker, reset the VM, or touch task workspaces.

The shell updater calls a typed deployment entry point, not an execution
capability export. Deployment and task execution share only coordinator-side
worker connection configuration and authenticated identity handling. Deployment
owns role application and inspection; execution owns workspace placement and
Pi environments. Neither needs to import the other's runtime assembly.

The final coordinator handoff runs in a detached session because Supervisor will
stop the Bort process that initiated it. It applies any changed Supervisor
configuration, restarts only the `bort` program, checks that program, and only
then atomically replaces the coordinator receipt. Status and a small log live in
`/var/lib/bort-install`; this is an inspection aid, not a job system. A kernel
file lock stays held across the detached handoff; no PID-based lock reclamation
or unlocked transfer is needed. Status takes a shared lock when idle so its
inspection does not race a new update, and labels in-flight observations as such.

Fetch, checkout, runtime-version, dependency, or build failures occur before the
worker or active coordinator changes, so the active executable, configuration,
and receipt remain unchanged. A coordinator apply failure switches the
coordinator back and attempts to return the worker to the previous receipt
commit. Exit cleanup owns rollback, including failures inside shell helpers and
handled termination signals. Recovery state must outlive Bash function-local
scope. If an interrupted handoff left the active pointer ahead of the receipt,
a subsequent rollback still selects the retained receipt commit.

The two machines cannot form an atomic transaction: interruption during that
rollback can temporarily leave their receipts different. Status distinguishes
a live updater from an interrupted operation and compares both roles' active
commits and receipts. An unreachable worker is unverified, not assumed current.
Applying either exact commit again converges them without deleting workspaces.

## Boundary

hwat remains responsible for VM declarations, foundational packages and runtime,
network identity, credentials, startup, rare rebuilds, and receipt collection for
new machines. A rebuild still resolves current Bort main and invokes the existing
exact-commit installer. Changes such as a new Node version that the running guest
cannot satisfy are rejected by the updater and use that rebuild path.

Bort owns source resolution for an explicitly requested routine update, candidate
preparation, role content, coordinator-to-worker application, its Supervisor
program restart, and guest receipts. There is no webhook, poller, updater daemon,
release database, automatic policy, hwat command, or VM lifecycle operation.

Task agents do not gain update authority. Workers do not install the `bort` CLI,
and shared steering says coordinator self-update requires an explicit owner
request and must not be delegated to a task.

## Verification

Worker typecheck/build and isolated local harnesses cover failed builds, exact
updates, preservation of state and workspaces, first-migration rollback, recovery
to pre-updater code, filesystem failure inside a helper, TERM cleanup, SIGKILL
interruption, retry with a pointer/receipt mismatch, incomplete rollback,
unreachable-worker status, concurrent lock acquisition, and a real `setsid`
handoff retaining the lock after its parent exits. The transport checks use the
built deployment entry point with mocked Tailscale/SSH and verify strict host
checking, the configured target, and argument validation. Harnesses remain local
development artifacts as in 0006; none of these checks update production.
