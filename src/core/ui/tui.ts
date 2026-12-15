import type {
  AssistantMessage,
  ImageContent,
  ModelThinkingLevel,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import {
  CompactionEntry,
  ResetEntry,
  ToolResultEntry,
  type AgentState,
  type EntryRecord,
  type InboxState,
  type LiveState,
  type NestedToolSlot,
  type TranscriptView,
  type UsageState,
} from "@earendil-works/pi-durable";
import {
  Box,
  CombinedAutocompleteProvider,
  type Component,
  Container,
  Editor,
  type EditorTheme,
  type Focusable,
  fuzzyFilter,
  HStack,
  Input,
  Loader,
  Markdown,
  type MarkdownTheme,
  matchesKey,
  ProcessTerminal,
  type ProgramStatus,
  replaceControlCharacters,
  ScrollView,
  type SelectItem,
  SelectList,
  type SlashCommand,
  Spacer,
  Text,
  TuiAltScreen,
  visibleWidth,
  VStack,
} from "@earendil-works/pi-tui";
import type { BortClient } from "../client.js";
import { findLoginProvider, type Accounts } from "../login.js";
import type { ModelInfo } from "../protocol.js";
import { chooseProvider, loginInDialog, type LoginStyle } from "./tui-login.js";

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
  thinkingBg: bg("#1E1A22"),
  toolPendingBg: bg("#231A1B"),
  toolSuccessBg: bg("#20261D"),
  toolErrorBg: bg("#301A19"),
  noticeBg: bg("#241F22"),
  inboxBg: bg("#261E1B"),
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

const loginStyle: LoginStyle = {
  background: palette.noticeBg,
  title: (s) => bold(palette.bright(s)),
  text: palette.text,
  dim: palette.dim,
  accent: palette.cyan,
  warn: palette.yellow,
  selectList: editorTheme.selectList,
};

const LOGIN_COMMANDS: SlashCommand[] = [
  { name: "login", description: "Sign in to a model provider (/login [provider])" },
  { name: "logout", description: "Remove a provider's stored sign-in (/logout [provider])" },
];

const DEFAULT_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const THINKING_DESCRIPTIONS: Record<ModelThinkingLevel, string> = {
  off: "No reasoning",
  minimal: "Very brief reasoning (~1k tokens)",
  low: "Light reasoning (~2k tokens)",
  medium: "Moderate reasoning (~8k tokens)",
  high: "Deep reasoning (~16k tokens)",
  xhigh: "Extra-high reasoning (~32k tokens)",
  max: "Maximum reasoning",
};

// Typed accessors for Pi Durable's built-in conversation documents (`view.docs` is `Record<string, JsonObject>`).
const getAgent = (view: TranscriptView): AgentState | undefined =>
  view.docs["pi.agent"] as AgentState | undefined;
const getLive = (view: TranscriptView): LiveState | undefined =>
  view.docs["pi.live"] as LiveState | undefined;
const getUsage = (view: TranscriptView): UsageState | undefined =>
  view.docs["pi.usage"] as UsageState | undefined;
const getInbox = (view: TranscriptView): InboxState | undefined =>
  view.docs["pi.inbox"] as InboxState | undefined;

type AssistantContentPart = TextContent | ThinkingContent | ToolCall | ImageContent;
type TextOrImageContent = string | readonly (TextContent | ImageContent)[];

interface RenderOptions {
  readonly toolsExpanded: boolean;
  readonly thinkingExpanded: boolean;
  readonly toolCalls: ReadonlyMap<string, { name: string; arguments: Record<string, unknown> }>;
}

function collectToolCalls(
  view: TranscriptView,
): Map<string, { name: string; arguments: Record<string, unknown> }> {
  const map = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const scanContent = (content: readonly AssistantContentPart[]) => {
    for (const part of content) {
      if (part.type === "toolCall") {
        map.set(part.id, { name: part.name, arguments: part.arguments });
      }
    }
  };
  for (const item of view.items) {
    if (item.kind !== "entry" || !item.entry.model) continue;
    for (const msg of item.entry.model) {
      if (msg.role === "assistant") scanContent(msg.content);
    }
  }
  const partialMsg = getLive(view)?.generation?.message;
  if (partialMsg) scanContent(partialMsg.content);
  return map;
}

function formatToolHeader(
  name: string,
  args: Record<string, unknown> | undefined,
  expanded: boolean,
): string {
  const record = args ?? {};
  if (name === "bash" && typeof record.command === "string") {
    const cmd = record.command.trim();
    const shown = !expanded && cmd.length > 140 ? `${cmd.slice(0, 140)}…` : cmd;
    return bold(palette.bright(`$ ${shown}`));
  }
  if (name === "read" && typeof record.path === "string") {
    const range: string[] = [];
    if (typeof record.offset === "number") range.push(`offset=${record.offset}`);
    if (typeof record.limit === "number") range.push(`limit=${record.limit}`);
    const suffix = range.length > 0 ? palette.dim(` (${range.join(", ")})`) : "";
    return `${bold(palette.cyan("read"))} ${palette.bright(record.path)}${suffix}`;
  }
  if (name === "write" && typeof record.path === "string") {
    const lines = typeof record.content === "string" ? record.content.split("\n").length : 0;
    return `${bold(palette.cyan("write"))} ${palette.bright(record.path)} ${palette.dim(`(${lines} lines)`)}`;
  }
  if (name === "edit" && typeof record.path === "string") {
    const count = Array.isArray(record.edits) ? record.edits.length : 1;
    return `${bold(palette.cyan("edit"))} ${palette.bright(record.path)} ${palette.dim(`(${count} edit${count === 1 ? "" : "s"})`)}`;
  }
  if (name === "codemode" && typeof record.code === "string") {
    const code = record.code.trim();
    if (expanded) return `${bold(palette.cyan("codemode"))}\n${palette.muted(code)}`;
    const firstLine = code.split("\n")[0] ?? "";
    const lineCount = code.split("\n").length;
    const summary = lineCount > 1 ? `${firstLine.slice(0, 90)}… (${lineCount} lines)` : firstLine.slice(0, 110);
    return `${bold(palette.cyan("codemode"))} ${palette.muted(summary)}`;
  }
  const serialized = JSON.stringify(record);
  if (!serialized || serialized === "{}") return bold(palette.cyan(name));
  const shown = !expanded && serialized.length > 120 ? `${serialized.slice(0, 120)}…` : serialized;
  return `${bold(palette.cyan(name))} ${palette.muted(shown)}`;
}

function formatDuration(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return undefined;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function extractPlainText(content: TextOrImageContent): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      parts.push(part.text);
    }
  }
  return parts.join("");
}

