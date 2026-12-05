import type { Context } from "@earendil-works/chord/context";
import {
  configure,
  type ConversationId,
  defineDoc,
  defineExtension,
  defineTool,
  type Extension,
  type Harness,
  LiveDoc,
  section,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";

/** Why a task exists. A task uses this to judge whether something is worth the user's attention. */
export type TaskOrigin = "user";

/** What makes a conversation a task: where its tools run, and what it is for. */
export type TaskRecord = {
  title: string;
  goal: string;
  origin: TaskOrigin;
  /** The worker machine the task's tools run on. */
  host: string;
  /** The task's working directory on that machine. */
  cwd: string;
  createdAt: number;
};

/** Present (non-null) on a task's conversation; absent on every other conversation, such as the main one. */
export const TaskDoc = defineDoc<{ task: TaskRecord | null }>({
  kind: "bort.task",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ task: null }),
  checkpointWhen: () => true,
});

/** Every task, oldest first, and which tool call created it (so a rerun call finds its task again). */
export const TaskIndexDoc = defineDoc<{
  tasks: { id: number; title: string; createdAt: number }[];
  calls: Record<string, number>;
}>({
  kind: "bort.task-index",
  version: 1,
  scope: "session",
  initial: () => ({ tasks: [], calls: {} }),
  checkpointWhen: () => true,
});

export type TaskSummary = {
  readonly id: number;
  readonly title: string;
  readonly createdAt: number;
  readonly busy: boolean;
};

const WHERE_WORK_HAPPENS = `You run on a machine that is expensive to replace. The worker is a separate machine that is cheap to replace.

Use \`gh\` freely to read from GitHub. But if something could break the machine it runs on, or brings outside code onto it (cloning a repository, installing dependencies, running a project's scripts or tests), do it in a task on the worker with start_task, even when the goal is only to read. If you find yourself wanting to clone, that is the signal to start a task.

Stay here for conversation, planning, and questions. Most messages do not need a task.

When work needs a task, start it without asking first, and tell the user in one line, including the task's number. The task runs on its own from there; the user can watch it with \`bort task <number>\`.`;

function taskInstructions(record: TaskRecord): string {
  return `You are working on one task, on your own, for the user of bort.

Task: ${record.title}
Why this task exists: the user asked bort for it directly in chat.

Your tools run on \`${record.host}\`, a disposable machine, not on bort's own machine. Your working directory is \`${record.cwd}\`; it starts empty, so clone what you need into it. Other tasks may be using the same machine in their own directories.

This machine can be replaced at any time, and anything that was not pushed is lost with it. If you find your working directory empty partway through, the machine was replaced: set your workspace up again and carry on.

When you are done, finish with a short account of what you did and where the result is.`;
}

export interface TasksOptions {
  /** The Harness, once it is open. The extension is installed before that. */
  readonly harness: () => Harness;
  readonly host: string;
  /** Parent directory for task working directories on the worker. */
  readonly workRoot: string;
}

/**
 * Tasks for the main conversation: the rule for when work belongs on the worker, and the tool that starts a task.
 * A task is an ownerless conversation with a `bort.task` record; its tools run on the worker (see `serve.ts`).
 * Task conversations do not select this extension, so a task cannot start tasks.
 */
export function createTasksExtension(options: TasksOptions): Extension {
  const startTask = defineTool({
    name: "start_task",
    description:
      "Start a task: a separate agent with its own conversation whose commands and file edits run on the worker machine. Returns at once with the task's number; the task keeps working on its own.",
    parameters: obj({
      title: str({ description: "A short name for the task, a few words." }),
      goal: str({
        description:
          "Everything the task needs to know, written as its first message: what to do, which repository, and what done looks like. The task sees none of this conversation.",
      }),
    }),
    replay: "safe",
    execute: async (args, api, context) => {
      const harness = options.harness();
      const agent = await api.agent(context);
      const callKey = `${api.conversationId}:${api.callId}`;

      const id = await api.commit(async (tx) => {
        const index = await tx.doc(TaskIndexDoc);
        const existing = index.calls[callKey];
        if (existing !== undefined) return existing as ConversationId;

        const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
        const record: TaskRecord = {
          title: args.title,
          goal: args.goal,
          origin: "user",
          host: options.host,
          cwd: `${options.workRoot}/${created.id}`,
          createdAt: api.now(),
        };
        (await tx.doc(TaskDoc, created.id)).task = record;
        await configure(tx, created.id, {
          ...(agent.model !== undefined ? { model: agent.model } : {}),
          thinkingLevel: agent.thinkingLevel,
          extensions: { remove: [extension] },
          instructions: taskInstructions(record),
          cwd: record.cwd,
        });
        index.tasks.push({ id: created.id, title: record.title, createdAt: record.createdAt });
        index.calls[callKey] = created.id;
        return created.id;
      }, context);

      const conversation = await harness.conversation(id, context);
      if (conversation === undefined) throw new Error(`Task ${id} has no conversation`);
      // The request ID makes a rerun of this call find the same first message.
      await conversation.submit({ type: "input", content: args.goal, requestId: `bort.task-start:${id}` }, context);

      await api.details({ taskId: id, title: args.title }, context);
      return {
        output: [
          {
            type: "text",
            text: `Started task ${id}: ${args.title}. It is running on ${options.host}. The user can watch it with \`bort task ${id}\`.`,
          },
        ],
      };
    },
  });

  const extension: Extension = defineExtension({
    name: "bort.tasks",
    sections: [section("where_work_happens", () => WHERE_WORK_HAPPENS)],
    tools: [startTask],
  });
  return extension;
}

export async function listTasks(harness: Harness, context: Context): Promise<TaskSummary[]> {
  const index = await harness.snapshot(TaskIndexDoc, context);
  const tasks = index?.tasks ?? [];
  return Promise.all(
    tasks.map(async (task) => {
      const live = await harness.snapshot(LiveDoc, task.id as ConversationId, context);
      return { ...task, busy: live?.run !== undefined };
    }),
  );
}
