import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { defineDoc, defineTool, type Harness } from "@earendil-works/pi-durable";

const exec = promisify(execFile);
type TaskView = { id: string; title: string };
type Binding = { key: string; window: string | null; block: string | null };
// Exact owned bindings and creation intents; Rex owns windows, commands, and activity.
// views is optional so existing group documents need no migration.
const Group = defineDoc<{ host: string; session: string | null; opening: boolean; views?: Record<string, Binding> }>({
  kind: "bort.rex-group", version: 1, scope: "session",
  initial: () => ({ host: "", session: null, opening: false, views: {} }), checkpointWhen: () => true,
});
export const rexEnvironmentHelp = "  BORT_REX_TASK_VIEWS  Show new tasks in Rex (default: on; 0 disables)";
export function loadRexConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { rexEnabled: env.BORT_REX_TASK_VIEWS !== "0", rexStateDir: stateDir };
}

export function createRex(options: {
  enabled: boolean; stateDir: string; entrypoint?: string; label?: string;
  lookup?(id: string, sourceId: string, context: Context): Promise<TaskView>;
}) {
  let harness: Harness;
  let queue = Promise.resolve();
  const context = BACKGROUND_CONTEXT;
  const env = { ...process.env };
  for (const key of ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_CLIENT"]) delete env[key];
  const run = async (args: string[]) => {
    const { stdout } = await exec("rex", ["--autostart=false", "--timeout", "5s", ...args], { env, timeout: 10000 });
    return stdout.trim() ? JSON.parse(stdout) : null;
  };
  const call = (method: string, args: object) => run(["api", "call", method, JSON.stringify(args)]);
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn);
    queue = next.then(() => {}, () => {});
    return next;
  };
  const open = async (task: TaskView) => {
    const host = (await call("server.status", {})).host_id;
    if (!host) throw new Error("Rex host identity is missing");
    const sessions = (await call("session.list", {})).sessions ?? [];
    const group = await harness.commit(async tx => {
      const state = await tx.doc(Group);
      if (state.host !== host || (state.session && !sessions.some((s: { session_id: string }) => s.session_id === state.session))) {
        state.host = host; state.session = null; state.opening = false; state.views = {};
      }
      if (!state.session && state.opening) throw new Error("Rex group creation outcome is unknown; inspect Rex before retrying");
      return { ...state, views: Object.fromEntries(Object.entries(state.views ?? {}).map(([id, binding]) => [id, { ...binding }])) };
    }, context);
    const previous = group.views[task.id];
    if (previous && !previous.window) throw new Error("Rex view creation outcome is unknown; inspect Rex before retrying");
    if (group.session && previous?.window && previous.block) {
      const view = await call("session.view", { session_id: group.session });
      const window = (view.windows ?? []).find((w: { window_id: string }) => w.window_id === previous.window);
      if (window?.layers?.some((layer: { blocks: { block_id: string }[] | null }) => layer.blocks?.some(b => b.block_id === previous.block))) {
        const process = await run(["block", "call", "-s", group.session, "-b", previous.block, "process"]);
        if (process.child) return { sessionId: group.session, windowId: previous.window, blockId: previous.block };
      }
    }
    const key = randomUUID();
    await harness.commit(async tx => {
      const state = await tx.doc(Group);
      if (!state.session) state.opening = true;
      (state.views ??= {})[task.id] = { key, window: null, block: null };
    }, context);
    const window = {
      window_label: task.title,
      layout: { block: { flavor: "com.superlogical.terminal.shell", options: {
        shell: "none", command: [process.execPath, options.entrypoint ?? process.argv[1], "task", task.id, "--no-spawn"],
        env: { BORT_STATE_DIR: options.stateDir },
      } } },
    };
    const result = group.session
      ? await call("session.new_window", { session_id: group.session, ...window, focus: false, idempotency_key: key })
      : await call("session.create", { label: options.label ?? "bort tasks", initial_windows: [window], idempotency_key: key });
    const created = group.session ? result : result.initial_windows?.[0];
    const sessionId = group.session ?? result.session_id;
    if (!sessionId || !created?.window_id || !created.block_ids?.[0]) throw new Error("Rex view receipt is missing");
    await harness.commit(async tx => {
      const state = await tx.doc(Group); state.session = sessionId; state.opening = false;
      (state.views ??= {})[task.id] = { key, window: created.window_id, block: created.block_ids[0] };
    }, context);
    // Replace an exited owned viewer only after the new one exists; preserve other panes.
    if (group.session && previous?.block) {
      await run(["block", "close", previous.block, "-s", group.session]).catch(() => {});
    }
    return { sessionId, windowId: created.window_id as string, blockId: created.block_ids[0] as string };
  };
  const reveal = async (view: { sessionId: string; windowId: string }) => {
    const clients = ((await call("client.list", {})).clients ?? []).filter((c: { info?: { kind: string }; connection_state: string }) =>
      c.info?.kind === "app" && c.connection_state === "connected");
    if (clients.length !== 1) return { shown: false, reason: "View is open; select it in Rex. No unique connected app to reveal it in." };
    try {
      await call("client.perform", { client_id: clients[0].client_id, action: "session.select", args: { session_id: view.sessionId, window_id: view.windowId } });
      return { shown: true };
    } catch (error) { return { shown: false, reason: `View is open, but Rex could not show it: ${(error as Error).message}` }; }
  };
  return {
    initialize(runtime: Harness) { harness = runtime; },
    onTask(task: TaskView) {
      if (!options.enabled) return Promise.resolve();
      return serialize(() => open(task)).then(() => {}, error => { console.error(`[bort rex task ${task.id}] ${error.message}`); });
    },
    tools: options.lookup ? [defineTool({
      name: "open_task_view", description: "Open an existing task conversation in Rex for the user to inspect. Reuse its running viewer or recreate a closed one and show it in the connected Rex app. Does not start a task or send input.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }, replay: "unsafe",
      async execute(args, api, ctx) {
        const task = await options.lookup!((args as { id: string }).id, String(api.conversationId), ctx);
        return serialize(async () => {
          const view = await open(task);
          const result = { task, ...view, opened: true, ...await reveal(view) };
          return { output: [{ type: "text", text: JSON.stringify(result) }] };
        });
      },
    })] : [],
  };
}
