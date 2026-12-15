import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import type { ModelRef } from "@earendil-works/pi-durable";
import {
  Box,
  type Component,
  Container,
  type Focusable,
  hyperlink,
  Input,
  matchesKey,
  replaceControlCharacters,
  type SelectItem,
  SelectList,
  type SlashCommand,
  Spacer,
  Text,
  type TUI,
} from "@earendil-works/pi-tui";
import { findProvider, type Accounts, type LoginProvider } from "../accounts.js";
import { bold, editorTheme, palette } from "./theme.js";

const title = (s: string) => bold(palette.bright(s));
const CANCELLED = "Login cancelled";

/** A titled overlay offering a list (providers, or a login flow's select prompt). */
class ChoiceOverlay implements Component, Focusable {
  readonly capturesViewportInput = true;
  focused = false;
  readonly #box: Box;
  readonly #list: SelectList;

  constructor(heading: string, items: SelectItem[], onSelect: (value: string) => void, onCancel: () => void) {
    this.#list = new SelectList(items, 10, editorTheme.selectList);
    this.#list.onSelect = item => onSelect(item.value);
    this.#list.onCancel = onCancel;
    this.#box = new Box(1, 1, palette.noticeBg);
    this.#box.addChild(new Text(`${title(heading)}  ${palette.dim("↑↓ navigate · Enter select · Esc cancel")}`, 0, 0));
    this.#box.addChild(new Spacer(1));
    this.#box.addChild(this.#list);
  }

  handleInput(data: string): void {
    this.#list.handleInput(data);
  }

  invalidate(): void {
    this.#box.invalidate();
  }

  render(width: number): string[] {
    return [...this.#box.render(width)];
  }
}

/** Pick one provider in an overlay; undefined when cancelled. */
function chooseProvider(tui: TUI, heading: string, providers: readonly LoginProvider[]): Promise<LoginProvider | undefined> {
  return new Promise(resolve => {
    const done = (provider: LoginProvider | undefined) => {
      handle.hide();
      tui.requestRender();
      resolve(provider);
    };
    const items = providers.map(p => ({ value: p.id, label: p.id, description: p.name }));
    const overlay = new ChoiceOverlay(heading, items, id => done(providers.find(p => p.id === id)), () => done(undefined));
    const handle = tui.showOverlay(overlay, { width: "70%", maxHeight: "60%", anchor: "center" });
    tui.requestRender();
  });
}

/**
 * Pi's login dialog, cut down: shows the sign-in link or device code and the provider's prompts.
 * Esc cancels; Ctrl+X copies the sign-in link (OSC 52), since a wrapped URL is hard to select.
 */
class LoginDialog implements Component, Focusable {
  readonly capturesViewportInput = true;
  readonly #abort = new AbortController();
  readonly #tui: TUI;
  readonly #box: Box;
  readonly #content = new Container();
  readonly #input = new Input();
  #list: SelectList | undefined;
  #url: string | undefined;
  #pending: { resolve(value: string): void; reject(error: Error): void } | undefined;
  #focused = false;

  constructor(tui: TUI, provider: LoginProvider) {
    this.#tui = tui;
    this.#box = new Box(1, 1, palette.noticeBg);
    this.#box.addChild(new Text(`${title(`Log in to ${provider.name}`)}  ${palette.dim("Esc cancel")}`, 0, 0));
    this.#box.addChild(this.#content);
    this.#input.onSubmit = value => this.#settle(value.trim());
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    this.#input.focused = value;
  }

  #line(text: string): void {
    this.#content.addChild(new Text(text, 0, 0));
    this.#tui.requestRender();
  }

  notify(event: AuthEvent): void {
    const safe = replaceControlCharacters;
    this.#content.addChild(new Spacer(1));
    switch (event.type) {
      case "auth_url":
        this.#url = event.url;
        this.#line(palette.cyan(hyperlink(safe(event.url), event.url)));
        this.#line(palette.dim("Cmd/Ctrl+click to open · Ctrl+X to copy"));
        if (event.instructions) this.#line(palette.yellow(safe(event.instructions)));
        break;
      case "device_code":
        this.#line(palette.cyan(hyperlink(safe(event.verificationUri), event.verificationUri)));
        this.#line(palette.yellow(`Enter code: ${safe(event.userCode)}`));
        this.#line(palette.dim("Waiting for authentication..."));
        break;
      case "info":
        this.#line(palette.text(safe(event.message)));
        for (const link of event.links ?? []) {
          this.#line(palette.cyan(hyperlink(safe(link.label ? `${link.label}: ${link.url}` : link.url), link.url)));
        }
        break;
      case "progress":
        this.#line(palette.dim(safe(event.message)));
        break;
    }
  }

