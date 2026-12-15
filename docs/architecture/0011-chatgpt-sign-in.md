# 0011: Sign in with ChatGPT

## Decision

Add pi-ai's `openai` provider beside `github-copilot`, signed in through OpenAI's
**Sign in with ChatGPT** (pi-ai's `openai-chatgpt` OAuth). Requests use the
ChatGPT plan's allowance through `https://api.openai.com/v1` Responses. Copilot
stays the default. This takes up 0004's deferred "additional providers" for one
provider. It is not a general provider framework.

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
| Choosing provider/model | `/model`; settings `defaultProvider`/`defaultModel`; `--model provider/id` | `/model` per conversation (existing). `BORT_MODEL` accepts `provider/model`; a bare ID still means Copilot. It seeds a new coordinator only; tasks inherit their creator's model |
| Default ChatGPT model | `gpt-6.2-sol` for `openai` | Same, when picked; not the starting model |
| Login | `/login [provider]`, `pi auth login <provider>` | `bort login [provider]`, defaulting to `BORT_MODEL`'s provider (Copilot). No TUI `/login` |
| Headless sign-in | Open the link anywhere; paste the final redirect URL back if the callback can't reach Pi | Same. The callback listens on `127.0.0.1:1455` inside the VM, so paste the browser's final URL |
| Host identity | `deviceId` in global settings, created on first use, sent as `ext_agent_host_id` | `$STATE/device-id`, created on first use by a login that needs it |
| Token refresh | On demand under the credential-store lock (pi-ai) | Same pi-ai path in the daemon. No background refresher |
| Cross-process auth lock | `proper-lockfile` | Not added. Writes now replace only their provider's entry, so `bort login` beside a refreshing daemon no longer loses the other entry |

## Credentials, refresh, backup

Access tokens last an hour; refresh tokens last 30 days and are replaced on every
refresh. pi-ai refreshes when a request finds the token within five minutes of
expiry and persists the replacement before releasing the store. A coordinator
idle for more than 30 days needs `bort login openai` again; Pi has the same
property and we did not add a keep-alive.

`bort backup` carries `auth.json` and, when present, `device-id` (see 0003), so
a restored coordinator is the same host with the same login. Because refresh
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

`openai-codex`, more providers, a TUI `/login`/`/logout`, account-filtered
OpenAI model lists (Pi 1.8 lists the full catalog too), a separate default model
for tasks, and a cross-process credential lock.
