# Real task views in Rex — disposable prototype

This is clay, not production integration. It runs real bort tasks against the existing worker, in a separate coordinator database/socket. It creates one Rex session named **bort tasks**, with a named Chat view for each task. It never restarts production or changes Rex's notification/theme settings.

## What it demonstrates

- A real task writes and verifies `welcome.html` on the worker.
- Another genuinely waits for a formal/casual greeting choice. A native Pi Durable tool parks on a signal; typing in its Chat view delivers the answer and resumes the task.
- Core's optional generic program-status callback renders Working/Waiting/Idle and emits OSC 7501. Rex decides how to show indicators, badges, and messages.
- Native runtime state drives the display. No screen parsing, fabricated progress, or worker status files.

```text
bort tasks
  Welcome page             idle
  Choose a greeting style  blocked/question
```

## Run

Build and verify this branch on the worker first. The build directory must contain `dist/` with resolvable dependencies. Then, on the coordinator:

```sh
BORT_REX_PROTO_AUTH_PATH=/var/lib/bort/auth.json \
BORT_REX_PROTO_BUILD_DIR=/path/to/verified/build \
node prototypes/rex-task-sessions/start.mjs
```

The credential path is explicit authorization for live model calls. A copy stays in the prototype's private coordinator state while it is running; it is never sent to the worker. The prototype uses Sonnet with low thinking, not the production conversation's settings.

The launcher prints its config path and records task/session/window/block IDs after each create. Do not blindly rerun a create after an uncertain response. Inspect that config and Rex first. This prototype does not yet automate reconnect/reuse or migration of old prototype layouts.

Select **bort tasks** in Rex. Its windows are named after the tasks, not “Chat.” In the greeting view, type `formal` or `casual`; this resumes the real parked tool. The input adapter is intentionally prototype-only and represents a seam to refine, not a production reply API.

For visible badges/messages, enable **Show Activity in Tabs** in Rex. Its Activity sidebar grouped by session is the useful view; include idle processes if you want completed task views to remain listed. These are user preferences, not settings the launcher changes.

An optional `BORT_REX_PROTO_LABEL` changes the session label for parallel experiments.

## Stop

```sh
node prototypes/rex-task-sessions/stop.mjs /path/printed/by/start/config.json
```

This closes recorded prototype views, stops only the owned prototype daemon (with a PID/argv check), and deletes its credential copy. Task history, receipts, and worker files are retained for inspection. Closing a Rex view alone does **not** cancel its task. No production database or process is stopped.

## Reference

Jess's current Beep Boop has moved interactive work into native Codex chats. The relevant earlier Rex version provides the pattern of named task sessions, background chat/worker windows, and retained identities rather than matching mutable titles:

- [Task session creation](https://github.com/jessfraz/beep-boop/blob/05e455da91/src/rex.rs#L381-L397)
- [Background worker window](https://github.com/jessfraz/beep-boop/blob/05e455da91/src/rex.rs#L295-L335)
- [View follows runtime events](https://github.com/jessfraz/beep-boop/blob/05e455da91/src/tui/mod.rs#L1146-L1153)
- [Rex Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)

The single grouped session is our adjustment after trying the earlier layout. We are borrowing the interaction/ownership pattern, not Jess's distributed executor or Rust implementation.