  prompt(prompt: AuthPrompt): Promise<string> {
    this.#content.addChild(new Spacer(1));
    this.#line(palette.text(replaceControlCharacters(prompt.message)));
    if (prompt.type === "select") {
      this.#list = new SelectList(prompt.options.map(o => ({ value: o.id, label: o.label, description: o.description })), 8, editorTheme.selectList);
      this.#list.onSelect = item => this.#settle(item.value);
      this.#list.onCancel = () => this.cancel();
      this.#content.addChild(this.#list);
    } else {
      if (prompt.placeholder) this.#line(palette.dim(`e.g. ${replaceControlCharacters(prompt.placeholder)}`));
      this.#input.setValue("");
      this.#content.addChild(this.#input);
    }
    this.#tui.requestRender();
    return new Promise<string>((resolve, reject) => {
      this.#pending = { resolve, reject };
      // A provider can withdraw a prompt, e.g. a pasted-URL prompt once its callback server answered.
      prompt.signal?.addEventListener("abort", () => this.#settle(undefined, new Error(CANCELLED)), { once: true });
    });
  }

  #settle(value: string | undefined, error?: Error): void {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = undefined;
    if (this.#list) this.#content.removeChild(this.#list);
    else this.#content.removeChild(this.#input);
    this.#list = undefined;
    if (error) pending.reject(error);
    else {
      this.#line(palette.dim(`> ${value ?? ""}`));
      pending.resolve(value ?? "");
    }
  }

  cancel(): void {
    this.#abort.abort(new Error(CANCELLED));
    this.#settle(undefined, new Error(CANCELLED));
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.cancel();
      return;
    }
    if (matchesKey(data, "ctrl+x") && this.#url) {
      process.stdout.write(`\x1b]52;c;${Buffer.from(this.#url).toString("base64")}\x07`);
      this.#line(palette.dim("Copied the link (if your terminal allows OSC 52 clipboard writes)."));
      return;
    }
    if (!this.#pending) return;
    if (this.#list) this.#list.handleInput(data);
    else this.#input.handleInput(data);
    this.#tui.requestRender();
  }

  invalidate(): void {
    this.#box.invalidate();
  }

  render(width: number): string[] {
    return [...this.#box.render(width)];
  }
}

/** Run one provider's sign-in in a dialog. Resolves false when cancelled; rejects when it fails. */
async function loginInDialog(tui: TUI, accounts: Accounts, provider: LoginProvider): Promise<boolean> {
  const dialog = new LoginDialog(tui, provider);
  const handle = tui.showOverlay(dialog, { width: "80%", maxHeight: "80%", anchor: "center" });
  tui.requestRender();
  const interaction: AuthInteraction = {
    signal: dialog.signal,
    notify: event => dialog.notify(event),
    prompt: prompt => dialog.prompt(prompt),
  };
  try {
    await accounts.login(provider.id, interaction);
    return true;
  } catch (error) {
    if (dialog.signal.aborted) return false;
    throw error;
  } finally {
    handle.hide();
    tui.requestRender();
  }
}

/** What the login commands need from the TUI: somewhere to draw, and the conversation's model. */
export type LoginHost = {
  readonly tui: TUI;
  hasModel(): boolean;
  setModel(model: ModelRef): Promise<void>;
};

export type CommandStatus = { readonly message: string; readonly kind: "info" | "error" } | undefined;

/** Pi's `/login [provider]` and `/logout [provider]`, for a TUI to list and dispatch. */
export function createLoginCommands(host: LoginHost, accounts: Accounts) {
  const { tui } = host;
  const commands: readonly SlashCommand[] = [
    { name: "login", description: "Sign in to a model provider (/login [provider])" },
    { name: "logout", description: "Remove a provider's stored sign-in (/logout [provider])" },
  ];

  async function login(arg: string): Promise<CommandStatus> {
    const provider = arg ? findProvider(accounts.providers, arg) : await chooseProvider(tui, "Log in to", accounts.providers);
    if (!provider) {
      return arg ? { message: `unknown provider: ${arg} (${accounts.providers.map(p => p.id).join(", ")})`, kind: "error" } : undefined;
    }
    if (!(await loginInDialog(tui, accounts, provider))) return { message: "login cancelled", kind: "info" };
    // As in Pi: give a conversation without a model the provider's default; never replace a chosen one.
    const model = host.hasModel() ? undefined : accounts.defaultModel(provider.id);
    if (model) await host.setModel(model);
    return { message: `Logged in to ${provider.name}${model ? `. Selected ${model.modelId}` : ""}`, kind: "info" };
  }

  async function logout(arg: string): Promise<CommandStatus> {
    const signedIn = await accounts.signedIn();
    if (signedIn.length === 0) return { message: "no stored sign-ins", kind: "error" };
    const provider = arg ? findProvider(signedIn, arg) : await chooseProvider(tui, "Log out of", signedIn);
    if (!provider) return arg ? { message: `not signed in to: ${arg}`, kind: "error" } : undefined;
    await accounts.logout(provider.id);
    return { message: `Logged out of ${provider.name}`, kind: "info" };
  }

  return {
    commands,
    handles: (name: string) => commands.some(command => command.name === name),
    run: (name: string, arg: string) => (name === "login" ? login(arg) : logout(arg)),
  };
}
