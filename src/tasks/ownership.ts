import { defineTask, defineSignal, type ConversationId } from "@earendil-works/pi-durable";

// The anchor owns a persistent conversation, not one answer. Ordinary root aborts do not reach it.
const Retire = defineSignal({ name: "bort.task-retire", version: 1, schema: { type: "null" } });
export const TaskAnchor = defineTask<{ content: string },
  { phase: "start" } | { phase: "submit"; conversationId: ConversationId } | { phase: "park" }, null>({
  name: "bort.task-anchor", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: async (_task, runtime, context) => {
      await runtime.commit(async tx => {
        const child = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
        if (!child) throw new Error("Task anchor has no conversation");
        return { status: "running", checkpoint: { phase: "submit", conversationId: child.id } };
      }, context);
    },
    submit: async (task, runtime, context) => {
      const child = await runtime.conversation(task.state.checkpoint.conversationId, context);
      if (!child) throw new Error("Task conversation is missing");
      await child.submit({ type: "input", content: task.input.content, requestId: `task-start:${task.id}` }, context);
      await runtime.commit(() => ({ status: "sleeping", signals: [Retire.key("retire")], checkpoint: { phase: "park" } }), context);
    },
    park: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
    },
  },
  abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});
