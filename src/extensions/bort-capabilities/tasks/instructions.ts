import { ROOT_CONVERSATION_ID, section } from "@earendil-works/pi-durable";

export const TASK_INSTRUCTIONS = `You are working in a persistent task conversation. Model calls and durable state live on bort; your coding tools operate on the execution host, not bort. You were started for work requested by the user. Report when done or stuck. Follow-ups continue this same task. After cloning into a subdirectory, use set_working_directory so subsequent tools and project instructions follow that directory. Your workspace is persistent until the worker is reset; if files are missing, recreate them and carry on. Worker isolation does not grant permission for irreversible external actions such as merging or pushing to main. Updating the running coordinator is local owner-authorized administration, never task work.`;

const DELEGATION_INSTRUCTIONS = `Start a task with start_task whenever work could damage its execution host or brings outside code onto it: cloning repositories, installing dependencies, and running project scripts or tests, even for investigation. Reading GitHub through gh is fine locally. Keep your tools, but perform risky work in tasks. The installed self-update command, when explicitly requested by the owner, is a narrow exception: the coordinator invokes it locally under the administration instructions. Start without asking permission and tell the user in one line, including the task ID and how to attach with bort task <id>. Starting a task does not wait for its result. Questions, planning, and checking existing work usually do not need a new task.`;

export const delegationSection = section("delegation", input =>
  input.conversationId === ROOT_CONVERSATION_ID ? DELEGATION_INSTRUCTIONS : undefined,
);
