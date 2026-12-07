import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";

const exec = promisify(execFile);
// Only the owned group binding is ours. Rex retains windows, commands, and activity.
const Group = defineDoc<{ host: string; session: string | null; opening: boolean }>({
  kind: "bort.rex-group", version: 1, scope: "session",
  initial: () => ({ host: "", session: null, opening: false }), checkpointWhen: () => true,
});
export const rexEnvironmentHelp = "  BORT_REX_TASK_VIEWS  Show new tasks in Rex (default: on; 0 disables)";
export function loadRexConfig(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
  return { rexEnabled: env.BORT_REX_TASK_VIEWS !== "0", rexStateDir: stateDir };
}

export function createRex(options: { enabled: boolean; stateDir: string; entrypoint?: string; label?: string }) {
  let harness: Harness;
  let queue = Promise.resolve();
  const context = BACKGROUND_CONTEXT;
  const env = { ...process.env };
  for (const key of ["REX_SERVER", "REX_BLOCK", "REX_SESSION", "REX_CLIENT"]) delete env[key];
  const call = async (method: string, args: object) => {
    const { stdout } = await exec("rex", ["--autostart=false", "--timeout", "5s", "api", "call", method, JSON.stringify(args)], { env, timeout: 10000 });
    return JSON.parse(stdout);
  };
  const open = async (task: { id: string; title: string }) => {
    if (!options.enabled) return;
    const host = (await call("server.status", {})).host_id;
    if (!host) throw new Error("Rex host identity is missing");
    const group = await harness.commit(async tx => {
      const state = await tx.doc(Group);
      if (state.host !== host) { state.host = host; state.session = null; state.opening = false; }
      if (!state.session && state.opening) throw new Error("Rex group creation outcome is unknown; inspect Rex before retrying");
      if (!state.session) state.opening = true;
      return { ...state };
    }, context);
    const window = {
      window_label: task.title,
      layout: { block: { flavor: "com.superlogical.terminal.shell", options: {
        shell: "none", command: [process.execPath, options.entrypoint ?? process.argv[1], "task", task.id, "--no-spawn"],
        env: { BORT_STATE_DIR: options.stateDir },
      } } },
    };
    const idempotency_key = createHash("sha256").update(`${options.stateDir}:${task.id}`).digest("hex");
    if (group.session) {
      await call("session.new_window", { session_id: group.session, ...window, focus: false, idempotency_key });
    } else {
      // Rex creates the group and its first viewer atomically, without selecting it in a client.
      const created = await call("session.create", { label: options.label ?? "bort tasks", initial_windows: [window], idempotency_key });
      if (!created.session_id) throw new Error("Rex group receipt is missing");
      await harness.commit(async tx => { const state = await tx.doc(Group); state.session = created.session_id; state.opening = false; }, context);
    }
  };
  return {
    initialize(runtime: Harness) { harness = runtime; },
    onTask(task: { id: string; title: string }) {
      queue = queue.then(() => open(task)).catch(error => console.error(`[bort rex task ${task.id}] ${error.message}`));
      return queue;
    },
  };
}
