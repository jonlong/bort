import { defineDoc, type Tx, type ConversationId, type DocumentReader } from "@earendil-works/pi-durable";

// Placement is independent of cwd: identical paths can exist on different hosts.
export const Placement = defineDoc<{ target: "local" | "worker"; workspace: string }>({
  kind: "bort.execution", version: 1, scope: "conversation", history: "latest", fork: "current",
  initial: () => ({ target: "local", workspace: "" }), checkpointWhen: () => true,
});

export async function placeOnWorker(tx: Tx, id: ConversationId, workspace: string): Promise<void> {
  Object.assign(await tx.doc(Placement, id), { target: "worker", workspace });
}

export type EnvironmentTarget = { conversationId: ConversationId; cwd?: string; read: DocumentReader };
