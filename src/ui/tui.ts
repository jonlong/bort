import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  AgentState,
  EntryRecord,
  InboxState,
  LiveState,
  NestedToolSlot,
  TranscriptView,
  UsageState,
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
  Input,
  Markdown,
  type MarkdownTheme,
  matchesKey,
  ProcessTerminal,
  ScrollView,
  type SelectItem,
  SelectList,
  type SlashCommand,
  Spacer,
  Text,
  TuiAltScreen,
  VStack,
} from "@earendil-works/pi-tui";
import type { BortClient } from "../client.js";
import type { ModelInfo } from "../protocol.js";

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

interface RenderOptions {
  readonly toolsExpanded: boolean;
  readonly thinkingExpanded: boolean;
}

function extractPlainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("");
}

function formatToolCallArgs(name: string, rawArgs: unknown, expanded: boolean): string {
  const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : {};
  if (name === "bash" && typeof args.command === "string") {
    const cmd = args.command.trim();
    if (!expanded && cmd.length > 140) {
      return `$ ${cmd.slice(0, 140)}…`;
    }
    return `$ ${cmd}`;
  }
  if (name === "read" && typeof args.path === "string") {
    const range: string[] = [];
    if (typeof args.offset === "number") range.push(`offset=${args.offset}`);
    if (typeof args.limit === "number") range.push(`limit=${args.limit}`);
    return range.length > 0 ? `${args.path} (${range.join(", ")})` : args.path;
  }
  if (name === "write" && typeof args.path === "string") {
    const lines = typeof args.content === "string" ? args.content.split("\n").length : 0;
    return `${args.path} (${lines} lines)`;
  }
  if (name === "edit" && typeof args.path === "string") {
    const count = Array.isArray(args.edits) ? args.edits.length : 1;
    return `${args.path} (${count} edit${count === 1 ? "" : "s"})`;
  }
  if (name === "codemode" && typeof args.code === "string") {
    const code = args.code.trim();
    if (expanded) return code;
    const firstLine = code.split("\n")[0] ?? "";
    const lineCount = code.split("\n").length;
    return lineCount > 1 ? `${firstLine.slice(0, 100)}… (${lineCount} lines)` : firstLine.slice(0, 120);
  }
  const serialized = JSON.stringify(args);
  if (!serialized || serialized === "{}") return "";
  if (!expanded && serialized.length > 120) {
    return `${serialized.slice(0, 120)}…`;
  }
  return serialized;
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
  const box = new Box(1, 0, palette.thinkingBg);
  if (!expanded) {
    const lines = trimmed.split("\n").length;
    box.addChild(
      new Text(
        palette.dim(`▸ thinking (${lines} line${lines === 1 ? "" : "s"} · ^T expand)`),
        0,
        0,
      ),
    );
  } else {
    box.addChild(
      new Text(`${palette.dim("▾ thinking")}\n${italic(palette.muted(trimmed))}`, 0, 0),
    );
  }
  target.addChild(box);
  target.addChild(new Spacer(1));
}

function renderAssistantContent(content: unknown, target: Container, opts: RenderOptions): void {
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (trimmed) {
      target.addChild(new Markdown(trimmed, 1, 0, markdownTheme, { color: palette.text }));
      target.addChild(new Spacer(1));
    }
    return;
  }
  if (!Array.isArray(content)) return;

  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if (record.type === "thinking" && typeof record.thinking === "string") {
      renderThinkingBlock(record.thinking, target, opts.thinkingExpanded);
    } else if (record.type === "text" && typeof record.text === "string") {
      const trimmed = record.text.trim();
      if (trimmed) {
        target.addChild(new Markdown(trimmed, 1, 0, markdownTheme, { color: palette.text }));
        target.addChild(new Spacer(1));
      }
    } else if (record.type === "toolCall" && typeof record.name === "string") {
      const summary = formatToolCallArgs(record.name, record.arguments, opts.toolsExpanded);
      const header = `${bold(palette.cyan(`⚙ ${record.name}`))}${summary ? `  ${palette.muted(summary)}` : ""}`;
      target.addChild(new Text(header, 1, 0));
    }
  }
}

