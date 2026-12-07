# 0007: Rex Task Views and Program Status

## Intent

A task should be easy to jump into without copying its ID and creating a pane by hand. Tasks appear as named windows under one **bort tasks** Rex session. Status is visible through Rex's native Activity presentation; the task conversation stays on the coordinator and its file/process work stays on the worker.

This is normal capability wiring, not a separate prototype application. There is no extra daemon, copied credential flow, demo launcher, or patched client.

## Modules and cables

- **`tasks/`** owns descriptive titles, native question tools/replies, question attention, and task creation/lifetime. It exports status/input callbacks and an `onTask` notification interface; it does not construct Rex sessions or map ordinary runtime activity.
- **`rex/`** owns Rex identity, grouped task views, saved session/window/block bindings, and reuse/rename. It receives task identities/titles, not task documents or lifetime machinery.
- **The bundle** wires `onTask` to Rex and forwards task status/input callbacks through the core extension interface.
- **Core** maps native runtime activity, accepts a capability attention override, streams native `ProgramStatus` data, and permits a supplied input handler before normal conversation submission. The UI renders status and calls pi-tui's `ProcessTerminal.setProgramStatus()`. Native pi-tui owns encoding, support detection, reply filtering, and stop cleanup. Core has no task or Rex-specific branches.

Task status comes from native runtime state. Running model/tool work is `working`. A real parked `ask_user` tool is `blocked`, kind `question`. Finished or canceled work is `idle`; failed runs are `error`. `done` is supported by the generic terminal protocol, but unread-result/attention policy is not added here.

## Questions and titles

`ask_user` commits its native tool intent and parks on a Pi Durable signal. Native `callers: ["model"]` restricts it to direct model calls, rather than a parent tool awaiting it in memory. Normal client input delivers the signal when a question is pending; other input uses ordinary conversation admission. A pending call without a task ID is observed through a native document watch, with a bounded wait for that same call. The signal and a request-ID routing receipt commit atomically; the receipt stores only a content digest. Retries remain replies after completion/reopen and cannot answer a later question. Different concurrent answers are rejected rather than silently acknowledged. The reply itself is durably retained by the native signal and immutable tool result, displayed as the question tool's response, not yet as a separate user bubble.

`set_task_title` stores a short descriptive title. Task instructions ask for it near the beginning of work. A title update notifies Rex through the same task event interface, so task behavior does not know how a window is relabeled.

## Rex effects and failure boundaries

Rex calls use the existing local server with autostart disabled and bounded requests. Inherited Rex pane/client/server selection variables are removed; the adapter does not accidentally act on the daemon's original terminal or an implicit remote host.

The module saves the Rex host identity and exact session/window/block IDs. Concurrent view requests are serialized. Session and view creation intents are stored before effects, then receipts are stored after success. Unknown creation outcomes are not blindly retried: they are logged, and the task remains usable through `bort task <id>`. This is best-effort UI automation, not a second task engine or a general reconnect framework.

An existing running view is reused and relabeled. An exited/missing view can be replaced within the owned group; its old block is removed only after the replacement exists. Other blocks and sessions are not destroyed. A new Rex host gets new bindings without manipulating the old host.

New task windows do not steal focus. Closing a viewer does not cancel its task. Rex controls icons, badge labels/colors, grouping, and notification preferences. The implementation reports native state/message and sets Rex window labels separately; it does not encode a custom status title, spin titles, or fabricate progress.

## Configuration

`BORT_REX_TASK_VIEWS=0` disables automatic view creation. The application configuration enables it by default, but absence of Rex does not fail task creation. `BORT_REX_ENTRYPOINT` can select the viewer CLI for an embedded/test runtime; ordinary startup uses its own CLI entrypoint. `BORT_REX_SESSION_LABEL` overrides the group label for isolated checks; normal use is lowercase `bort tasks`.

The viewer receives the owning coordinator's state-directory path, not credentials, in its saved environment. It opens the same native task conversation and uses the normal core client/UI.

## Basis and verification

Rooted in Jess's earlier Rex implementation before interactive work moved into Codex: named task sessions, background chat/worker windows, retained identities, and runtime-driven terminal views. The single grouped session is our adjustment after trying it.

- [Task sessions and retained bindings](https://github.com/jessfraz/beep-boop/blob/05e455da91/src/rex.rs#L381-L450)
- [Runtime-driven views](https://github.com/jessfraz/beep-boop/blob/05e455da91/src/tui/mod.rs#L1146-L1153)
- [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)

The clean worker build and 22 local tests passed, including real parked-question replies through normal client input, status streaming, view reuse/rename, and no duplicate creation after uncertain RPC outcomes. Tests are not committed.

Isolated live acceptance used the actual application modules: a task created its named Rex view automatically, reported blocked, accepted input through the real CLI UI without a client patch, wrote/read the greeting on bort-worker, and returned to idle. The check daemon, views, and credential copy were cleaned up. Production has not deployed this slice.