function renderDiffText(diff: string, expanded: boolean): string {
  const rawLines = diff.split("\n");
  const maxLines = expanded ? rawLines.length : 16;
  const shown = rawLines.slice(0, maxLines).map((line) => {
    if (line.startsWith("+") || /^\s*\d*\s*\+/.test(line)) {
      return palette.green(line);
    }
    if (line.startsWith("-") || /^\s*\d*\s*-/.test(line)) {
      return palette.red(line);
    }
    return palette.dim(line);
  });
  if (!expanded && rawLines.length > maxLines) {
    shown.push(palette.dim(`… (${rawLines.length - maxLines} more diff lines · ^O expand)`));
  }
  return shown.join("\n");
}

function formatCollapsedOutput(text: string, expanded: boolean, maxLines = 8, maxChars = 600): string {
  if (expanded) return text;
  const lines = text.split("\n");
  if (lines.length <= maxLines && text.length <= maxChars) {
    return text;
  }
  let preview = lines.slice(0, maxLines).join("\n");
  if (preview.length > maxChars) {
    preview = `${preview.slice(0, maxChars)}…`;
  }
  const remaining = Math.max(0, lines.length - maxLines);
  const suffix =
    remaining > 0
      ? `\n… (${remaining} more line${remaining === 1 ? "" : "s"} · ^O expand)`
      : "\n… (truncated · ^O expand)";
  return `${preview}${palette.dim(suffix)}`;
}

function renderThinkingBlock(thinking: string, target: Container, expanded: boolean): void {
  const trimmed = thinking.trim();
  if (!trimmed) return;
  if (!expanded) {
    const lines = trimmed.split("\n").length;
    target.addChild(
      new Text(italic(palette.dim(`Thinking… (${lines} line${lines === 1 ? "" : "s"} · ^T expand)`)), 1, 0),
    );
  } else {
    target.addChild(
      new Markdown(trimmed, 1, 0, markdownTheme, { color: (s) => italic(palette.dim(s)) }),
    );
  }
  target.addChild(new Spacer(1));
}

function renderAssistantContent(
  content: AssistantMessage["content"],
  target: Container,
  opts: RenderOptions,
): void {
  for (const part of content) {
    if (part.type === "thinking") {
      renderThinkingBlock(part.thinking, target, opts.thinkingExpanded);
    } else if (part.type === "text") {
      const trimmed = part.text.trim();
      if (trimmed) {
        target.addChild(new Markdown(trimmed, 1, 0, markdownTheme, { color: palette.text }));
        target.addChild(new Spacer(1));
      }
    }
  }
}

function getDiffFromDetails(details: unknown): string | undefined {
  if (details && typeof details === "object" && "diff" in details && typeof details.diff === "string") {
    return details.diff;
  }
  return undefined;
}

