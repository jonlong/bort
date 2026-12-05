# 0005: Tasks on the Worker

## Context

`0001`–`0004` gave us one durable conversation on the `bort` VM. Next is the idea borrowed from [Beep Boop](https://github.com/jessfraz/beep-boop): the coordinator hands a piece of work to another machine.

Our setup differs from Beep Boop's in a way that keeps this small. Her execution hosts are machines she works on (a laptop running agents with her own files and logins), so each runs her daemon and dials in to the coordinator. For us the laptop is only a screen. All work happens in VMs on `hwat`: `bort`, which is expensive to replace (state, logins, a manual Tailscale step), and `bort-worker`, which is cheap to replace (one command, no state worth keeping).

This record captures the behaviour we want from tasks, and the one mechanical decision already settled and tested: how `bort` reaches the worker. It covers tasks the user asks for by hand. Tasks started by schedules or incoming events come later.

## Principles

- **Risk decides where work happens.** Replacing the worker is cheap; replacing `bort` is not.
- **Existing primitives over our own.** Pi Durable for conversations and tasks, `@earendil-works/pi-env` for remote execution, Tailscale SSH for the connection, Rex for panes.
- **Thinking on `bort`, hands on the worker.** A task's conversation, model calls, and logins stay in `bort serve` and its database. Only its commands and file edits run on the worker.
- **Deal with problems when we hit them.** No design for failures we have not seen yet.

## Behaviour

### When a task is created

- **bort decides.** There is no requirement to ask for a task explicitly. Most conversation never creates one: questions, planning, checking on or steering existing tasks.
- **The rule is about risk.** If something could break the machine it runs on, or brings outside code onto it, it happens in a task on the worker. That includes cloning a repository, installing dependencies, and running a project's scripts or tests, even when the goal is only to read.
- **`gh` is a primary tool for bort itself.** Reading from GitHub through `gh` is always fine on `bort`. The moment bort would rather clone the repository, it is over the line and starts a task.
- **Told, not enforced.** The rule lives in bort's instructions. bort keeps all its tools; removing them was tried before and was too painful.
- **`/task <thing>` forces a task** when the user already knows.
- **bort just starts it** and says so in a line. It does not ask first.

### While a task runs

- **The main conversation stays usable.**
- **Watching and jumping in:** `bort task <id>` in another Rex pane shows the task's own conversation live, and the user can type to it directly. Several tasks means several panes. A picker inside the TUI may come later.
- **Several tasks run at once** on the same worker, each in its own directory. They share a machine and can affect each other; we accept that.

### Getting the user's attention

- **A task knows why it exists:** the user asked for it, or (later) something else started it.
- **The task decides whether to flag the user,** using that. Asked for directly: say when it is done or stuck. Started on its own: only for something the user needs to know or decide.
- **The flag is minimal:** a status marker, not bort speaking. Its exact form is decided when we build it.
- **A task that finishes quietly still leaves its state and summary,** so the user can always ask how it went.
- **Later:** a view of all tasks at a glance. The marker is a first step toward it.

### After a task is done

- **Follow-ups go to the same task.** It is picked back up with its context, like replying in an old thread. A task is idle, not closed.
- **Follow-ups can be given either way:** typed in the task's pane, or told to bort, which passes them to the right task and asks if it cannot tell which.
- **Worker resets are rare.** The worker is disposable when needed, but it is not torn down after every task. A task whose files are gone clones again and carries on.

## Reaching the worker (settled and tested)

- **`pi-env` over Tailscale SSH.** `bort` connects to `root@bort-worker`; `pi-env` uploads its own small daemon and runs commands and file operations through it. Nothing of ours is installed on the worker.
- **Host keys come from Tailscale.** `tailscale status --json` publishes the worker's SSH host keys, so `bort` trusts those and never accepts a key blindly. A reset worker has new keys and a new node ID; reading them again before connecting handles both, and the changed node ID tells `bort` the machine was replaced.
- **Commands run in a login shell.** An SSH session does not inherit the VM's own environment, which carries the CA bundle paths and credential placeholders that `git`, `gh`, and `npm` need behind the VM's network proxy. Providing them to login shells on the worker is `hwat`'s job, since it owns how the VM is set up; `bort` only starts the `pi-env` daemon through a login shell.
- **Tested from the `bort` VM:** commands with exit codes and separate output streams, file write and read, a wrong stored key refused and then replaced from Tailscale. Not yet tested: a real reset while connected, and Pi Durable's own `read`/`edit`/`bash` tools running through it.
- **Needs:** Tailscale SSH enabled on the worker and a tailnet rule letting `tag:bort` SSH to `tag:bort-worker` as `root` (both live), an SSH client on `bort`, and Pi packages at 1.8.0 (PR #8).
- **Considered and dropped:** driving the worker through Rex. It worked in a spike, but needed a bridge of our own between Rex's tunnels and the `pi-env` daemon. Rex stays the way a person watches and attaches.

## Pinned

- **What a task may do to the outside world.** Resetting the worker does not undo a merge, a push to `main`, or a deleted branch. This needs its own record.

## Deferred

- Tasks started by schedules or incoming events.
- The all-tasks view and an in-TUI task picker.
- Pausing a task while the worker is unreachable.
- More than one worker.

## First slice to build

The user asks bort for something, bort starts a task, the task's commands run on the worker, and the user can open a pane and watch it. The attention marker and passing follow-ups through bort come right after.
