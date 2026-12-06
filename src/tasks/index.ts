import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { configure, defineDoc, type ConversationId, type Harness } from "@earendil-works/pi-durable";
import { placeOnWorker } from "../execution/placement.js";
import { TaskAnchor } from "./ownership.js";

export type TaskInfo = { id: string; title: string; origin: "user"; sourceId: string };

export function conversationId(value: string): ConversationId {
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) throw new Error(`Invalid conversation ID: ${value}`);
  return id as ConversationId;
}
export interface TaskService {
  start(sourceId: string, request: { content: string; title?: string; requestId: string }, context: Context): Promise<TaskInfo>;
  inspect(id: string, context: Context): Promise<TaskInfo>;
}
const TaskMetadata = defineDoc<{ task: TaskInfo | null }>({
  kind: "bort.task", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ task: null }), checkpointWhen: () => true,
});
const Starts = defineDoc<{ requests: Record<string, { task: TaskInfo; content: string }> }>({
  kind: "bort.task-starts", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ requests: {} }), checkpointWhen: () => true,
});

export const TASK_INSTRUCTIONS = `You are working in a persistent task conversation. Model calls and durable state live on bort; your coding tools operate on the execution host, not bort. You were started for work requested by the user. Report when done or stuck. Follow-ups continue this same task. After cloning into a subdirectory, use set_working_directory so subsequent tools and project instructions follow that directory. Your workspace is persistent until the worker is reset; if files are missing, recreate them and carry on. Worker isolation does not grant permission for irreversible external actions such as merging or pushing to main.`;

/** All native ownership and transaction details stay behind this task-facing contract. */
export function createTasks(harness: Harness, workerWorkDir: string): TaskService {
  return {
    async start(sourceId, request, context) {
      if (!request.content.trim() || !request.requestId) throw new Error("Task content and requestId are required");
      const source = await harness.conversation(conversationId(sourceId), context);
      if (!source) throw new Error(`Unknown source conversation: ${sourceId}`);
      const task = await source.commit(async tx => {
        const starts = await tx.doc(Starts, source.id);
        const key = `request:${request.requestId}`;
        const previous = starts.requests[key];
        if (previous) {
          if (previous.content !== request.content) throw new Error("Task requestId was reused with different content");
          return { ...previous.task };
        }
        const anchor = await tx.createTask(TaskAnchor, { content: request.content }, { ownership: { kind: "conversation" }, background: true });
        const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
        const workspace = posix.join(workerWorkDir, String(child.id));
        await configure(tx, child.id, {
          cwd: workspace, instructions: TASK_INSTRUCTIONS,
          extensions: { remove: [{ name: "bort.delegation" }] },
        });
        await placeOnWorker(tx, child.id, workspace);
        const task: TaskInfo = { id: String(child.id), title: request.title?.trim() || request.content.slice(0, 80), origin: "user", sourceId };
        (await tx.doc(TaskMetadata, child.id)).task = task;
        starts.requests[key] = { task, content: request.content };
        return task;
      }, context);
      harness.resume();
      return task;
    },
    async inspect(id, context) {
      const metadata = await harness.snapshot(TaskMetadata, conversationId(id), context);
      if (!metadata?.task) throw new Error(`Unknown task: ${id}`);
      return metadata.task;
    },
  };
}
