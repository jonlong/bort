import type { AgentState, ConversationView, EntryRecord, LiveState, UsageState } from "@earendil-works/pi-durable";
import {
  Box,
  Container,
  Editor,
  type EditorTheme,
  Markdown,
  type MarkdownTheme,
  matchesKey,
  ProcessTerminal,
  ScrollView,
  Spacer,
  Text,
  TuiAltScreen,
  VStack,
} from "@earendil-works/pi-tui";
import type { BortClient } from "../client.js";

// Cinder Peak palette (24-bit ANSI helpers)
const fg = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (s: string) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
};

const bg = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (s: string) => `\x1b[48;2;${r};${g};${b}m${s}\x1b[49m`;
};

const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
const italic = (s: string) => `\x1b[3m${s}\x1b[23m`;
const strike = (s: string) => `\x1b[9m${s}\x1b[29m`;
const underline = (s: string) => `\x1b[4m${s}\x1b[24m`;

const palette = {
  text: fg("#DDCCC6"),
  bright: fg("#F2E7E3"),
  muted: fg("#C0B0AB"),
  dim: fg("#6D5A58"),
  ember: fg("#FF6B4A"),
  red: fg("#F25C4A"),
  green: fg("#97AD72"),
  yellow: fg("#F0A04F"),
  blue: fg("#9188C4"),
  cyan: fg("#8FB2A8"),
  userBg: bg("#2E1C1E"),
  toolPendingBg: bg("#231A1B"),
  toolSuccessBg: bg("#20261D"),
  toolErrorBg: bg("#301A19"),
};

const markdownTheme: MarkdownTheme = {
  heading: (s) => bold(palette.yellow(s)),
  link: (s) => underline(palette.cyan(s)),
  linkUrl: (s) => palette.muted(s),
  code: (s) => palette.cyan(s),
  codeBlock: (s) => palette.green(s),
  codeBlockBorder: (s) => palette.dim(s),
  quote: (s) => italic(palette.muted(s)),
  quoteBorder: (s) => palette.dim(s),
  hr: (s) => palette.dim(s),
  listBullet: (s) => palette.muted(s),
  bold,
  italic,
  strikethrough: strike,
  underline,
};

const editorTheme: EditorTheme = {
  borderColor: (s) => palette.ember(s),
  selectList: {
    selectedPrefix: (s) => palette.ember(s),
    selectedText: (s) => bold(palette.bright(s)),
    description: (s) => palette.muted(s),
    scrollInfo: (s) => palette.dim(s),
    noMatch: (s) => palette.dim(s),
  },
};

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
      parts.push(`\n\`[tool:${record.name}]\``);
    }
  }
  return parts.join("");
}

function liveText(live: LiveState | undefined): string {
  const msg = live?.generation?.message as { content?: unknown } | undefined;
  if (!msg) return "";
  return extractTextFromContent(msg.content);
}

function buildFooter(view: ConversationView, busy: boolean, statusMsg?: string): string {
  const agent = view.docs["pi.agent"] as AgentState | undefined;
  const usage = view.docs["pi.usage"] as UsageState | undefined;

  const model = agent?.model ? `${agent.model.provider}/${agent.model.modelId}` : "unknown";
  const state = busy ? palette.yellow("● working") : palette.green("● idle");

  const tokens = usage?.models
    ? Object.values(usage.models).reduce((sum, u) => sum + (u.totalTokens ?? 0), 0)
    : 0;
  const tokenPart = tokens > 0 ? `  ${palette.dim(`${tokens.toLocaleString()} tok`)}` : "";
  const msgPart = statusMsg ? `  ${palette.red(statusMsg)}` : "";
  const hints = palette.dim("Enter send · Esc abort · ^C detach");

  return ` ${state}  ${palette.blue(model)}${tokenPart}${msgPart}  ${hints}`;
}

