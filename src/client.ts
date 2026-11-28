import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { applyImmutable } from "@earendil-works/chord/delta";
import type { ConversationView, LiveState } from "@earendil-works/pi-durable";
import { createLineParser, encodeFrame, type ClientMessage, type ServerMessage } from "./protocol.js";

export type ViewListener = (view: ConversationView) => void;
export type ErrorListener = (message: string) => void;
export type CloseListener = () => void;

/**
 * UI-agnostic client for `bort serve`.
 * Connects to the Unix socket, maintains the live ConversationView by applying
 * Pi Durable `watch()` delta ops, and exposes simple actions for any UI.
 */
export class BortClient {
  readonly #socket: Socket;
  #view: ConversationView | undefined;
  readonly #viewListeners = new Set<ViewListener>();
  readonly #errorListeners = new Set<ErrorListener>();
  readonly #closeListeners = new Set<CloseListener>();
  #readyResolve!: (view: ConversationView) => void;
  #readyReject!: (err: Error) => void;
  readonly #ready: Promise<ConversationView>;
  #settled = false;

  private constructor(socket: Socket) {
    this.#socket = socket;
    this.#ready = new Promise<ConversationView>((resolve, reject) => {
      this.#readyResolve = resolve;
      this.#readyReject = reject;
    });

    const parse = createLineParser((line) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(line) as ServerMessage;
      } catch {
        this.#emitError("Received invalid JSON from coordinator");
        return;
      }

      if (msg.type === "snapshot") {
        this.#view = msg.view;
        if (!this.#settled) {
          this.#settled = true;
          this.#readyResolve(this.#view);
        }
        this.#emitView(this.#view);
      } else if (msg.type === "ops") {
        if (!this.#view) return;
        this.#view = applyImmutable(this.#view, msg.ops);
        this.#emitView(this.#view);
      } else if (msg.type === "error") {
        if (!this.#settled) {
          this.#settled = true;
          this.#readyReject(new Error(msg.message));
        }
        this.#emitError(msg.message);
      }
    });

    socket.on("data", parse);
    socket.on("error", (err) => {
      if (!this.#settled) {
        this.#settled = true;
        this.#readyReject(err);
      } else {
        this.#emitError(err.message);
      }
    });
    socket.on("close", () => {
      if (!this.#settled) {
        this.#settled = true;
        this.#readyReject(new Error("Connection closed before initial snapshot"));
      }
      for (const fn of this.#closeListeners) fn();
    });
  }

  static async connect(sockPath: string): Promise<BortClient> {
    const socket = createConnection(sockPath);
    const client = new BortClient(socket);
    await client.#ready;
    return client;
  }

  getView(): ConversationView {
    if (!this.#view) {
      throw new Error("Client has not received initial snapshot");
    }
    return this.#view;
  }

  isBusy(): boolean {
    const live = this.#view?.docs["pi.live"] as LiveState | undefined;
    return live?.run !== undefined;
  }

  subscribe(listener: ViewListener): () => void {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  }

  onError(listener: ErrorListener): () => void {
    this.#errorListeners.add(listener);
    return () => this.#errorListeners.delete(listener);
  }

  onClose(listener: CloseListener): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  send(content: string, whenBusy?: "steer" | "followUp"): string {
    const requestId = randomUUID();
    const effectiveWhenBusy = whenBusy ?? (this.isBusy() ? "steer" : "followUp");
    this.#write({
      type: "input",
      content,
      whenBusy: effectiveWhenBusy,
      requestId,
    });
    return requestId;
  }

  abort(): void {
    this.#write({ type: "abort" });
  }

  close(): void {
    this.#socket.end();
  }

  #write(msg: ClientMessage): void {
    if (!this.#socket.destroyed && this.#socket.writable) {
      this.#socket.write(encodeFrame(msg));
    }
  }

  #emitView(view: ConversationView): void {
    for (const fn of this.#viewListeners) fn(view);
  }

  #emitError(message: string): void {
    for (const fn of this.#errorListeners) fn(message);
  }
}