function renderEntryComponents(entry: EntryRecord, target: Container, opts: RenderOptions): void {
  if (entry.kind === "pi.compaction") {
    const data = entry.data as { summary?: unknown } | undefined;
    const summary = typeof data?.summary === "string" ? data.summary.trim() : "";
    const box = new Box(1, 0, palette.noticeBg);
    const body = summary
      ? `\n${palette.muted(formatCollapsedOutput(summary, opts.toolsExpanded, 4, 280))}`
      : "";
    box.addChild(new Text(`${bold(palette.blue("─── Context compacted ───"))}${body}`, 0, 0));
    target.addChild(box);
    target.addChild(new Spacer(1));
    return;
  }

  if (entry.kind === "pi.reset") {
    const data = entry.data as { handoff?: unknown } | undefined;
    const handoff = typeof data?.handoff === "string" ? data.handoff.trim() : "";
    const box = new Box(1, 0, palette.noticeBg);
    const body = handoff ? `\n${palette.muted(handoff)}` : "";
    box.addChild(new Text(`${bold(palette.yellow("─── New context (reset) ───"))}${body}`, 0, 0));
    target.addChild(box);
    target.addChild(new Spacer(1));
    return;
  }

  const model = (entry as { model?: readonly Record<string, unknown>[] }).model;
  if (!Array.isArray(model) || model.length === 0) return;

  for (const msg of model) {
    const role = typeof msg.role === "string" ? msg.role : entry.kind;
    if (role === "user") {
      const text = extractPlainText(msg.content).trim();
      if (!text) continue;
      const box = new Box(1, 1, palette.userBg);
      box.addChild(new Text(palette.bright(text), 0, 0));
      target.addChild(box);
      target.addChild(new Spacer(1));
    } else if (role === "assistant") {
      renderAssistantContent(msg.content, target, opts);
    } else if (role === "toolResult") {
      const name = typeof msg.toolName === "string" ? msg.toolName : "tool";
      const isErr = msg.isError === true;
      const details = msg.details as Record<string, unknown> | undefined;
      const diff = typeof details?.diff === "string" ? details.diff : undefined;
      const text = extractPlainText(msg.content).trim();

      const label = isErr ? bold(palette.red(`✗ ${name}`)) : bold(palette.green(`✓ ${name}`));
      const box = new Box(1, 0, isErr ? palette.toolErrorBg : palette.toolSuccessBg);

      if (diff && !isErr) {
        box.addChild(new Text(`${label}\n${renderDiffText(diff, opts.toolsExpanded)}`, 0, 0));
      } else if (text) {
        box.addChild(
          new Text(
            `${label}\n${palette.muted(formatCollapsedOutput(text, opts.toolsExpanded))}`,
            0,
            0,
          ),
        );
      } else {
        box.addChild(new Text(label, 0, 0));
      }
      target.addChild(box);
      target.addChild(new Spacer(1));
    }
  }
}