function renderEntryComponents(entry: EntryRecord, target: Container): void {
  const model = (entry as { model?: readonly Record<string, unknown>[] }).model;
  if (!Array.isArray(model) || model.length === 0) return;

  for (const msg of model) {
    const role = typeof msg.role === "string" ? msg.role : entry.kind;
    if (role === "user") {
      const text = extractTextFromContent(msg.content).trim();
      if (!text) continue;
      const box = new Box(1, 0, palette.userBg);
      box.addChild(new Text(palette.bright(text), 0, 0));
      target.addChild(box);
      target.addChild(new Spacer(1));
    } else if (role === "assistant") {
      const text = extractTextFromContent(msg.content).trim();
      if (!text) continue;
      target.addChild(new Markdown(text, 1, 0, markdownTheme, { color: palette.text }));
      target.addChild(new Spacer(1));
    } else if (role === "toolResult") {
      const name = typeof msg.toolName === "string" ? msg.toolName : "tool";
      const isErr = msg.isError === true;
      const text = extractTextFromContent(msg.content).trim();
      const preview = text.length > 300 ? `${text.slice(0, 300)}…` : text;
      const label = isErr ? bold(palette.red(name)) : bold(palette.green(name));
      const box = new Box(1, 0, isErr ? palette.toolErrorBg : palette.toolSuccessBg);
      box.addChild(new Text(`${label}${preview ? `\n${palette.muted(preview)}` : ""}`, 0, 0));
      target.addChild(box);
      target.addChild(new Spacer(1));
    }
  }
}

/**
 * Minimal Pi TUI client plugged into BortClient.
 * Knows nothing about sockets or Pi Durable wire deltas—purely renders
 * ConversationView and forwards user actions to BortClient.
 */
export async function runTui(client: BortClient): Promise<void> {
  const terminal = new ProcessTerminal();
  const tui = new TuiAltScreen(terminal, undefined, undefined, { mouse: true, wheelScrollLines: "auto" });

  const transcript = new Container();
  const scrollView = new ScrollView(transcript, {
    follow: "end",
    primary: true,
    scrollbar: "auto",
    scrollbarTrackStyle: palette.dim,
    scrollbarThumbStyle: palette.muted,
  });

  const editor = new Editor(tui, editorTheme, { paddingX: 1 });
  const footer = new Text("", 0, 0);

  const layout = new VStack([
    { component: scrollView, grow: 1, basis: 0 },
    { component: editor, basis: "auto" },
    { component: footer, basis: 1 },
  ]);

  tui.setLayoutRoot(layout);
  tui.setFocus(editor);

  let statusMsg: string | undefined;

  const syncView = (view: ConversationView) => {
    transcript.clear();

    if (view.entries.length === 0) {
      transcript.addChild(new Text(palette.dim("No messages yet. Type below to talk to bort."), 1, 1));
    } else {
      for (const entry of view.entries) {
        renderEntryComponents(entry, transcript);
      }
    }

    const live = view.docs["pi.live"] as LiveState | undefined;

    // Live streaming assistant partial
    const partial = liveText(live);
    if (partial) {
      transcript.addChild(new Markdown(partial, 1, 0, markdownTheme, { color: palette.text }));
      transcript.addChild(new Spacer(1));
    }

    // Live running tools
    if (Array.isArray(live?.tools)) {
      for (const tool of live.tools) {
        const header = bold(palette.yellow(`${tool.name} (${tool.status}…)`));
        const out = tool.output?.trim();
        const body = out ? `\n${palette.muted(out.slice(-400))}` : "";
        const box = new Box(1, 0, palette.toolPendingBg);
        box.addChild(new Text(`${header}${body}`, 0, 0));
        transcript.addChild(box);
        transcript.addChild(new Spacer(1));
      }
    }

    // Last run failure
    if (live?.runFailure) {
      const detail = live.runFailure.detail ? `: ${live.runFailure.detail}` : "";
      transcript.addChild(new Text(palette.red(`[run failed: ${live.runFailure.reason}${detail}]`), 1, 0));
    }

    footer.setText(buildFooter(view, client.isBusy(), statusMsg));
    tui.requestRender();
  };

  editor.onSubmit = (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    statusMsg = undefined;
    editor.addToHistory(trimmed);
    client.send(trimmed);
    tui.requestRender();
  };

  await new Promise<void>((resolve) => {
    let done = false;
    const detach = () => {
      if (done) return;
      done = true;
      unsubView();
      unsubErr();
      unsubClose();
      tui.stop();
      client.close();
      resolve();
    };

    const unsubView = client.subscribe((view) => syncView(view));
    const unsubErr = client.onError((msg) => {
      statusMsg = msg;
      footer.setText(buildFooter(client.getView(), client.isBusy(), statusMsg));
      tui.requestRender();
    });
    const unsubClose = client.onClose(() => {
      detach();
    });

    tui.addInputListener((data) => {
      if (matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+d")) {
        detach();
        return { consume: true };
      }
      if (matchesKey(data, "escape") && client.isBusy()) {
        client.abort();
        return { consume: true };
      }
      return undefined;
    });

    tui.start();
    syncView(client.getView());
  });
}
