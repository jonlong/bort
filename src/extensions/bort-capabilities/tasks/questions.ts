import { defineDoc, defineSignal, defineTool, LiveDoc, type LiveState, type Harness } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { ExtensionInstallation } from "../../../core/extension.js";

const Answer = defineSignal({ name: "bort.task-answer", version: 1, schema: { type: "string" } });
const NAME = "ask_user";
// Routing receipts, not another answer history. The native signal/tool result owns the answer.
const Replies = defineDoc<{ requests: Record<string, { digest: string }> }>({
  kind: "bort.question-replies", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ requests: {} }), checkpointWhen: () => true,
});
export function pendingQuestion(live: LiveState | undefined) {
  return [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].find(tool => tool.name === NAME && tool.status !== "done");
}

export function createQuestions(getHarness: () => Harness) {
  const tool = defineTool({
    name: NAME, description: "Ask the user a question and wait for their answer in this conversation. Say the question before calling this tool directly, not through codemode. Resume work with the returned answer.",
    parameters: { type: "object", properties: { question: { type: "string", minLength: 1, maxLength: 500 } }, required: ["question"], additionalProperties: false },
    replay: "safe", callers: ["model"],
    async execute(args, api, context) {
      const answer = await api.readSignal(Answer, "answer", context);
      if (answer?.kind === "value") return { output: [{ type: "text", text: `User answered: ${answer.value}` }] };
      await api.details({ question: (args as { question: string }).question }, context);
      return { kind: "sleep", signals: [Answer.key("answer")] };
    },
  });
  const input: NonNullable<ExtensionInstallation["input"]> = async (conversation, message, context) => {
    const harness = getHarness();
    if (typeof message.content !== "string" || typeof message.requestId !== "string" || !message.requestId) throw new Error("Question replies require content and requestId");
    const digest = createHash("sha256").update(message.content).digest("hex");
    const previous = (await harness.snapshot(Replies, conversation.id, context))?.requests[`request:${message.requestId}`];
    if (previous) {
      if (previous.digest !== digest) throw new Error("Reply requestId was reused with different content");
      return true;
    }
    const initial = pendingQuestion(await harness.snapshot(LiveDoc, conversation.id, context));
    // A pending native slot has no task ID yet. Observe that same call becoming ready;
    // never turn a delay into permission to answer a later question.
    if (initial && !initial.taskId) {
      const watch = await harness.watchDoc(LiveDoc, conversation.id, context);
      if (!watch) throw new Error("Question observation is unavailable");
      try {
        await new Promise<void>((resolve, reject) => {
          const ready = (live: Readonly<LiveState>) => {
            const slot = pendingQuestion(live);
            if (!slot || slot.callId !== initial.callId) { reject(new Error("Question changed before the answer could be delivered")); return; }
            if (slot.taskId) resolve();
          };
          const timer = setTimeout(() => reject(new Error("Question is not ready for an answer")), 3000);
          const finish = () => clearTimeout(timer);
          watch.closed.then(() => { finish(); reject(new Error("Question observation ended")); });
          watch.start(async call => { if (call.kind === "value") ready(call.value); });
          ready(watch.value);
        });
      } finally { await watch.stop(); }
    }
    const handled = await conversation.commit(async tx => {
      const replies = await tx.doc(Replies, conversation.id);
      const key = `request:${message.requestId}`;
      const receipt = replies.requests[key];
      if (receipt) {
        if (receipt.digest !== digest) throw new Error("Reply requestId was reused with different content");
        return true;
      }
      // A retry of ordinary input must remain an ordinary native submission.
      if (await tx.submissionByRequest(conversation.id, message.requestId)) return false;
      if (!initial) return false;
      const slot = pendingQuestion(await tx.doc(LiveDoc, conversation.id));
      if (!slot?.taskId || slot.callId !== initial.callId) throw new Error("Question is no longer waiting");
      const task = await tx.task(slot.taskId);
      if (task?.conversationId !== conversation.id) throw new Error("Question belongs to another conversation");
      const result = await tx.signal(slot.taskId, Answer, "answer", message.content);
      if (result !== "delivered") throw new Error(`Question cannot accept another answer: ${result}`);
      replies.requests[key] = { digest };
      return true;
    }, context);
    if (handled) harness.resume();
    return handled;
  };
  return { tool, input };
}