function estimateContextPercent(
  view: TranscriptView,
  models: readonly ModelInfo[],
): number | undefined {
  const agent = view.docs["pi.agent"] as AgentState | undefined;
  const currentModel = agent?.model
    ? models.find((m) => m.provider === agent.model?.provider && m.id === agent.model?.modelId)
    : undefined;
  const ctxWindow = currentModel?.contextWindow;
  if (!ctxWindow || ctxWindow <= 0) return undefined;

  // Find the most recent assistant message with usage in the active transcript.
  for (let i = view.items.length - 1; i >= 0; i--) {
    const item = view.items[i];
    if (item?.kind !== "entry") continue;
    if (item.entry.kind === "pi.reset") break;
    const model = (item.entry as { model?: readonly Record<string, unknown>[] }).model;
    if (!Array.isArray(model)) continue;
    for (let j = model.length - 1; j >= 0; j--) {
      const msg = model[j];
      if (msg?.role !== "assistant") continue;
      const usage = msg.usage as
        | { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number }
        | undefined;
      if (!usage) continue;
      const used =
        usage.totalTokens ??
        (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      if (used > 0) {
        return Math.min(100, Math.round((used / ctxWindow) * 100));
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

function buildFooter(
  view: TranscriptView,
  models: readonly ModelInfo[],
  busy: boolean,
  statusMsg?: string,
  statusKind: "info" | "error" = "info",
): string {
  const agent = view.docs["pi.agent"] as AgentState | undefined;
  const usage = view.docs["pi.usage"] as UsageState | undefined;
  const live = view.docs["pi.live"] as LiveState | undefined;

  const model = agent?.model ? `${agent.model.provider}/${agent.model.modelId}` : "unknown";
  const thinking = agent?.thinkingLevel && agent.thinkingLevel !== "off" ? ` [${agent.thinkingLevel}]` : "";
  const state = busy ? palette.yellow("● working") : palette.green("● idle");

  const ctxPct = estimateContextPercent(view, models);
  const ctxPart =
    ctxPct !== undefined
      ? `  ${ctxPct >= 80 ? palette.red(`ctx ${ctxPct}%`) : palette.dim(`ctx ${ctxPct}%`)}`
      : "";

  const tokens = usage?.models
    ? Object.values(usage.models).reduce((sum, u) => sum + (u.totalTokens ?? 0), 0)
    : 0;
  const tokenPart = tokens > 0 ? `  ${palette.dim(`${tokens.toLocaleString()} tok`)}` : "";

  const compacting =
    Array.isArray(live?.compactions) && live.compactions.length > 0
      ? `  ${palette.yellow("⟳ compacting")}`
      : "";

  const msgPart = statusMsg
    ? `  ${statusKind === "error" ? palette.red(statusMsg) : palette.cyan(statusMsg)}`
    : `  ${palette.dim("/hotkeys")}`;

  return ` ${state}  ${palette.blue(model)}${palette.dim(thinking)}${ctxPart}${tokenPart}${compacting}${msgPart}`;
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

const HOTKEYS_HELP = [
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
  ...SLASH_COMMANDS.map((c) => `  ${palette.cyan(`/${c.name.padEnd(11)}`)} ${palette.muted(c.description ?? "")}`),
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
      ? fuzzyFilter(this.#allModels as ModelInfo[], query, (m) => `${m.id} ${m.provider} ${m.name}`)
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
      this.#onSelect(item.value as ModelThinkingLevel);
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

  const inboxContainer = new Container();
  const editor = new Editor(tui, editorTheme, { paddingX: 1 });
  editor.setAutocompleteProvider(new CombinedAutocompleteProvider(SLASH_COMMANDS, process.cwd(), null));
  const footer = new Text("", 0, 0);

  const layout = new VStack([
    { component: scrollView, grow: 1, basis: 0 },
    { component: inboxContainer, basis: "auto" },
    { component: editor, basis: "auto" },
    { component: footer, basis: 1 },
  ]);

  tui.setLayoutRoot(layout);
  tui.setFocus(editor);

  let statusMsg: string | undefined;
  let statusKind: "info" | "error" = "info";
  let localNotice: string | undefined;
  let toolsExpanded = false;
  let thinkingExpanded = false;

  const setStatus = (msg: string | undefined, kind: "info" | "error" = "info") => {
    statusMsg = msg;
    statusKind = kind;
  };

  const renderLiveNestedTools = (
    nestedTools: readonly NestedToolSlot[] | undefined,
    parentCallId: string,
    target: Container,
  ) => {
    if (!Array.isArray(nestedTools)) return;
    const children = nestedTools.filter((nt) => nt.parentCallId === parentCallId);
    for (const child of children) {
      const summary = formatToolCallArgs(child.name, child.arguments, toolsExpanded);
      const statusLabel = child.summary
        ? child.summary.isError
          ? palette.red("error")
          : palette.green("done")
        : palette.yellow(`${child.status}…`);
      const line = `  ↳ ${palette.cyan(child.name)}${summary ? ` ${palette.dim(summary)}` : ""} (${statusLabel})`;
      target.addChild(new Text(line, 1, 0));
    }
  };

  const syncView = (view: TranscriptView) => {
    const opts: RenderOptions = { toolsExpanded, thinkingExpanded };
    transcript.clear();

    if (view.items.length === 0) {
      transcript.addChild(
        new Text(palette.dim("No messages yet. Type below to talk to bort (/hotkeys for help)."), 1, 1),
      );
    } else {
      for (const item of view.items) {
        if (item.kind === "earlier") {
          transcript.addChild(
            new Text(palette.dim("↑ Earlier messages available (run /earlier or press PageUp to load)"), 1, 0),
          );
          transcript.addChild(new Spacer(1));
        } else if (item.kind === "gap") {
          transcript.addChild(
            new Text(palette.dim("… missed messages while disconnected (run /earlier to fill) …"), 1, 0),
          );
          transcript.addChild(new Spacer(1));
        } else {
          renderEntryComponents(item.entry, transcript, opts);
        }
      }
    }

    const live = view.docs["pi.live"] as LiveState | undefined;

    // Live streaming assistant partial (thinking + text + toolCalls)
    const partialMsg = live?.generation?.message as { content?: unknown } | undefined;
    if (partialMsg?.content) {
      renderAssistantContent(partialMsg.content, transcript, opts);
    }

    // Live running tools + nested calls (e.g., codemode)
    if (Array.isArray(live?.tools)) {
      for (const tool of live.tools) {
        const header = bold(palette.yellow(`⚙ ${tool.name} (${tool.status}…)`));
        const out = tool.output?.trim();
        const body = out ? `\n${palette.muted(out.slice(-400))}` : "";
        const box = new Box(1, 0, palette.toolPendingBg);
        box.addChild(new Text(`${header}${body}`, 0, 0));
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
      transcript.addChild(
        new Text(
          palette.red(`[run failed: ${live.runFailure.reason}${detail} — /continue to resume]`),
          1,
          0,
        ),
      );
    }

    // Local notice (output of /hotkeys, /model list, etc.)
    if (localNotice) {
      const box = new Box(1, 0, palette.noticeBg);
      box.addChild(new Text(localNotice, 0, 0));
      transcript.addChild(box);
      transcript.addChild(new Spacer(1));
    }

    // Queued inbox items pinned above editor
    inboxContainer.clear();
    const inboxText = buildInboxText(view.docs["pi.inbox"] as InboxState | undefined);
    if (inboxText) {
      const box = new Box(1, 0, palette.inboxBg);
      box.addChild(new Text(inboxText, 0, 0));
      inboxContainer.addChild(box);
    }

    footer.setText(buildFooter(view, client.getModels(), client.isBusy(), statusMsg, statusKind));
    tui.requestRender();
  };

  const openModelPicker = async () => {
    const models = await client.listModels();
    if (models.length === 0) {
      setStatus("no models available", "error");
      syncView(client.getTranscript());
      return;
    }
    const agent = client.getTranscript().docs["pi.agent"] as AgentState | undefined;
    const currentId = agent?.model?.modelId;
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
    const agent = client.getTranscript().docs["pi.agent"] as AgentState | undefined;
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
    const agent = client.getTranscript().docs["pi.agent"] as AgentState | undefined;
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
      localNotice = HOTKEYS_HELP;
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "model") {
      if (!arg) {
        await openModelPicker();
        return true;
      }
      const agent = client.getTranscript().docs["pi.agent"] as AgentState | undefined;
      const defaultProvider = agent?.model?.provider ?? "github-copilot";
      const slash = arg.indexOf("/");
      const model =
        slash === -1
          ? { provider: defaultProvider, modelId: arg }
          : { provider: arg.slice(0, slash), modelId: arg.slice(slash + 1) };
      await client.configure({ model });
      setStatus(`model → ${model.provider}/${model.modelId}`, "info");
      syncView(client.getTranscript());
      return true;
    }

    if (cmd === "thinking") {
      if (!arg) {
        openThinkingPicker();
        return true;
      }
      const levels = getAvailableThinkingLevels();
      const level = arg.toLowerCase() as ModelThinkingLevel;
      if (!levels.includes(level)) {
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
      footer.setText(
        buildFooter(client.getTranscript(), client.getModels(), client.isBusy(), statusMsg, statusKind),
      );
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
        const live = client.getTranscript().docs["pi.live"] as LiveState | undefined;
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
        const agent = client.getTranscript().docs["pi.agent"] as AgentState | undefined;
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
