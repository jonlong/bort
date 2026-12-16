# 0011: Supervised coordinator daemon

## Context

0004 made the daemon start on demand: a client that finds no live socket spawns
a detached `bort serve`. It deferred unattended boot-time startup "until
unattended background triggers are introduced." Tasks, follow-ups, and MCP now
do work without anyone attached, and nothing started the daemon at VM boot or
restarted it after it exited unless a client happened to connect.

## Decision

The coordinator machine runs Supervisor as its foreground workload. Supervisor
starts Rex and `bort serve` at boot without a client, restarts either if it
exits, and stops bort before Rex on shutdown (30 seconds for the harness to
close; 45 for the machine). This replaces 0004's on-demand-only startup on the
coordinator. Standalone installs keep it.

## Boundary

Supervisor is machine knowledge. Its configuration and a small controller,
`/usr/local/sbin/bort-service start|stop|restart`, live in
`machines/coordinator.smolfile`. bort's core knows only the optional
`BORT_SERVICE_CONTROLLER` executable: when set, `bort` (auto-start),
`bort stop`, and `bort restart` call it instead of spawning or signalling a
daemon themselves. Without it, behavior is 0004's. Replacing Supervisor changes
the Smolfile, not bort.

We use Supervisor rather than a hand-written restart loop. Rex moves under it
because the machine has a single foreground process.

## One daemon per state directory

0001 describes Pi Durable as a single-writer engine. `bort serve` opens the
database and resumes durable work before it claims the socket, so a second
daemon on the same state directory would run tasks beside the first and then
take over its socket. `bort serve` now refuses to start while the state
directory's socket answers. This holds however the second daemon was started:
by hand, by a client beside the supervised one, or by a restart race. A crashed
daemon's socket does not answer, so Supervisor's restart proceeds. Two daemons
starting at the same instant could both pass the check; a lock held for the
daemon's lifetime would close that, and is not added until needed.

## Rollout

Existing VMs do not get this by pulling the repo. The Smolfile's first-start
provisioning applies only through a state-preserving recreation, after hwat's
pinned bort input includes it. Merging changes nothing on a running coordinator.

## Verification

Local, uncommitted harnesses on the worker, per 0006. An earlier pass used the
machine's actual Supervisor configuration and controller with isolated paths and
a harmless Rex stand-in. It covered:

- boot without clients
- daemon-crash recovery
- stop and restart
- concurrent managed-client startup
- service shutdown and start with storage preserved

The single-daemon guard was checked with standalone and supervised daemons. A
real VM reboot and recreation remains an acceptance check. Run it deliberately
once, so the first real run is not during a disaster recovery.
