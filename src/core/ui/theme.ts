import type { EditorTheme, MarkdownTheme } from "@earendil-works/pi-tui";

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

export const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
export const italic = (s: string) => `\x1b[3m${s}\x1b[23m`;
export const strike = (s: string) => `\x1b[9m${s}\x1b[29m`;
export const underline = (s: string) => `\x1b[4m${s}\x1b[24m`;

export const palette = {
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

export const markdownTheme: MarkdownTheme = {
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

export const editorTheme: EditorTheme = {
  borderColor: (s) => palette.ember(s),
  selectList: {
    selectedPrefix: (s) => palette.ember(s),
    selectedText: (s) => bold(palette.bright(s)),
    description: (s) => palette.muted(s),
    scrollInfo: (s) => palette.dim(s),
    noMatch: (s) => palette.dim(s),
  },
};
