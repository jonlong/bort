import { randomUUID } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { applyImmutable } from "@earendil-works/chord/delta";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  ConversationTranscript,
  type ConversationView,
  type Cursor,
  type EntryRecord,
  type LiveState,
  type ModelRef,
  type Page,
  type TranscriptItem,
  type TranscriptView,
} from "@earendil-works/pi-durable";
import {
  createLineParser,
  encodeFrame,
  type ClientMessage,
  type EntriesQuery,
  type ModelInfo,
  type ServerMessage,
  type TaskInfo,
} from "./protocol.js";

/** The task a client is attached to, when it is not the main conversation. */
export type AttachedTask = { readonly id: number; readonly title: string; readonly host: string };

export type ViewListener = (view: ConversationView) => void;
export type TranscriptListener = (transcript: TranscriptView) => void;
export type ErrorListener = (message: string) => void;
export type CloseListener = () => void;
export type TranscriptGap = Extract<TranscriptItem, { kind: "gap" }>;

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

/**
 * UI-agnostic client for `bort serve`.
 * Connects to the Unix socket, maintains the live ConversationView + paged
 * ConversationTranscript by applying Pi Durable `watch()` delta ops, and
 * exposes control actions for any UI.
 */
export class BortClient {
  readonly #socket: Socket;
  readonly #transcript: ConversationTranscript;
  #view: ConversationView | undefined;
  #transcriptView: TranscriptView | undefined;
  #models: readonly ModelInfo[] = [];
  #task: AttachedTask | undefined;
  readonly #viewListeners = new Set<ViewListener>();
  readonly #transcriptListeners = new Set<TranscriptListener>();
  readonly #errorListeners = new Set<ErrorListener>();
  readonly #closeListeners = new Set<CloseListener>();
  readonly #pending = new Map<string, PendingRequest>();
  #readyResolve!: (view: ConversationView) => void;
  #readyReject!: (err: Error) => void;
  readonly #ready: Promise<ConversationView>;
  #settled = false;

