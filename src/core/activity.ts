import type { ConversationView, LiveState } from "@earendil-works/pi-durable";
import type { ProgramStatus } from "@earendil-works/pi-tui";

/** Present native runtime state; capabilities supply their own attention meaning separately. */
export function conversationActivity(view: ConversationView): ProgramStatus {
  const live = view.docs["pi.live"] as LiveState | undefined;
  if (live?.run || live?.compactions?.length) {
    const tools = [...(live.tools ?? []), ...(live.nestedTools ?? [])];
    const message = live.compactions?.length && !live.run ? "Compacting" :
      tools.some(tool => tool.status === "running") ? "Running tools" :
      tools.some(tool => tool.status === "sleeping" || tool.status === "waiting") ? "Waiting for work" :
      live.generation?.retry ? "Retrying" : "Thinking";
    return { app: "bort", state: "working", message };
  }
  if (live?.runFailure) {
    const stopped = ["aborted", "reset"].includes(live.runFailure.reason);
    return { app: "bort", state: stopped ? "idle" : "error",
      message: stopped ? "Stopped; ready for another instruction" : live.runFailure.detail || live.runFailure.reason };
  }
  return { app: "bort", state: "idle", message: "Ready for your next instruction" };
}
