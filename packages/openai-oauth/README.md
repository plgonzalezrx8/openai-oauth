# openai-oauth

[GitHub](https://github.com/EvanZhouDev/openai-oauth) | [Legal](#legal)

OpenAI-compatible local endpoint backed by your Codex subscription OAuth session.

## Usage

```bash
npx openai-oauth
```

When startup succeeds, the CLI prints:

```text
OpenAI-compatible endpoint ready at http://127.0.0.1:10531/v1
Use this as your local OpenAI base URL. Authentication comes from Codex OAuth.
Available Models: gpt-5.5, gpt-5.4, ...
```

If no auth file is available, it fails early and tells you to run:

```bash
npx @openai/codex login
```

## Configuration

| Config            | CLI                 | Default                                                                                                                                                 | Description                                                                                                                        |
| ----------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Host binding      | `--host`            | `127.0.0.1`                                                                                                                                             | Host interface the local proxy binds to.                                                                                           |
| Port              | `--port`            | `10531`                                                                                                                                                 | Port the local proxy binds to.                                                                                                     |
| Model allowlist   | `--models`          | Account-specific Codex models discovered from local `codex debug models` or ChatGPT                                                                     | Comma-separated model ids exposed by `/v1/models` and enforced by the proxy. When omitted, the CLI mirrors the models your account can actually use and prefers `gpt-5.5` when available. |
| Codex API version | `--codex-version`   | Local `codex --version`, then `@openai/codex` latest from npm, then `0.133.0`                                                                          | Override the Codex API client version used for fallback model discovery.                                                           |
| Upstream base URL | `--base-url`        | `https://chatgpt.com/backend-api/codex`                                                                                                                 | Override the upstream Codex base URL.                                                                                              |
| OAuth client id   | `--oauth-client-id` | `app_EMoamEEZ73f0CkXaXp7hrann`                                                                                                                          | Override the OAuth client id used for refresh.                                                                                     |
| OAuth token URL   | `--oauth-token-url` | `https://auth.openai.com/oauth/token`                                                                                                                   | Override the OAuth token URL used for refresh.                                                                                     |
| Auth file path    | `--oauth-file`      | `--oauth-file` path if provided, otherwise the Codex macOS keychain, `$CHATGPT_LOCAL_HOME/auth.json`, `$CODEX_HOME/auth.json`, `~/.chatgpt-local/auth.json`, `~/.codex/auth.json` | Override where the local OAuth auth file is discovered.                                                                            |

## Features

What currently works:

- Working Endpoints:
  - `/v1/responses`
  - `/v1/chat/completions`
  - `/v1/models` (account-aware by default, or overridden with `--models`)
- Streaming Responses
- Toolcalls
- Reasoning Traces

## Known Limitations

What is intentionally not there yet:

- Only LLMs supported by Codex are available. This lists updates over time and is dependent on your Codex plan.
- Login flow is intentionally not bundled. Simply run `npx @openai/codex login` to create the auth file.
- There is no stateful replay support on the CLI `/v1/responses` endpoint. The proxy is stateless and expects callers to send the full conversation history.
- This is a local compatibility bridge, not a hosted API service. Keep it bound to `127.0.0.1` unless you have a separate trusted-network control in front of it.

## How it Works

OpenAI's Codex CLI/App uses OAuth credentials tied to your ChatGPT/Codex subscription. This package reads the same local OAuth source that Codex uses: macOS Keychain first, then local `auth.json` files such as `~/.codex/auth.json`.

Requests are forwarded to the Codex subscription backend with `store: false`, streaming Responses semantics, and the `chatgpt-account-id` header required by Codex. Client-side dummy `apiKey` values used by OpenAI-compatible SDKs are ignored by the proxy and are never treated as OpenAI API keys.

## Legal

This is an unofficial, community-maintained project and is not affiliated with, endorsed by, or sponsored by OpenAI, Inc.

It uses your local Codex/ChatGPT authentication cache (auth.json, e.g. `~/.codex/auth.json`) and should be treated like password-equivalent credentials.

Use only for personal, local experimentation on trusted machines; do not run as a hosted service, do not share access, and do not pool or redistribute tokens.

You are solely responsible for complying with OpenAI’s Terms, policies, and any applicable agreements; misuse may result in rate limits, suspension, or termination.

Provided “as is” with no warranties; you assume all risk for data exposure, costs, and account actions.