  private constructor(socket: Socket) {
    this.#socket = socket;
    this.#transcript = new ConversationTranscript(
      (query, limit) => this.#fetchEntries(query, limit),
      { pageSize: 50 },
    );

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
        if (msg.models) {
          this.#models = msg.models;
        }
        this.#task = msg.task;
        this.#transcriptView = this.#transcript.merge(this.#view);
        if (!this.#settled) {
          this.#settled = true;
          this.#readyResolve(this.#view);
        }
        this.#emitView(this.#view);
        this.#emitTranscript(this.#transcriptView);
      } else if (msg.type === "ops") {
        if (!this.#view) return;
        this.#view = applyImmutable(this.#view, msg.ops);
        this.#transcriptView = this.#transcript.merge(this.#view);
        this.#emitView(this.#view);
        this.#emitTranscript(this.#transcriptView);
      } else if (msg.type === "ack") {
        const req = this.#pending.get(msg.requestId);
        if (req) {
          this.#pending.delete(msg.requestId);
          req.resolve(undefined);
        }
      } else if (msg.type === "entries_result") {
        const req = this.#pending.get(msg.requestId);
        if (req) {
          this.#pending.delete(msg.requestId);
          req.resolve(msg.page);
        }
      } else if (msg.type === "models_result") {
        this.#models = msg.models;
        const req = this.#pending.get(msg.requestId);
        if (req) {
          this.#pending.delete(msg.requestId);
          req.resolve(msg.models);
        }
      } else if (msg.type === "error") {
        if (msg.requestId) {
          const req = this.#pending.get(msg.requestId);
          if (req) {
            this.#pending.delete(msg.requestId);
            req.reject(new Error(msg.message));
            return;
          }
        }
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
      const closeErr = new Error("Connection closed");
      for (const req of this.#pending.values()) {
        req.reject(closeErr);
      }
      this.#pending.clear();
      if (!this.#settled) {
        this.#settled = true;
        this.#readyReject(new Error("Connection closed before initial snapshot"));
      }
      for (const fn of this.#closeListeners) fn();
    });
  }

  /** Attach to the main conversation, or to a task's conversation by its number. */
  static async connect(sockPath: string, options: { readonly taskId?: number } = {}): Promise<BortClient> {
    const socket = createConnection(sockPath);
    const client = new BortClient(socket);
    client.#write({ type: "attach", ...(options.taskId !== undefined ? { conversationId: options.taskId } : {}) });
    await client.#ready;
    return client;
  }

  /** One-shot: every task, oldest first. */
  static listTasks(sockPath: string): Promise<readonly TaskInfo[]> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(sockPath);
      const requestId = randomUUID();
      const parse = createLineParser((line) => {
        const msg = JSON.parse(line) as ServerMessage;
        if (msg.type === "tasks_result" && msg.requestId === requestId) {
          resolve(msg.tasks);
          socket.end();
        } else if (msg.type === "error") {
          reject(new Error(msg.message));
          socket.end();
        }
      });
      socket.on("data", parse);
      socket.once("error", reject);
      socket.once("close", () => reject(new Error("Connection closed")));
      socket.once("connect", () => socket.write(encodeFrame({ type: "list_tasks", requestId })));
    });
  }

  /** The task this client is attached to; undefined for the main conversation. */
  getTask(): AttachedTask | undefined {
    return this.#task;
  }

  getView(): ConversationView {
    if (!this.#view) {
      throw new Error("Client has not received initial snapshot");
    }
    return this.#view;
  }

  getTranscript(): TranscriptView {
    if (!this.#transcriptView) {
      throw new Error("Client has not received initial snapshot");
    }
    return this.#transcriptView;
  }

  getModels(): readonly ModelInfo[] {
    return this.#models;
  }

  isBusy(): boolean {
    const live = this.#view?.docs["pi.live"] as LiveState | undefined;
    return live?.run !== undefined;
  }

  subscribe(listener: ViewListener): () => void {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  }

  subscribeTranscript(listener: TranscriptListener): () => void {
    this.#transcriptListeners.add(listener);
    return () => this.#transcriptListeners.delete(listener);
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

  configure(change: { model?: ModelRef; thinkingLevel?: ModelThinkingLevel | null }): Promise<void> {
    return this.#request<void>((requestId) => ({
      type: "configure",
      model: change.model,
      thinkingLevel: change.thinkingLevel,
      requestId,
    }));
  }

  compact(instructions?: string): Promise<void> {
    return this.#request<void>((requestId) => ({
      type: "compact",
      instructions,
      requestId,
    }));
  }

  reset(handoff?: string): Promise<void> {
    return this.#request<void>((requestId) => ({
      type: "reset",
      handoff,
      requestId,
    }));
  }

  continueRun(): Promise<void> {
    return this.#request<void>((requestId) => ({
      type: "continue",
      requestId,
    }));
  }

  listModels(): Promise<readonly ModelInfo[]> {
    return this.#request<readonly ModelInfo[]>((requestId) => ({
      type: "list_models",
      requestId,
    }));
  }

  async loadEarlier(): Promise<TranscriptView> {
    const updated = await this.#transcript.loadEarlier(BACKGROUND_CONTEXT);
    this.#transcriptView = updated;
    this.#emitTranscript(updated);
    return updated;
  }

  async fillGap(gap: TranscriptGap): Promise<TranscriptView> {
    const updated = await this.#transcript.fillGap(gap, BACKGROUND_CONTEXT);
    this.#transcriptView = updated;
    this.#emitTranscript(updated);
    return updated;
  }

  close(): void {
    this.#socket.end();
  }

  #fetchEntries(query: EntriesQuery, limit: number): Promise<Page<EntryRecord, Cursor>> {
    return this.#request<Page<EntryRecord, Cursor>>((requestId) => ({
      type: "entries",
      query,
      limit,
      requestId,
    }));
  }

  #request<T>(build: (requestId: string) => ClientMessage): Promise<T> {
    const requestId = randomUUID();
    return new Promise<T>((resolve, reject) => {
      if (this.#socket.destroyed || !this.#socket.writable) {
        reject(new Error("Not connected to coordinator"));
        return;
      }
      this.#pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.#write(build(requestId));
    });
  }

  #write(msg: ClientMessage): void {
    if (!this.#socket.destroyed && this.#socket.writable) {
      this.#socket.write(encodeFrame(msg));
    }
  }

  #emitView(view: ConversationView): void {
    for (const fn of this.#viewListeners) fn(view);
  }

  #emitTranscript(transcript: TranscriptView): void {
    for (const fn of this.#transcriptListeners) fn(transcript);
  }

  #emitError(message: string): void {
    for (const fn of this.#errorListeners) fn(message);
  }
}
