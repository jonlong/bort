import { createServer, type Socket } from "node:net";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { conversationId, type TaskService } from "./tasks/index.js";
import { createLineParser, encodeFrame, type ClientMessage, type ModelInfo, type ServerMessage } from "./protocol.js";

/** Resolve task identity once; conversation controls do not know how tasks are constructed. */
export async function resolveAttachment(harness: Harness, root: Conversation, tasks: TaskService,
  taskId: string | undefined, context: Context): Promise<Conversation> {
  if (taskId === undefined) return root;
  const task = await tasks.inspect(taskId, context);
  const conversation = await harness.conversation(conversationId(task.id), context);
  if (!conversation) throw new Error(`Task conversation is missing: ${taskId}`);
  return conversation;
}

function send(socket: Socket, message: ServerMessage): void {
  if (!socket.destroyed && socket.writable) socket.write(encodeFrame(message));
}

/** One socket is one conversation attachment. The daemon owns listening and shutdown. */
export function createAttachmentServer(options: {
  harness: Harness; root: Conversation; tasks: TaskService; context: Context;
  listModels(): Promise<ModelInfo[]>;
}) {
  const { harness, root, tasks, context, listModels } = options;
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    let stopped = false;
    let stopWatch: (() => Promise<void>) | undefined;
    let attachment: Promise<Conversation> | undefined;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clients.delete(socket);
      void stopWatch?.().catch(() => {});
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    const fail = (error: unknown, requestId?: string) => {
      send(socket, { type: "error", requestId, message: error instanceof Error ? error.message : String(error) });
    };
    const attach = async (taskId?: string) => {
      try {
        const conversation = await resolveAttachment(harness, root, tasks, taskId, context);
        const watch = await conversation.watch(context);
        stopWatch = () => watch.stop().then(() => {});
        const models = await listModels();
        if (stopped) { await watch.stop(); return conversation; }
        send(socket, { type: "snapshot", view: watch.value, models, protocolVersion: 2 });
        watch.start(async call => {
          if (!stopped && call.kind === "value") send(socket, { type: "ops", ops: call.ops });
        });
        return conversation;
      } catch (error) {
        fail(error);
        // Flush the error before ending, so failed attachment is not mistaken for root attachment.
        socket.end();
        throw error;
      }
    };
    const handle = async (line: string) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(line);
        if (!message || typeof message !== "object" || typeof message.type !== "string") throw new Error("Invalid JSON frame");
      } catch (error) { fail(error); return; }
      if (message.type === "attach") {
        if (attachment) { fail(new Error("Already attached")); return; }
        if (message.taskId !== undefined && typeof message.taskId !== "string") { fail(new Error("Invalid task ID")); socket.end(); return; }
        attachment = attach(message.taskId);
        void attachment.catch(() => {});
        return;
      }
      if (!attachment) { fail(new Error("Attach before sending commands")); return; }
      let conversation: Conversation;
      try { conversation = await attachment; } catch { return; }
      if (stopped) return;
      const requestId = "requestId" in message ? message.requestId : undefined;
      try {
        switch (message.type) {
          case "start_task": {
            if (typeof message.content !== "string" || typeof requestId !== "string" || !requestId) throw new Error("Task content and requestId are required");
            const task = await tasks.start(String(conversation.id), { content: message.content, requestId: `client:${requestId}` }, context);
            send(socket, { type: "task_started", taskId: task.id, title: task.title, requestId });
            return;
          }
          case "input":
            await conversation.submit({ type: "input", content: message.content, whenBusy: message.whenBusy, requestId: message.requestId }, context);
            break;
          case "abort": await conversation.abort(context); return;
          case "configure": await conversation.configure({ model: message.model, thinkingLevel: message.thinkingLevel }, context); break;
          case "compact": await conversation.compact(message.instructions, context); break;
          case "reset": await conversation.reset(message.handoff, context); break;
          case "continue": await conversation.submit({ type: "continue", requestId: message.requestId }, context); break;
          case "entries":
            send(socket, { type: "entries_result", requestId: message.requestId, page: await conversation.entries(message.query, message.limit, undefined, context) });
            return;
          case "list_models": send(socket, { type: "models_result", requestId: message.requestId, models: await listModels() }); return;
          default: throw new Error("Unknown command");
        }
        if (requestId) send(socket, { type: "ack", requestId });
      } catch (error) { fail(error, requestId); }
    };
    socket.on("data", createLineParser(line => { void handle(line).catch(error => fail(error)); }));
  });
  return {
    server,
    disconnect() { for (const socket of clients) socket.destroy(); clients.clear(); },
  };
}
