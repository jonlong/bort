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

export type ClientMessage =
  | { readonly type: "attach"; readonly conversationId?: string }
  | { readonly type: "command"; readonly name: string; readonly input: string; readonly requestId: string }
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

export type CommandResult = { message: string; data?: import("@earendil-works/chord/json").JsonValue };
export type CommandInfo = { name: string; description: string };

export type ServerMessage =
  | { readonly type: "command_result"; readonly result: CommandResult; readonly requestId: string }
  | { readonly type: "program_status"; readonly status?: import("./ui/program-status.js").ProgramStatus }
  | {
      readonly type: "snapshot";
      readonly view: ConversationView;
      readonly protocolVersion?: number;
      readonly commands?: readonly CommandInfo[];
      readonly programStatus?: import("./ui/program-status.js").ProgramStatus;
      readonly models?: readonly ModelInfo[];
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
