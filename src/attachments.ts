import { createServer, type Socket } from "node:net";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { conversationId } from "./engine/conversation-id.js";
import type { HostCommand } from "./engine/addon.js";
import { createLineParser, encodeFrame, type ClientMessage, type ModelInfo, type ServerMessage } from "./protocol.js";

/** Generic conversation attachment; capability identities are resolved outside the engine. */
export async function resolveAttachment(harness: Harness, root: Conversation,
  id: string | undefined, context: Context): Promise<Conversation> {
  if (id === undefined) return root;
  const conversation = await harness.conversation(conversationId(id), context);
  if (!conversation) throw new Error(`Unknown conversation: ${id}`);
  return conversation;
}

function send(socket: Socket, message: ServerMessage): void {
  if (!socket.destroyed && socket.writable) socket.write(encodeFrame(message));
}

/** One socket is one conversation attachment. The daemon owns listening and shutdown. */
export function createAttachmentServer(options: {
  harness: Harness; root: Conversation; context: Context; commands?: Record<string, HostCommand>;
  listModels(): Promise<ModelInfo[]>;
}) {
  const { harness, root, context, listModels } = options;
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
    const attach = async (id?: string) => {
      try {
        const conversation = await resolveAttachment(harness, root, id, context);
        const watch = await conversation.watch(context);
        stopWatch = () => watch.stop().then(() => {});
        const models = await listModels();
        if (stopped) { await watch.stop(); return conversation; }
        const commands = Object.entries(options.commands ?? {}).flatMap(([name, command]) =>
          command.description ? [{ name, description: command.description }] : []);
        send(socket, { type: "snapshot", view: watch.value, models, protocolVersion: 3, commands });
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
        if (message.conversationId !== undefined && typeof message.conversationId !== "string") { fail(new Error("Invalid conversation ID")); socket.end(); return; }
        attachment = attach(message.conversationId);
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
          case "command": {
            if (typeof message.name !== "string" || typeof message.input !== "string" || typeof requestId !== "string" || !requestId) throw new Error("Invalid command request");
            const command = Object.hasOwn(options.commands ?? {}, message.name) ? options.commands![message.name] : undefined;
            if (!command) throw new Error(`Command is not installed: ${message.name}`);
            const result = await command.execute(message.input, conversation, requestId, context);
            send(socket, { type: "command_result", result, requestId });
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