function renderEntryComponents(entry: EntryRecord, target: Container, opts: RenderOptions): void {
  if (CompactionEntry.is(entry)) {
    const firstMsg = entry.model?.[0];
    const summary = firstMsg?.role === "user" ? extractPlainText(firstMsg.content).trim() : "";
    const box = new Box(1, 1, palette.noticeBg);
    const body = summary
      ? `\n\n${palette.muted(formatCollapsedOutput(summary, opts.toolsExpanded, 4, 280))}`
      : "";
    box.addChild(new Text(`${bold(palette.blue("─── Context compacted ───"))}${body}`, 0, 0));
    target.addChild(box);
    target.addChild(new Spacer(1));
    return;
  }

  if (ResetEntry.is(entry)) {
    const firstMsg = entry.model?.[0];
    const handoff = firstMsg?.role === "user" ? extractPlainText(firstMsg.content).trim() : "";
    const box = new Box(1, 1, palette.noticeBg);
    const body = handoff ? `\n\n${palette.muted(handoff)}` : "";
    box.addChild(new Text(`${bold(palette.yellow("─── New context (reset) ───"))}${body}`, 0, 0));
    target.addChild(box);
    target.addChild(new Spacer(1));
    return;
  }

  if (ToolResultEntry.is(entry)) {
    const msg = entry.model?.[0];
    if (!msg || msg.role !== "toolResult") return;

    const call = opts.toolCalls.get(msg.toolCallId);
    const name = msg.toolName || call?.name || "tool";
    const diff = getDiffFromDetails(msg.details);

    // Pi Durable appends rendered diagnostics as the trailing item of `msg.content`
    // while preserving structured diagnostics in `entry.data.diagnostics`.
    const diagnostics = Array.isArray(entry.data?.diagnostics) ? entry.data.diagnostics : [];
    const outputContent = diagnostics.length > 0 ? msg.content.slice(0, -1) : msg.content;
    const outputText = extractPlainText(outputContent).trim();

    const sections: string[] = [formatToolHeader(name, call?.arguments, opts.toolsExpanded)];

    if (diff && !msg.isError) {
      sections.push(renderDiffText(diff, opts.toolsExpanded));
    } else if (outputText) {
      sections.push(palette.muted(formatCollapsedOutput(outputText, opts.toolsExpanded)));
    }

    if (diagnostics.length > 0) {
      const diagLines = diagnostics.map((d) =>
        d.severity === "error"
          ? palette.red(d.message)
          : d.severity === "warn"
            ? palette.yellow(d.message)
            : palette.dim(d.message),
      );
      sections.push(diagLines.join("\n"));
    }

    const dur = formatDuration(msg.durationMs);
    if (dur) {
      sections.push(palette.dim(`Took ${dur}`));
    }

    const box = new Box(1, 1, msg.isError ? palette.toolErrorBg : palette.toolSuccessBg);
    box.addChild(new Text(sections.join("\n\n"), 0, 0));
    target.addChild(box);
    target.addChild(new Spacer(1));
    return;
  }

  if (!entry.model || entry.model.length === 0) return;

  for (const msg of entry.model) {
    if (msg.role === "user") {
      const text = extractPlainText(msg.content).trim();
      if (!text) continue;
      const box = new Box(1, 1, palette.userBg);
      box.addChild(new Text(palette.bright(text), 0, 0));
      target.addChild(box);
      target.addChild(new Spacer(1));
    } else if (msg.role === "assistant") {
      renderAssistantContent(msg.content, target, opts);
    }
  }
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function estimateContextUsage(
  view: TranscriptView,
  models: readonly ModelInfo[],
): { pct: number; window: number } | undefined {
  const agent = getAgent(view);
  const currentModel = agent?.model
    ? models.find((m) => m.provider === agent.model?.provider && m.id === agent.model?.modelId)
    : undefined;
  const ctxWindow = currentModel?.contextWindow;
  if (!ctxWindow || ctxWindow <= 0) return undefined;

  for (let i = view.items.length - 1; i >= 0; i--) {
    const item = view.items[i];
    if (item?.kind !== "entry") continue;
    if (ResetEntry.is(item.entry)) break;
    const messages = item.entry.model;
    if (!messages) continue;
    for (let j = messages.length - 1; j >= 0; j--) {
      const msg = messages[j];
      if (msg?.role !== "assistant") continue;
      const used =
        msg.usage.totalTokens ??
        msg.usage.input + msg.usage.output + msg.usage.cacheRead + msg.usage.cacheWrite;
      if (used > 0) {
        return { pct: Math.min(100, (used / ctxWindow) * 100), window: ctxWindow };
      }
    }
  }
  return undefined;
}

function buildInboxText(inbox: InboxState | undefined): string {
  const items = inbox?.items;
  if (!Array.isArray(items) || items.length === 0) return "";
  const lines: string[] = [];
  for (const item of items) {
    if (item.mode === "write") continue;
    const badge =
      item.mode === "steer"
        ? bold(palette.ember("[steer]"))
        : bold(palette.cyan("[follow-up]"));
    const preview = extractPlainText(item.content).trim().replace(/\s+/g, " ");
    const clipped = preview.length > 100 ? `${preview.slice(0, 100)}…` : preview;
    lines.push(` ${badge} ${palette.muted(clipped)}`);
  }
  return lines.join("\n");
}

function buildFooterParts(
  view: TranscriptView,
  models: readonly ModelInfo[],
  statusMsg?: string,
  statusKind: "info" | "error" = "info",
): { cwd: string; left: string; right: string } {
  const agent = getAgent(view);
  const usage = getUsage(view);
  const live = getLive(view);

  const cwd = palette.dim(agent?.cwd ?? "");

  let inputTok = 0;
  let outputTok = 0;
  let cacheReadTok = 0;
  if (usage?.models) {
    for (const u of Object.values(usage.models)) {
      inputTok += u.input ?? 0;
      outputTok += u.output ?? 0;
      cacheReadTok += u.cacheRead ?? 0;
    }
  }

  const stats: string[] = [];
  if (inputTok > 0 || outputTok > 0) {
    stats.push(`↑${formatCompactTokens(inputTok)} ↓${formatCompactTokens(outputTok)}`);
  }
  if (cacheReadTok > 0) {
    stats.push(`R${formatCompactTokens(cacheReadTok)}`);
  }

  const ctx = estimateContextUsage(view, models);
  if (ctx) {
    const ctxText = `${ctx.pct.toFixed(1)}%/${formatCompactTokens(ctx.window)}`;
    stats.push(ctx.pct >= 80 ? palette.red(ctxText) : ctxText);
  }

  if (Array.isArray(live?.compactions) && live.compactions.length > 0) {
    stats.push(palette.yellow("compacting…"));
  }

  if (statusMsg) {
    stats.push(statusKind === "error" ? palette.red(statusMsg) : palette.cyan(statusMsg));
  }

  const left = palette.dim(stats.join("  "));

  const modelId = agent?.model?.modelId ?? "unknown";
  const thinking = agent?.thinkingLevel && agent.thinkingLevel !== "off" ? ` • ${agent.thinkingLevel}` : "";
  const right = `${palette.dim(`${modelId}${thinking}`)} `;

  return { cwd, left, right };
}

const SLASH_COMMANDS: SlashCommand[] = [
  { name: "model", description: "List models or switch model (/model <id>)" },
  { name: "thinking", description: "Show or set thinking level (/thinking <off|minimal|low|medium|high|xhigh|max>)" },
  { name: "compact", description: "Compact context (/compact [instructions])" },
  { name: "new", description: "Start a fresh context (/new [handoff])" },
  { name: "continue", description: "Resume an interrupted/failed run" },
  { name: "earlier", description: "Load earlier transcript history" },
  { name: "hotkeys", description: "Show keyboard shortcuts and commands" },
];

const hotkeysHelp = (commands: readonly SlashCommand[]) => [
  bold(palette.bright("Keyboard shortcuts (native pi defaults)")),
  `  ${palette.cyan("Enter")}         Send message (or steer while busy)`,
  `  ${palette.cyan("Alt+Enter")}     Queue follow-up message while busy`,
  `  ${palette.cyan("Shift+Enter")}   Insert newline (or Ctrl+J)`,
  `  ${palette.cyan("Esc")}           Abort active run or manual compaction`,
  `  ${palette.cyan("Ctrl+L")}        Open interactive model picker`,
  `  ${palette.cyan("Ctrl+O")}        Expand / collapse tool output & diffs`,
  `  ${palette.cyan("Ctrl+T")}        Expand / collapse thinking blocks`,
  `  ${palette.cyan("Shift+Tab")}     Cycle thinking level`,
  `  ${palette.cyan("Ctrl+C")}        Clear editor, or detach when empty`,
  `  ${palette.cyan("Ctrl+D")}        Detach (bort serve keeps running)`,
  "",
  bold(palette.bright("Slash commands")),
  ...commands.map((c) => `  ${palette.cyan(`/${c.name.padEnd(11)}`)} ${palette.muted(c.description ?? "")}`),
].join("\n");

class ModelPickerOverlay implements Component, Focusable {
  readonly capturesViewportInput = true;
  readonly #allModels: readonly ModelInfo[];
  readonly #currentId: string | undefined;
  readonly #input: Input;
  readonly #box: Box;
  readonly #listContainer: Container;
  #list: SelectList;
  #focused = false;
  readonly #onSelect: (model: ModelInfo) => void;
  readonly #onCancel: () => void;

  constructor(
    models: readonly ModelInfo[],
    currentId: string | undefined,
    onSelect: (model: ModelInfo) => void,
    onCancel: () => void,
  ) {
    this.#allModels = models;
    this.#currentId = currentId;
    this.#onSelect = onSelect;
    this.#onCancel = onCancel;

    this.#input = new Input({
      prompt: palette.ember("❯ "),
      placeholder: "Type to filter models…",
      placeholderStyle: palette.dim,
    });
    this.#listContainer = new Container();
    this.#list = this.#buildList(models, true);
    this.#listContainer.addChild(this.#list);

    this.#box = new Box(1, 1, palette.noticeBg);
    this.#box.addChild(
      new Text(
        `${bold(palette.bright("Select model"))}  ${palette.dim("↑↓ navigate · Enter select · Esc cancel")}`,
        0,
        0,
      ),
    );
    this.#box.addChild(new Spacer(1));
    this.#box.addChild(this.#input);
    this.#box.addChild(new Spacer(1));
    this.#box.addChild(this.#listContainer);
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    this.#input.focused = value;
  }

  #buildList(models: readonly ModelInfo[], preselectCurrent: boolean): SelectList {
    const items: SelectItem[] = models.map((m) => {
      const ctx = `${Math.round(m.contextWindow / 1000)}k`;
      const reason = m.reasoning ? " · reasoning" : "";
      const active = m.id === this.#currentId ? " ●" : "";
      return {
        value: `${m.provider}/${m.id}`,
        label: `${m.id}${active}`,
        description: `${m.provider} · ${ctx}${reason}`,
      };
    });
    const list = new SelectList(items, 12, editorTheme.selectList);
    if (preselectCurrent) {
      const currentIdx = models.findIndex((m) => m.id === this.#currentId);
      if (currentIdx >= 0) {
        list.setSelectedIndex(currentIdx);
      }
    }
    list.onSelect = (item) => {
      const chosen = this.#allModels.find((m) => `${m.provider}/${m.id}` === item.value);
      if (chosen) {
        this.#onSelect(chosen);
      }
    };
    list.onCancel = () => {
      this.#onCancel();
    };
    return list;
  }

  #applyFilter(): void {
    const query = this.#input.getValue().trim();
    const filtered = query
      ? fuzzyFilter([...this.#allModels], query, (m) => `${m.id} ${m.provider} ${m.name}`)
      : this.#allModels;
    this.#listContainer.clear();
    this.#list = this.#buildList(filtered, query.length === 0);
    this.#listContainer.addChild(this.#list);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.#onCancel();
      return;
    }
    if (
      matchesKey(data, "up") ||
      matchesKey(data, "down") ||
      matchesKey(data, "pageUp") ||
      matchesKey(data, "pageDown") ||
      matchesKey(data, "enter")
    ) {
      this.#list.handleInput(data);
      return;
    }
    this.#input.handleInput(data);
    this.#applyFilter();
  }

  invalidate(): void {
    this.#box.invalidate();
  }

  render(width: number): string[] {
    return [...this.#box.render(width)];
  }
}

