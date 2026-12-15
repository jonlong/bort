# 0011: Sign in with ChatGPT

## Decision

Add pi-ai's `openai` provider beside `github-copilot`, signed in through OpenAI's
**Sign in with ChatGPT** (pi-ai's `openai-chatgpt` OAuth). Requests use the
ChatGPT plan's allowance through `https://api.openai.com/v1` Responses. Neither
provider is a default: the owner signs in to one and picks it. Copilot is being
phased out after a transition period. This takes up 0004's deferred "additional
providers" for one provider. It is not a general provider framework.

Design questions are answered by asking what Pi (`pi-coding-agent` 1.8.0, the
version bort pins) does, then keeping what costs bort little.

## Which ChatGPT route

pi-ai has two ways to use a ChatGPT plan:

- `openai` + Sign in with ChatGPT. OpenAI documents this for open-source and
  locally hosted apps ("ChatGPT plan usage", developers.openai.com/siwc), with a
  self-hosted VM guide. Pi is listed as an integration. Each app registers its own
  OAuth client (bort introduces itself as `bort`) and the user approves plan use.
- `openai-codex`. This reuses the Codex CLI's OAuth client against ChatGPT's
  `backend-api`. OpenAI does not document it for third parties, and its Sign in
  with ChatGPT docs say not to point that flow at `backend-api`.

We use the first. The second is a one-line addition later if ever wanted, with
the terms caveat above.

## What Pi does, and what bort does

| Question | Pi | bort |
|---|---|---|
| Several providers signed in at once? | Yes; one `auth.json` keyed by provider ID | Same. `auth.json` was already keyed by provider; no migration |
| Default provider/model | No fixed default: settings `defaultProvider`/`defaultModel`, else a signed-in provider's default (`defaultModelPerProvider`); `/login` selects it when the session has no model | Same. A new coordinator has no model unless `BORT_MODEL=provider/model`. `/login` selects the provider's default only when the conversation has none: `openai/gpt-5.6-sol` (our choice; Pi uses `gpt-6.2-sol`), `github-copilot/claude-sonnet-5.5` (bort's earlier default) |
| Switching models | `/model` | `/model` per conversation (existing); tasks inherit their creator's model |
| Login | `/login [provider]` and `/logout` in the TUI; `pi auth login <provider>` | `/login [provider]` and `/logout [provider]` in the TUI; `bort login <provider>`. Not in `--plain` |
| Headless sign-in | Open the link anywhere; paste the final redirect URL back if the callback can't reach Pi | Same. The callback listens on `127.0.0.1:1455` inside the VM, so paste the browser's final URL |
| Host identity | `deviceId` in global settings, created on first use, sent as `ext_agent_host_id` | `$STATE/device-id`, created on first use by a login that needs it |
| Token refresh | On demand under the credential-store lock (pi-ai) | Same pi-ai path in the daemon. No background refresher |
| Cross-process auth lock | `proper-lockfile` | Not added. Writes replace only their provider's entry, so a login beside a refreshing daemon no longer loses the other entry |

## Where login runs

Pi's `/login` runs in the process that owns the session. bort's TUI is a client
of the daemon, so `/login` runs in the client, on the coordinator machine, and
writes `auth.json` exactly as `bort login` does. The daemon reads credentials per
request, so a sign-in applies without a restart or any protocol change. After
signing in, the TUI asks the daemon to set the conversation's model through the
existing `configure` message, only when the conversation has none. Running login
inside the daemon would need interactive prompts over the socket; nothing needs
that today.

## Modules

- `core/accounts.ts`: `Accounts`, the one sign-in interface (providers, login,
  logout, signed-in providers, each provider's default model). It owns pi-ai's
  login options: the agent name and the device ID.
- `core/defaults/models.ts`: our choices. Registers the providers, builds
  `Accounts` with the sign-in method and default models, and reads `BORT_MODEL`
  for startup only (`initialModel`).
- `core/ui/login-prompt.ts` and `core/ui/tui-login.ts`: two renderers of a
  sign-in, line-based for `bort login` and a dialog for the TUI. `tui-login.ts`
  also owns `/login` and `/logout`; `tui.ts` only lists and dispatches them, and
  gives them a small host (overlays, whether the conversation has a model, set one).
- `core/ui/theme.ts`: the TUI palette, shared by `tui.ts` and `tui-login.ts`.

`cli.ts` passes `Accounts` to both renderers, so no UI module names a provider.

## Credentials, refresh, backup

Access tokens last an hour; refresh tokens last 30 days and are replaced on every
refresh. pi-ai refreshes when a request finds the token within five minutes of
expiry and persists the replacement before releasing the store. A coordinator
idle for more than 30 days needs `bort login openai` again; Pi has the same
property and we did not add a keep-alive.

This changes 0003's archive: `device-id` joins `auth.json` as an optional file in
the backup and in restore's allowlist (format version unchanged; archives without
it still restore), so a restored coordinator is the same host with the same login. Because refresh
tokens rotate, restoring an archive taken before a later refresh restores a
spent token and requires signing in again. In `just bort-rebuild` the gap is the
seconds between backup and VM deletion.

## Terms

OpenAI's Terms of Use apply (no credential sharing, no automated extraction
outside provided interfaces, no circumventing limits). Sign in with ChatGPT is
the interface OpenAI provides for this, and usage counts against the plan;
per-app limits are set in ChatGPT Settings > Usage. Its docs scope plan usage to
open-source and locally hosted apps; paid or remotely hosted apps need OpenAI's
interest form. bort is a public repo running on its owner's VM. Not legal advice.

## Deferred

`openai-codex`, more providers, `/login` in `--plain`, account-filtered
OpenAI model lists (Pi 1.8 lists the full catalog too), a separate default model
for tasks, and a cross-process credential lock.
