import type { Op } from "@earendil-works/chord/delta";
import type { ConversationView } from "@earendil-works/pi-durable";

export type ClientMessage =
  | {
      readonly type: "input";
      readonly content: string;
      readonly whenBusy?: "steer" | "followUp";
      readonly requestId: string;
    }
  | {
      readonly type: "abort";
    };

export type ServerMessage =
  | {
      readonly type: "snapshot";
      readonly view: ConversationView;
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
