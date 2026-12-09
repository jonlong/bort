import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { configure, defineDoc, type Harness, type ToolRegistration, type Cursor, type EntryRecord, type Page, LiveDoc } from "@earendil-works/pi-durable";
import { conversationId } from "../../../core/conversation-id.js";
import type { WorkspaceBinding } from "../execution/index.js";
import { TASK_INSTRUCTIONS } from "./instructions.js";
import { TaskAnchor } from "./ownership.js";

export type TaskInfo = { id: string; title: string; origin: "user"; sourceId: string };

export interface TaskService {
  start(sourceId: string, request: { content: string; title?: string; requestId: string }, context: Context): Promise<TaskInfo>;
  inspect(id: string, context: Context, sourceId?: string): Promise<TaskInfo>;
  list(sourceId: string, context: Context): Promise<{ task: TaskInfo; request: string; busy: boolean }[]>;
  history(sourceId: string, id: string, limit: number, cursor: Cursor | undefined, context: Context): Promise<Page<EntryRecord, Cursor>>;
  send(sourceId: string, id: string, request: { content: string; whenBusy: "steer" | "followUp"; requestId: string }, context: Context): Promise<{ task: TaskInfo; submissionId: string }>;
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
export function createTaskService(harness: Harness, workerWorkDir: string, coordinatorTools: readonly ToolRegistration[], placeWorkspace: WorkspaceBinding, onTask?: (task: TaskInfo) => Promise<void>): TaskService {
  const inspect: TaskService["inspect"] = async (id, context, sourceId) => {
    const task = (await harness.snapshot(TaskMetadata, conversationId(id), context))?.task;
    if (!task) throw new Error(`Unknown task: ${id}`);
    if (sourceId !== undefined && task.sourceId !== sourceId) throw new Error(`Unknown task for this conversation: ${id}`);
    return task;
  };
  const owned = async (sourceId: string, id: string, context: Context) => {
    const task = await inspect(id, context, sourceId);
    const conversation = await harness.conversation(conversationId(id), context);
    if (!conversation) throw new Error(`Task conversation is missing: ${id}`);
    return { task, conversation };
  };
  return {
    async list(sourceId, context) {
      const starts = await harness.snapshot(Starts, conversationId(sourceId), context);
      return Promise.all(Object.values(starts?.requests ?? {}).map(async ({ task, content }) => ({
        task, request: content, busy: !!(await harness.snapshot(LiveDoc, conversationId(task.id), context))?.run,
      })));
    },
    async history(sourceId, id, limit, cursor, context) {
      const { conversation } = await owned(sourceId, id, context);
      return conversation.entries({}, limit, cursor, context);
    },
    async send(sourceId, id, request, context) {
      if (!request.content.trim() || !request.requestId) throw new Error("Task content and requestId are required");
      const { task, conversation } = await owned(sourceId, id, context);
      const submission = await conversation.submit({ type: "input", ...request }, context);
      return { task, submissionId: String(submission.id) };
    },
    async start(sourceId, request, context) {
      if (!request.content.trim() || !request.requestId) throw new Error("Task content and requestId are required");
      const source = await harness.conversation(conversationId(sourceId), context);
      if (!source) throw new Error(`Unknown source conversation: ${sourceId}`);
      const result = await source.commit(async tx => {
        const starts = await tx.doc(Starts, source.id);
        const key = `request:${request.requestId}`;
        const previous = starts.requests[key];
        if (previous) {
          if (previous.content !== request.content) throw new Error("Task requestId was reused with different content");
          return { task: { ...previous.task }, created: false };
        }
        const anchor = await tx.createTask(TaskAnchor, { content: request.content }, { ownership: { kind: "conversation" }, background: true });
        const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
        const workspace = posix.join(workerWorkDir, String(child.id));
        await configure(tx, child.id, {
          cwd: workspace, instructions: TASK_INSTRUCTIONS,
          tools: { remove: coordinatorTools },
          extensions: { add: [{ name: "bort-capabilities" }] },
        });
        await placeWorkspace(tx, child.id, workspace);
        const task: TaskInfo = { id: String(child.id), title: request.title?.trim() || request.content.slice(0, 80), origin: "user", sourceId };
        (await tx.doc(TaskMetadata, child.id)).task = task;
        starts.requests[key] = { task, content: request.content };
        return { task, created: true };
      }, context);
      harness.resume();
      if (result.created) await onTask?.(result.task);
      return result.task;
    },
    inspect,
  };
}