class ThinkingPickerOverlay implements Component, Focusable {
  readonly capturesViewportInput = true;
  readonly #levels: readonly ModelThinkingLevel[];
  readonly #currentLevel: ModelThinkingLevel;
  readonly #input: Input;
  readonly #box: Box;
  readonly #listContainer: Container;
  #list: SelectList;
  #focused = false;
  readonly #onSelect: (level: ModelThinkingLevel) => void;
  readonly #onCancel: () => void;

  constructor(
    levels: readonly ModelThinkingLevel[],
    currentLevel: ModelThinkingLevel,
    onSelect: (level: ModelThinkingLevel) => void,
    onCancel: () => void,
  ) {
    this.#levels = levels;
    this.#currentLevel = currentLevel;
    this.#onSelect = onSelect;
    this.#onCancel = onCancel;

    this.#input = new Input({
      prompt: palette.ember("❯ "),
      placeholder: "Type to filter levels…",
      placeholderStyle: palette.dim,
    });
    this.#listContainer = new Container();
    this.#list = this.#buildList(this.#levels, true);
    this.#listContainer.addChild(this.#list);

    this.#box = new Box(1, 1, palette.noticeBg);
    this.#box.addChild(
      new Text(
        `${bold(palette.bright("Thinking level"))}  ${palette.dim("↑↓ navigate · Enter select · Esc cancel")}`,
        0,
        0,
      ),
    );
    this.#box.addChild(new Spacer(1));
    this.#box.addChild(this.#input);
    this.#box.addChild(new Spacer(1));
    this.#box.addChild(this.#listContainer);
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    this.#input.focused = value;
  }

  #buildList(levels: readonly ModelThinkingLevel[], preselectCurrent: boolean): SelectList {
    const items: SelectItem[] = levels.map((level) => ({
      value: level,
      label: `${level}${level === this.#currentLevel ? " ●" : ""}`,
      description: THINKING_DESCRIPTIONS[level],
    }));
    const list = new SelectList(items, 8, editorTheme.selectList, {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 20,
    });
    if (preselectCurrent) {
      const currentIdx = levels.indexOf(this.#currentLevel);
      if (currentIdx >= 0) {
        list.setSelectedIndex(currentIdx);
      }
    }
    list.onSelect = (item) => {
      const chosen = this.#levels.find((l) => l === item.value);
      if (chosen) {
        this.#onSelect(chosen);
      }
    };
    list.onCancel = () => {
      this.#onCancel();
    };
    return list;
  }

  #applyFilter(): void {
    const query = this.#input.getValue().trim();
    const filtered = query
      ? fuzzyFilter(
          [...this.#levels],
          query,
          (level) => `${level} ${THINKING_DESCRIPTIONS[level]}`,
        )
      : this.#levels;
    this.#listContainer.clear();
    this.#list = this.#buildList(filtered, query.length === 0);
    this.#listContainer.addChild(this.#list);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.#onCancel();
      return;
    }
    if (
      matchesKey(data, "up") ||
      matchesKey(data, "down") ||
      matchesKey(data, "pageUp") ||
      matchesKey(data, "pageDown") ||
      matchesKey(data, "enter")
    ) {
      this.#list.handleInput(data);
      return;
    }
    this.#input.handleInput(data);
    this.#applyFilter();
  }

  invalidate(): void {
    this.#box.invalidate();
  }

  render(width: number): string[] {
    return [...this.#box.render(width)];
  }
}

