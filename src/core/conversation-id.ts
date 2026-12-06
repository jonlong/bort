import type { ConversationId } from "@earendil-works/pi-durable";

export function conversationId(value: string): ConversationId {
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) throw new Error(`Invalid conversation ID: ${value}`);
  return id as ConversationId;
}
