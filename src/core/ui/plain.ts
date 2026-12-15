import { createInterface } from "node:readline";
import type { ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import type { BortClient } from "../client.js";

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    } else if (record.type === "toolCall" && typeof record.name === "string") {
      parts.push(`[tool:${record.name}]`);
    }
  }
  return parts.join("");
}

function formatEntry(entry: EntryRecord): string | undefined {
  const model = (entry as { model?: readonly Record<string, unknown>[] }).model;
  if (!Array.isArray(model) || model.length === 0) return undefined;

  const lines: string[] = [];
  for (const msg of model) {
    const role = typeof msg.role === "string" ? msg.role : entry.kind;
    if (role === "user") {
      const text = extractTextFromContent(msg.content).trim();
      if (text) lines.push(`you> ${text}`);
    } else if (role === "assistant") {
      const text = extractTextFromContent(msg.content).trim();
      if (text) lines.push(`bort> ${text}`);
    } else if (role === "toolResult") {
      const name = typeof msg.toolName === "string" ? msg.toolName : "tool";
      const isErr = msg.isError === true ? " (error)" : "";
      const text = extractTextFromContent(msg.content).trim();
      const preview = text.length > 200 ? `${text.slice(0, 200)}...` : text;
      lines.push(`[tool:${name}${isErr}] ${preview}`);
    }
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function liveText(live: LiveState | undefined): string {
  const msg = live?.generation?.message as { content?: unknown } | undefined;
  if (!msg) return "";
  return extractTextFromContent(msg.content);
}

/**
 * Plain-text terminal UI on top of BortClient.
 * Knows nothing about sockets or Pi Durable wire deltas—purely renders
 * ConversationView and forwards lines to client.send().
 */
export async function runPlainUI(client: BortClient): Promise<void> {
  const seenEntries = new Set<number>();
  let streamedLen = 0;
  let streamingActive = false;
  const seenToolOutput = new Map<string, number>();
  let lastFailureTaskId: number | undefined;

  const renderView = (view: ConversationView, isInitial: boolean) => {
    for (const entry of view.entries) {
      if (seenEntries.has(entry.id)) continue;
      seenEntries.add(entry.id);

      // If we were live-streaming this assistant message, finish the line instead of duplicating.
      const model = (entry as { model?: readonly Record<string, unknown>[] }).model;
      const isAssistant = Array.isArray(model) && model.some((m) => m.role === "assistant");
      if (!isInitial && isAssistant && streamingActive) {
        process.stdout.write("\n");
        streamingActive = false;
        streamedLen = 0;
        continue;
      }

      const formatted = formatEntry(entry);
      if (formatted) {
        console.log(formatted);
      }
    }

    const live = view.docs["pi.live"] as LiveState | undefined;

    // Stream live assistant text deltas.
    const text = liveText(live);
    if (text.length > streamedLen) {
      if (!streamingActive) {
        process.stdout.write("bort> ");
        streamingActive = true;
      }
      process.stdout.write(text.slice(streamedLen));
      streamedLen = text.length;
    } else if (live?.generation === undefined && streamingActive) {
      process.stdout.write("\n");
      streamingActive = false;
      streamedLen = 0;
    }

    // Stream live tool progress/output.
    const tools = live?.tools;
    if (Array.isArray(tools)) {
      for (const tool of tools) {
        const prevLen = seenToolOutput.get(tool.callId) ?? -1;
        if (prevLen === -1) {
          if (streamingActive) {
            process.stdout.write("\n");
            streamingActive = false;
            streamedLen = 0;
          }
          console.log(`[tool:${tool.name}] ${tool.status}...`);
          seenToolOutput.set(tool.callId, 0);
        }
        const out = tool.output ?? "";
        const recorded = seenToolOutput.get(tool.callId) ?? 0;
        if (out.length > recorded) {
          process.stdout.write(out.slice(recorded));
          seenToolOutput.set(tool.callId, out.length);
        }
      }
    }

    if (live?.runFailure && live.runFailure.taskId !== lastFailureTaskId) {
      lastFailureTaskId = live.runFailure.taskId;
      if (!isInitial) {
        const detail = live.runFailure.detail ? `: ${live.runFailure.detail}` : "";
        console.error(`[run failed: ${live.runFailure.reason}${detail}]`);
      }
    }
  };

  // Render initial history + any in-flight live state.
  renderView(client.getView(), true);

  const unsub = client.subscribe((view) => renderView(view, false));
  const unsubErr = client.onError((msg) => console.error(`[error] ${msg}`));

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });

  await new Promise<void>((resolve) => {
    let done = false;
    const detach = () => {
      if (done) return;
      done = true;
      unsub();
      unsubErr();
      rl.close();
      client.close();
      resolve();
    };

    client.onClose(() => {
      console.error("\n[disconnected from coordinator]");
      detach();
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const match = /^\/(\S+)(?:\s+(.*))?$/.exec(trimmed);
      if (match && ["login", "logout"].includes(match[1].toLowerCase())) {
        console.error(`/${match[1]} needs the full TUI; in a shell, run: bort login <provider>`);
        return;
      }
      if (match && client.getCommands().some(command => command.name === match[1].toLowerCase())) {
        void client.runCommand(match[1].toLowerCase(), match[2] ?? "")
          .then(result => console.log(result.message))
          .catch((err: unknown) => console.error(err instanceof Error ? err.message : String(err)));
        return;
      }
      client.send(trimmed);
    });

    // Ctrl+C / Ctrl+D detaches cleanly without stopping the coordinator.
    rl.on("SIGINT", () => {
      console.log("\n[detached]");
      detach();
    });
    rl.on("close", () => {
      detach();
    });
  });
}
