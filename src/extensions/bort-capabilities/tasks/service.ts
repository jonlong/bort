import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { configure, defineDoc, type Harness, type ToolRegistration } from "@earendil-works/pi-durable";
import { conversationId } from "../../../core/conversation-id.js";
import type { WorkspaceBinding } from "../execution/index.js";
import { TASK_INSTRUCTIONS } from "./instructions.js";
import { TaskAnchor } from "./ownership.js";

export type TaskInfo = { id: string; title: string; origin: "user"; sourceId: string };

export interface TaskService {
  start(sourceId: string, request: { content: string; title?: string; requestId: string }, context: Context): Promise<TaskInfo>;
  inspect(id: string, context: Context): Promise<TaskInfo>;
  find(id: string, context: Context): Promise<TaskInfo | undefined>;
  rename(id: string, title: string, context: Context): Promise<TaskInfo>;
}
const TaskMetadata = defineDoc<{ task: TaskInfo | null }>({
  kind: "bort.task", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ task: null }), checkpointWhen: () => true,
});
const Starts = defineDoc<{ requests: Record<string, { task: TaskInfo; content: string }> }>({
  kind: "bort.task-starts", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ requests: {} }), checkpointWhen: () => true,
});

/** All native ownership and transaction details stay behind this task-facing contract. */
export function createTaskService(harness: Harness, workerWorkDir: string, delegationTool: ToolRegistration, placeWorkspace: WorkspaceBinding): TaskService {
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
          const current = (await tx.doc(TaskMetadata, conversationId(previous.task.id))).task;
          return { ...(current ?? previous.task) };
        }
        const anchor = await tx.createTask(TaskAnchor, { content: request.content }, { ownership: { kind: "conversation" }, background: true });
        const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
        const workspace = posix.join(workerWorkDir, String(child.id));
        await configure(tx, child.id, {
          cwd: workspace, instructions: TASK_INSTRUCTIONS,
          tools: { remove: [delegationTool] },
          extensions: { add: [{ name: "bort-capabilities" }] },
        });
        await placeWorkspace(tx, child.id, workspace);
        const task: TaskInfo = { id: String(child.id), title: (request.title?.trim() || request.content).replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 80), origin: "user", sourceId };
        (await tx.doc(TaskMetadata, child.id)).task = task;
        starts.requests[key] = { task, content: request.content };
        return task;
      }, context);
      harness.resume();
      return task;
    },
    async find(id, context) {
      return (await harness.snapshot(TaskMetadata, conversationId(id), context))?.task ?? undefined;
    },
    async rename(id, title, context) {
      const name = title.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 80);
      if (!name) throw new Error("A descriptive task title is required");
      const conversation = await harness.conversation(conversationId(id), context);
      if (!conversation) throw new Error(`Unknown task: ${id}`);
      return conversation.commit(async tx => {
        const metadata = await tx.doc(TaskMetadata, conversation.id);
        if (!metadata.task) throw new Error(`Unknown task: ${id}`);
        metadata.task.title = name;
        return { ...metadata.task };
      }, context);
    },
    async inspect(id, context) {
      const metadata = await harness.snapshot(TaskMetadata, conversationId(id), context);
      if (!metadata?.task) throw new Error(`Unknown task: ${id}`);
      return metadata.task;
    },
  };
}
