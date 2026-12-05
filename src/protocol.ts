import type { Op } from "@earendil-works/chord/delta";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  ConversationView,
  Cursor,
  EntryQuery,
  EntryRecord,
  ModelRef,
  Page,
} from "@earendil-works/pi-durable";

export interface ModelInfo {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number;
  readonly reasoning: boolean;
  readonly thinkingLevels: readonly ModelThinkingLevel[];
}

export type EntriesQuery = Omit<EntryQuery, "conversationId">;

export interface TaskInfo {
  readonly id: number;
  readonly title: string;
  readonly createdAt: number;
  readonly busy: boolean;
}

export type ClientMessage =
  | {
      /**
       * Must be the first frame: which conversation this connection watches and drives.
       * Without `conversationId` it is the main conversation; a task's number selects that task.
       */
      readonly type: "attach";
      readonly conversationId?: number;
    }
  | {
      /** Answered without attaching; for one-shot queries. */
      readonly type: "list_tasks";
      readonly requestId: string;
    }
  | {
      readonly type: "input";
      readonly content: string;
      readonly whenBusy?: "steer" | "followUp";
      readonly requestId: string;
    }
  | {
      readonly type: "abort";
    }
  | {
      readonly type: "configure";
      readonly model?: ModelRef;
      readonly thinkingLevel?: ModelThinkingLevel | null;
      readonly requestId: string;
    }
  | {
      readonly type: "compact";
      readonly instructions?: string;
      readonly requestId: string;
    }
  | {
      readonly type: "reset";
      readonly handoff?: string;
      readonly requestId: string;
    }
  | {
      readonly type: "continue";
      readonly requestId: string;
    }
  | {
      readonly type: "entries";
      readonly query: EntriesQuery;
      readonly limit: number;
      readonly requestId: string;
    }
  | {
      readonly type: "list_models";
      readonly requestId: string;
    };

export type ServerMessage =
  | {
      readonly type: "snapshot";
      readonly view: ConversationView;
      readonly models?: readonly ModelInfo[];
      /** Set when the attached conversation is a task. */
      readonly task?: { readonly id: number; readonly title: string; readonly host: string };
    }
  | {
      readonly type: "ops";
      readonly ops: readonly Op[];
    }
  | {
      readonly type: "ack";
      readonly requestId: string;
    }
  | {
      readonly type: "entries_result";
      readonly requestId: string;
      readonly page: Page<EntryRecord, Cursor>;
    }
  | {
      readonly type: "tasks_result";
      readonly requestId: string;
      readonly tasks: readonly TaskInfo[];
    }
  | {
      readonly type: "models_result";
      readonly requestId: string;
      readonly models: readonly ModelInfo[];
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly requestId?: string;
    };

export function encodeFrame(msg: ClientMessage | ServerMessage): string {
  return `${JSON.stringify(msg)}\n`;
}

export function createLineParser(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = "";
  return (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        onLine(line);
      }
      idx = buffer.indexOf("\n");
    }
  };
}
