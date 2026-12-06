import { ROOT_CONVERSATION_ID, section } from "@earendil-works/pi-durable";

// Coordinator identity survives removing any individual capability module.
export const coordinatorSection = section("coordinator", input =>
  input.conversationId === ROOT_CONVERSATION_ID ? "You are bort, the coordinator and main agent." : undefined,
);
