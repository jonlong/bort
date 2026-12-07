import { defineSignal, defineTool, LiveDoc, type LiveState, type Harness } from "@earendil-works/pi-durable";
import type { ExtensionInstallation } from "../../../core/extension.js";

const Answer = defineSignal({ name: "bort.task-answer", version: 1, schema: { type: "string" } });
const NAME = "ask_user";
export function pendingQuestion(live: LiveState | undefined) {
  return [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].find(tool => tool.name === NAME && tool.status !== "done");
}

export function createQuestions(getHarness: () => Harness) {
  const tool = defineTool({
    name: NAME, description: "Ask the user a question and wait for their answer in this conversation. Say the question before calling this tool directly, not through codemode. Resume work with the returned answer.",
    parameters: { type: "object", properties: { question: { type: "string", minLength: 1, maxLength: 500 } }, required: ["question"], additionalProperties: false },
    replay: "safe",
    async execute(args, api, context) {
      const answer = await api.readSignal(Answer, "answer", context);
      if (answer?.kind === "value") return { output: [{ type: "text", text: `User answered: ${answer.value}` }] };
      await api.details({ question: (args as { question: string }).question }, context);
      return { kind: "sleep", signals: [Answer.key("answer")] };
    },
  });
  const input: NonNullable<ExtensionInstallation["input"]> = async (conversation, message, context) => {
    const harness = getHarness();
    let slot = pendingQuestion(await harness.snapshot(LiveDoc, conversation.id, context));
    if (!slot) return false;
    for (let i = 0; !slot.taskId && i < 60; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      slot = pendingQuestion(await harness.snapshot(LiveDoc, conversation.id, context));
      if (!slot) return false;
    }
    if (!slot.taskId) throw new Error("Question is not ready for an answer");
    const task = await harness.getTask(slot.taskId, context);
    if (task?.conversationId !== conversation.id) throw new Error("Question belongs to another conversation");
    const result = await harness.signal(slot.taskId, Answer, "answer", message.content, context);
    if (result !== "delivered" && result !== "duplicate") throw new Error(`Question is no longer waiting: ${result}`);
    // The answer is durably retained by the signal and then the immutable tool result.
    return true;
  };
  return { tool, input };
}