/**
 * Pi TUI client plugged into BortClient.
 * Knows nothing about sockets or Pi Durable wire deltas—purely renders
 * TranscriptView and forwards user actions to BortClient.
 */
export type TuiOptions = {
  /** Enables /login and /logout, which sign in on this machine as `bort login` does. */
  readonly accounts?: Accounts;
  /** Model to select after /login when the conversation has none yet (Pi does the same). */
  readonly defaultModel?: (providerId: string) => { provider: string; modelId: string } | undefined;
};

export async function runTui(client: BortClient, options: TuiOptions = {}): Promise<void> {
  const { accounts, defaultModel } = options;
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

  const statusContainer = new Container();
  const loader = new Loader(tui, palette.ember, palette.muted, "Working…");
  loader.stop();
  let loaderActive = false;
  let lastActivity = "";
  let wasRunning = false;
  let restingState: "idle" | "done" = "idle";

  const inboxContainer = new Container();
  const editor = new Editor(tui, editorTheme, { paddingX: 1 });
  const builtins = accounts ? [...SLASH_COMMANDS, ...LOGIN_COMMANDS] : SLASH_COMMANDS;
  const commands = [...builtins, ...client.getCommands().filter(command => !builtins.some(core => core.name === command.name))];
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, process.cwd(), null));

  const footerCwd = new Text("", 1, 0);
  const footerLeft = new Text("", 1, 0);
  const footerRight = new Text("", 0, 0);
  const footerBottom = new Container();
  const footer = new VStack([
    { component: footerCwd, basis: 1 },
    { component: footerBottom, basis: 1 },
  ]);

  const layout = new VStack([
    { component: scrollView, grow: 1, basis: 0 },
    { component: statusContainer, basis: "auto" },
    { component: inboxContainer, basis: "auto" },
    { component: editor, basis: "auto" },
    { component: footer, basis: 2 },
  ]);

  tui.setLayoutRoot(layout);
  tui.setFocus(editor);

  let statusMsg: string | undefined;
  let statusKind: "info" | "error" = "info";
  let localNotice: string | undefined;
  let toolsExpanded = false;
  let thinkingExpanded = true;

  const setStatus = (msg: string | undefined, kind: "info" | "error" = "info") => {
    statusMsg = msg;
    statusKind = kind;
  };

  const updateFooter = (view: TranscriptView) => {
    const parts = buildFooterParts(view, client.getModels(), statusMsg, statusKind);
    footerCwd.setText(parts.cwd);
    footerLeft.setText(parts.left);
    footerRight.setText(parts.right);
    footerBottom.clear();
    footerBottom.addChild(
      new HStack([
        { component: footerLeft, grow: 1, basis: 0 },
        { component: footerRight, basis: Math.max(1, visibleWidth(parts.right)) },
      ]),
    );
  };

  const renderLiveNestedTools = (
    nestedTools: readonly NestedToolSlot[] | undefined,
    parentCallId: string,
    target: Container,
  ) => {
    if (!Array.isArray(nestedTools)) return;
    const children = nestedTools.filter((nt) => nt.parentCallId === parentCallId);
    for (const child of children) {
      const header = formatToolHeader(child.name, child.arguments, toolsExpanded);
      const statusLabel = child.summary
        ? child.summary.isError
          ? palette.red("error")
          : palette.green("done")
        : palette.yellow(`${child.status}…`);
      target.addChild(new Text(`  ↳ ${header} ${palette.dim(`(${statusLabel})`)}`, 1, 0));
    }
  };

  const syncView = (view: TranscriptView) => {
    const toolCalls = collectToolCalls(view);
    const opts: RenderOptions = { toolsExpanded, thinkingExpanded, toolCalls };
    transcript.clear();

    if (view.items.length === 0) {
      transcript.addChild(
        new Text(palette.dim("No messages yet. Type below to talk to bort (/hotkeys for help)."), 1, 1),
      );
    } else {
      for (const item of view.items) {
        if (item.kind === "earlier") {
          transcript.addChild(
            new Text(palette.dim("↑ Earlier messages available (PageUp or /earlier)"), 1, 0),
          );
          transcript.addChild(new Spacer(1));
        } else if (item.kind === "gap") {
          transcript.addChild(
            new Text(palette.dim("… missed messages while disconnected (/earlier to fill) …"), 1, 0),
          );
          transcript.addChild(new Spacer(1));
        } else {
          renderEntryComponents(item.entry, transcript, opts);
        }
      }
    }

    const live = getLive(view);

    // Live streaming assistant partial (thinking + text)
    if (live?.generation?.message) {
      renderAssistantContent(live.generation.message.content, transcript, opts);
    }

    // Live running tools + nested calls (e.g., codemode) as unified padded cards
    if (Array.isArray(live?.tools)) {
      for (const tool of live.tools) {
        if (tool.status === "done") continue;
        const call = toolCalls.get(tool.callId);
        const sections: string[] = [
          `${formatToolHeader(tool.name, call?.arguments, toolsExpanded)}  ${palette.yellow(`(${tool.status}…)`)}`,
        ];
        const out = tool.output?.trim();
        if (out) {
          sections.push(palette.muted(out.slice(-400)));
        }
        const box = new Box(1, 1, palette.toolPendingBg);
        box.addChild(new Text(sections.join("\n\n"), 0, 0));
        transcript.addChild(box);
        renderLiveNestedTools(live.nestedTools, tool.callId, transcript);
        transcript.addChild(new Spacer(1));
      }
    }

    // Last compaction failure
    if (live?.compactionFailure) {
      transcript.addChild(
        new Text(palette.red(`[compaction failed: ${live.compactionFailure.error}]`), 1, 0),
      );
    }

    // Last run failure
    if (live?.runFailure) {
      const detail = live.runFailure.detail ? `: ${live.runFailure.detail}` : "";
      const next = live.runFailure.reason === "no_model" ? "/login or /model, then /continue" : "/continue to resume";
      transcript.addChild(
        new Text(
          palette.red(`[run failed: ${live.runFailure.reason}${detail} — ${next}]`),
          1,
          0,
        ),
      );
    }

    // Local notice (output of /hotkeys, etc.)
    if (localNotice) {
      const box = new Box(1, 1, palette.noticeBg);
      box.addChild(new Text(localNotice, 0, 0));
      transcript.addChild(box);
      transcript.addChild(new Spacer(1));
    }

    // Animated Loader above editor when working or compacting
    const compacting = Array.isArray(live?.compactions) && live.compactions.length > 0;
    const busy = client.isBusy();
    const failure = !busy && live?.runFailure;
    const failed = failure && !["aborted", "reset"].includes(failure.reason);
    // Native parks can wait for machines or people. Only explicit tool UI details mean user attention.
    const attention = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].flatMap(tool => {
      if (tool.status !== "sleeping" && tool.status !== "waiting") return [];
      const hint = (tool.details as { attention?: { kind?: string; message?: string } } | undefined)?.attention;
      return hint && ["question", "permission", "auth"].includes(hint.kind ?? "") && typeof hint.message === "string"
        ? [{ kind: hint.kind as NonNullable<ProgramStatus["kind"]>, message: hint.message }] : [];
    })[0];
    // Report a newly observed completion, not historical results on attachment. Rex owns seen/attention UI.
    if (wasRunning && !busy) restingState = failure ? "idle" : "done";
    wasRunning = busy;
    const activity: ProgramStatus = attention ? { app: "bort", state: "blocked", ...attention } : {
      app: "bort", state: busy || compacting ? "working" : failed ? "error" : restingState,
      message: busy ? "Working" : compacting ? "Compacting" : failed ? failure.detail || failure.reason : undefined,
    };
    const signature = JSON.stringify(activity);
    if (signature !== lastActivity) {
      terminal.setProgramStatus(activity);
      lastActivity = signature;
    }
    if (attention) {
      if (loaderActive) loader.stop();
      loaderActive = false;
      statusContainer.clear();
      statusContainer.addChild(new Text(replaceControlCharacters(attention.message), 1, 0));
    } else if (busy || compacting) {
      loader.setMessage(busy ? "Working…" : "Compacting…");
      if (!loaderActive) {
        statusContainer.clear();
        statusContainer.addChild(loader);
        loader.start();
        loaderActive = true;
      }
    } else {
      if (loaderActive) loader.stop();
      statusContainer.clear();
      loaderActive = false;
    }

    // Queued inbox items pinned above editor
    inboxContainer.clear();
    const inboxText = buildInboxText(getInbox(view));
    if (inboxText) {
      const box = new Box(1, 0, palette.inboxBg);
      box.addChild(new Text(inboxText, 0, 0));
      inboxContainer.addChild(box);
    }

    updateFooter(view);
    tui.requestRender();
  };

  const openModelPicker = async () => {
    const models = await client.listModels();
    if (models.length === 0) {
      setStatus("no models available", "error");
      syncView(client.getTranscript());
      return;
    }
    const currentId = getAgent(client.getTranscript())?.model?.modelId;
    const overlay = new ModelPickerOverlay(
      models,
      currentId,
      (chosen) => {
        tui.hideOverlay();
        void client
          .configure({ model: { provider: chosen.provider, modelId: chosen.id } })
          .then(() => {
            setStatus(`model → ${chosen.provider}/${chosen.id}`, "info");
            syncView(client.getTranscript());
          })
          .catch((err: unknown) => {
            setStatus(err instanceof Error ? err.message : String(err), "error");
            syncView(client.getTranscript());
          });
      },
      () => {
        tui.hideOverlay();
        tui.requestRender();
      },
    );
    tui.showOverlay(overlay, {
      width: "80%",
      maxHeight: "75%",
      anchor: "center",
    });
    tui.requestRender();
  };

  const getAvailableThinkingLevels = (): readonly ModelThinkingLevel[] => {
    const agent = getAgent(client.getTranscript());
    const current = agent?.model
      ? client
          .getModels()
          .find((m) => m.provider === agent.model?.provider && m.id === agent.model?.modelId)
      : undefined;
    if (current && Array.isArray(current.thinkingLevels) && current.thinkingLevels.length > 0) {
      return current.thinkingLevels;
    }
    return DEFAULT_THINKING_LEVELS;
  };

  const openThinkingPicker = () => {
    const agent = getAgent(client.getTranscript());
    const levels = getAvailableThinkingLevels();
    const currentLevel: ModelThinkingLevel = agent?.thinkingLevel ?? levels[0] ?? "off";
    const overlay = new ThinkingPickerOverlay(
      levels,
      currentLevel,
      (chosen) => {
        tui.hideOverlay();
        void client
          .configure({ thinkingLevel: chosen })
          .then(() => {
            setStatus(`thinking → ${chosen}`, "info");
            syncView(client.getTranscript());
          })
          .catch((err: unknown) => {
            setStatus(err instanceof Error ? err.message : String(err), "error");
            syncView(client.getTranscript());
          });
      },
      () => {
        tui.hideOverlay();
        tui.requestRender();
      },
    );
    tui.showOverlay(overlay, {
      width: "70%",
      maxHeight: "60%",
      anchor: "center",
    });
    tui.requestRender();
  };

  const handleSlashCommand = async (raw: string): Promise<boolean> => {
    if (!raw.startsWith("/")) return false;
    const spaceIdx = raw.indexOf(" ");
    const cmd = (spaceIdx === -1 ? raw.slice(1) : raw.slice(1, spaceIdx)).toLowerCase();
    const arg = spaceIdx === -1 ? "" : raw.slice(spaceIdx + 1).trim();

    localNotice = undefined;

    if (cmd === "hotkeys" || cmd === "help") {
      localNotice = hotkeysHelp(commands);
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "model") {
      if (!arg) {
        await openModelPicker();
        return true;
      }
      const currentProvider = getAgent(client.getTranscript())?.model?.provider;
      const slash = arg.indexOf("/");
      const provider = slash === -1 ? currentProvider : arg.slice(0, slash);
      if (!provider) throw new Error("No current provider; use /model <provider>/<id>");
      const model = { provider, modelId: slash === -1 ? arg : arg.slice(slash + 1) };
      await client.configure({ model });
      setStatus(`model → ${model.provider}/${model.modelId}`, "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "login" && accounts) {
      const provider = arg
        ? findLoginProvider(accounts.providers, arg)
        : await chooseProvider(tui, loginStyle, "Log in to", accounts.providers);
      if (!provider) {
        if (arg) setStatus(`unknown provider: ${arg} (${accounts.providers.map((p) => p.id).join(", ")})`, "error");
        syncView(client.getTranscript());
        return true;
      }
      if (!(await loginInDialog(tui, loginStyle, accounts, provider))) {
        setStatus("login cancelled", "info");
        syncView(client.getTranscript());
        return true;
      }
      let message = `Logged in to ${provider.name}`;
      const model = getAgent(client.getTranscript())?.model ? undefined : defaultModel?.(provider.id);
      if (model) {
        await client.configure({ model });
        message += `. Selected ${model.modelId}`;
      }
      setStatus(message, "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "logout" && accounts) {
      const signedIn = await accounts.signedIn();
      const provider = arg
        ? findLoginProvider(signedIn, arg)
        : signedIn.length > 0 ? await chooseProvider(tui, loginStyle, "Log out of", signedIn) : undefined;
      if (provider) {
        await accounts.logout(provider.id);
        setStatus(`Logged out of ${provider.name}`, "info");
      } else if (arg || signedIn.length === 0) {
        setStatus(arg ? `not signed in to: ${arg}` : "no stored sign-ins", "error");
      }
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "thinking") {
      if (!arg) {
        openThinkingPicker();
        return true;
      }
      const levels = getAvailableThinkingLevels();
      const level = levels.find((l) => l === arg.toLowerCase());
      if (!level) {
        setStatus(`invalid thinking level: ${arg} (available: ${levels.join(", ")})`, "error");
        syncView(client.getTranscript());
        return true;
      }
      await client.configure({ thinkingLevel: level });
      setStatus(`thinking → ${level}`, "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "compact") {
      await client.compact(arg || undefined);
      setStatus("compaction started", "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "new" || cmd === "reset") {
      await client.reset(arg || undefined);
      setStatus("started new context", "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "continue") {
      await client.continueRun();
      setStatus("resuming run…", "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "earlier") {
      const current = client.getTranscript();
      const gap = current.items.find((i) => i.kind === "gap");
      if (gap && gap.kind === "gap") {
        await client.fillGap(gap);
      } else {
        await client.loadEarlier();
      }
      setStatus("loaded earlier history", "info");
      syncView(client.getTranscript());
      return true;
    }

    if (client.getCommands().some(command => command.name === cmd)) {
      const result = await client.runCommand(cmd, arg);
      setStatus(result.message, "info");
      syncView(client.getTranscript());
      return true;
    }

    setStatus(`unknown command: /${cmd} (try /hotkeys)`, "error");
    syncView(client.getTranscript());
    return true;
  };

  const submitMessage = (raw: string, whenBusy?: "steer" | "followUp") => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setStatus(undefined);
    editor.addToHistory(trimmed);

    if (trimmed.startsWith("/")) {
      void handleSlashCommand(trimmed).catch((err: unknown) => {
        setStatus(err instanceof Error ? err.message : String(err), "error");
        syncView(client.getTranscript());
      });
      return;
    }

    localNotice = undefined;
    client.send(trimmed, whenBusy);
    tui.requestRender();
  };

  editor.onSubmit = (raw) => {
    submitMessage(raw, client.isBusy() ? "steer" : "followUp");
  };

  await new Promise<void>((resolve) => {
    let done = false;
    const detach = () => {
      if (done) return;
      done = true;
      loader.stop();
      unsubView();
      unsubErr();
      unsubClose();
      tui.stop();
      client.close();
      resolve();
    };

    const unsubView = client.subscribeTranscript((view) => syncView(view));
    const unsubErr = client.onError((msg) => {
      setStatus(msg, "error");
      updateFooter(client.getTranscript());
      tui.requestRender();
    });
    const unsubClose = client.onClose(() => {
      detach();
    });

    tui.addInputListener((data) => {
      if (tui.hasOverlay()) {
        return undefined;
      }
      if (matchesKey(data, "ctrl+l")) {
        void openModelPicker().catch((err: unknown) => {
          setStatus(err instanceof Error ? err.message : String(err), "error");
          syncView(client.getTranscript());
        });
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+c")) {
        if (editor.getText().length > 0) {
          editor.setText("");
          tui.requestRender();
          return { consume: true };
        }
        detach();
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+d")) {
        if (editor.getText().length === 0) {
          detach();
          return { consume: true };
        }
        return undefined;
      }
      if (matchesKey(data, "alt+enter")) {
        const text = editor.getText();
        if (text.trim().length > 0) {
          editor.setText("");
          submitMessage(text, "followUp");
        }
        return { consume: true };
      }
      if (matchesKey(data, "escape")) {
        const live = getLive(client.getTranscript());
        const hasCompactions = Array.isArray(live?.compactions) && live.compactions.length > 0;
        if (client.isBusy() || hasCompactions) {
          client.abort();
          setStatus("aborting…", "info");
          syncView(client.getTranscript());
          return { consume: true };
        }
        if (localNotice) {
          localNotice = undefined;
          syncView(client.getTranscript());
          return { consume: true };
        }
        return undefined;
      }
      if (matchesKey(data, "ctrl+o")) {
        toolsExpanded = !toolsExpanded;
        setStatus(toolsExpanded ? "tools expanded" : "tools collapsed", "info");
        syncView(client.getTranscript());
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+t")) {
        thinkingExpanded = !thinkingExpanded;
        setStatus(thinkingExpanded ? "thinking expanded" : "thinking collapsed", "info");
        syncView(client.getTranscript());
        return { consume: true };
      }
      if (matchesKey(data, "shift+tab")) {
        const agent = getAgent(client.getTranscript());
        const levels = getAvailableThinkingLevels();
        const current = agent?.thinkingLevel ?? levels[0] ?? "off";
        const idx = levels.indexOf(current);
        const next = levels[(idx + 1) % levels.length] ?? levels[0] ?? "off";
        void client
          .configure({ thinkingLevel: next })
          .then(() => {
            setStatus(`thinking → ${next}`, "info");
            syncView(client.getTranscript());
          })
          .catch((err: unknown) => {
            setStatus(err instanceof Error ? err.message : String(err), "error");
            syncView(client.getTranscript());
          });
        return { consume: true };
      }
      if (matchesKey(data, "pageUp") || matchesKey(data, "ctrl+home")) {
        const items = client.getTranscript().items;
        if (items[0]?.kind === "earlier") {
          void client.loadEarlier().catch(() => {});
        }
        return undefined; // let ScrollView handle the scroll too
      }
      return undefined;
    });

    tui.start();
    syncView(client.getTranscript());
  });
}
