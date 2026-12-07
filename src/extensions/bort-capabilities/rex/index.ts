import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
/** The view adapter needs an identity and label, not task records or behavior. */
export type TaskView = { id: string; title: string };

const exec = promisify(execFile);
type View = { opening: boolean; windowId: string | null; blockId: string | null };
const Bindings = defineDoc<{ key: string; hostId: string | null; sessionId: string | null; opening: boolean; views: Record<string, View> }>({
  kind: "bort.rex", version: 1, scope: "session",
  initial: () => ({ key: randomUUID(), hostId: null, sessionId: null, opening: false, views: {} }), checkpointWhen: () => true,
});
export const rexEnvironmentHelp = "  BORT_REX_TASK_VIEWS  Automatic Rex task views (default: on; 0 disables)";
export function loadRexConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { rexEnabled: env.BORT_REX_TASK_VIEWS !== "0", rexStateDir: stateDir,
    rexEntrypoint: env.BORT_REX_ENTRYPOINT || process.argv[1], rexSessionLabel: env.BORT_REX_SESSION_LABEL || "bort tasks" };
}

/** Own Rex bindings and effects. Tasks supply identities/titles, not Rex implementation details. */
export function createRex(options: { enabled: boolean; stateDir: string; entrypoint?: string; label: string }) {
  let harness: Harness | undefined;
  let queue = Promise.resolve();
  const context = BACKGROUND_CONTEXT;
  const environment = { ...process.env };
  for (const name of ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_CLIENT"]) delete environment[name];
  const call = async (args: string[]) => {
    const { stdout } = await exec("rex", ["--autostart=false", "--timeout", "5s", ...args], { env: environment, timeout: 10000, maxBuffer: 1024 * 1024 });
    return stdout.trim() ? JSON.parse(stdout) : null;
  };
  const change = async (fn: (state: { key: string; hostId: string | null; sessionId: string | null; opening: boolean; views: Record<string, View> }) => void) => {
    await harness!.commit(async tx => fn(await tx.doc(Bindings)), context);
  };
  const snapshot = () => harness!.snapshot(Bindings, context);
  const open = async (task: TaskView) => {
    if (!options.enabled || !options.entrypoint || !harness) return;
    await change(() => {});
    const identity = await call(["whoami", "--json"]);
    if (!identity?.host_id) throw new Error("Rex did not supply its host identity");
    let state = (await snapshot())!;
    if (state.hostId !== identity.host_id) {
      await change(value => { value.hostId = identity.host_id; value.sessionId = null; value.opening = false; value.views = {}; });
      state = (await snapshot())!;
    }
    if (state.sessionId) {
      const sessions = await call(["ls", "--json"]);
      if (!sessions.sessions.some((session: { session_id: string }) => session.session_id === state.sessionId)) {
        await change(value => { value.sessionId = null; value.opening = false; value.views = {}; });
        state = (await snapshot())!;
      }
    }
    if (!state.sessionId) {
      if (state.opening) throw new Error("Previous Rex session creation is uncertain; inspect Rex before retrying");
      await change(value => { value.opening = true; });
      const created = await call(["api", "call", "session.create", JSON.stringify({ label: options.label, initial_windows: [], idempotency_key: state.key })]);
      if (!created?.session_id) throw new Error("Rex session creation receipt is missing");
      await change(value => { value.sessionId = created.session_id; value.opening = false; });
      state = (await snapshot())!;
    }
    const previous = state.views[task.id];
    if (previous?.opening) throw new Error(`Task ${task.id} view creation is uncertain; inspect Rex before retrying`);
    if (previous?.windowId && previous.blockId) {
      const windows = await call(["window", "ls", "-s", state.sessionId!, "--json"]);
      if (windows.windows.some((window: { window_id: string }) => window.window_id === previous.windowId)) {
        const process = await call(["block", "call", "-s", state.sessionId!, "-b", previous.blockId, "process"]);
        if (process.child) {
          await call(["api", "call", "session.set_window_label", JSON.stringify({ session_id: state.sessionId, window_id: previous.windowId, label: task.title })]);
          return;
        }
      }
    }
    await change(value => { value.views[task.id] = { opening: true, windowId: null, blockId: null }; });
    const created = await call(["window", "new", "-s", state.sessionId!, task.title, "--focus=false", "--json", "--shell=none", "--keep-open", "--env", `BORT_STATE_DIR=${options.stateDir}`, "--", process.execPath, options.entrypoint, "task", task.id, "--no-spawn"]);
    if (!created?.window_id || !created.block_ids?.[0]) throw new Error("Rex task view creation receipt is missing");
    await change(value => { value.views[task.id] = { opening: false, windowId: created.window_id, blockId: created.block_ids[0] }; });
    // A replacement exists before the exited view is removed. Never close unrelated blocks/windows.
    if (previous?.blockId) {
      try { await call(["block", "close", previous.blockId, "-s", state.sessionId!]); } catch { /* Already gone. */ }
    }
  };
  return {
    initialize(runtime: Harness) { harness = runtime; },
    ensureView(task: TaskView) {
      const next = queue.then(() => open(task)).catch(error => { console.error(`[bort rex task ${task.id}] ${error.message}`); });
      queue = next;
      return next;
    },
  };
}
