# Configuration

> [ADR-0019](DECISIONS/0019-native-core.md) removed `~/.wivyn/extensions` and `modules.json` (WIVYN-88); the core no longer reads either. [ADR-0020](DECISIONS/0020-packaging-and-channels.md) isolates the four runtime channels (`stable`, `nightly`, `dev`, `uitest`) and moves per-instance module runtime state to `<dataDirectory>/modules/<name>` (WIVYN-106).

## Runtime channels and `nightly:seed` (WIVYN-106)

Each build runs under one channel identity ([ADR-0020](DECISIONS/0020-packaging-and-channels.md)):

| Channel | App / Configuration | Bundle ID | Default `WIVYN_HOME` | Default `WIVYN_DATA_DIRECTORY` |
| --- | --- | --- | --- | --- |
| `stable` | `Wivyn.app` (`Release`) | `app.wivyn.Wivyn` | `~/.wivyn` | `~/Library/Application Support/Wivyn` |
| `nightly` | `Wivyn Nightly.app` (`Nightly`) | `app.wivyn.Wivyn.nightly` | `~/.wivyn-nightly` | `~/Library/Application Support/Wivyn Nightly` |
| `dev` | `Wivyn Dev` (`Debug`) | `app.wivyn.Wivyn.dev` | `~/.wivyn-dev` | `<repo>/data` |
| `uitest` | GUI smoke (`UITest`) | `app.wivyn.Wivyn.uitest` | explicit temporary folder | explicit temporary folder |

Both `WIVYN_HOME` (`home.lock`) and `WIVYN_DATA_DIRECTORY` (`engine.lock`) take process-identity-verified exclusive locks, and `nightly`, `dev` and `uitest` refuse paths that coincide with, nest inside or symlink-alias Stable's roots. On Stable's first start, an existing pre-channel `<repo>/data/wivyn.sqlite` is migrated once into `~/Library/Application Support/Wivyn/wivyn.sqlite` via `VACUUM INTO` and marked so `<repo>/data` can then serve `dev` cleanly.

`pnpm nightly:seed` copies whitelisted home files (`SOUL.md`, `USER.md`, `MEMORY.md`, `VESPER.md`, `memory/`, `projects/`, `skills/`, `config.json`, `mcp.json`, `web.json`, `projects.json`) one way from `~/.wivyn` into `~/.wivyn-nightly` while holding Nightly's locks, keeping `0600` on private files, `0700` on directories and `0700` on executable skill scripts, rewriting `~/.wivyn` path references inside `mcp.json`, and writing zero bytes to `~/.wivyn`.

WIVYN-29, WIVYN-30, WIVYN-31, WIVYN-32 and WIVYN-42 implement the v2 settings path from [ADR-0014](DECISIONS/0014-v2-architecture.md); paths written as `~/.wivyn/...` below refer to `<WIVYN_HOME>/...` of the active channel.

## Model

Open 设置 → 模型. Choose a protocol (`OpenAI 兼容`, `OpenAI Responses`, `Anthropic`, or `Google Gemini`), enter a service name, Base URL, model ID and API Key. Save writes `~/.wivyn/config.json` with mode 0600 through the core and configures new Pi Durable conversations immediately. Existing conversations retain their selected model when it remains in the configured list, otherwise they use the new default. A request already running finishes using the provider it captured. Subsequent automatic-memory inference also uses the saved model. A blank Key reuses the effective file or environment Key only at the same normalized service address and protocol (`api`). Changing either the address or `api` requires an explicit new Key. No settings reply includes the Key. `WIVYN_HOME` relocates all these files.

The file contains `providers` (1–16 provider entries with `id`, `name`, optional `api` (`openai-completions` | `openai-responses` | `anthropic-messages` | `google-generative-ai`, defaulting to `openai-completions` when omitted), `baseUrl`, `enabled`, `apiKey`, and `models: [{ id, label?, contextWindow, maxTokens, reasoning, thinking?, images }]`), `defaultModel: { provider, modelId }`, and `compaction: { enabled, thresholdPercent }`. Each provider holds up to 64 models with per-model context windows, token limits, and (for reasoning models) a default `thinking` level (`off` | `low` | `medium` | `high` | `max`, defaulting to `medium`), which initializes `pi.agent.thinkingLevel` on new conversations and can be overridden per conversation from the composer (`models.thinking`). The core maps every model's window into Pi Durable 1.4 `settings.compaction.modelOverrides` (`provider/modelId`). The Composer groups configured models by provider, updates context limits and compaction thresholds when switching models, and reports provider `cacheRead` and `cacheWrite` counts without subtracting cached tokens from context occupancy. HTTPS is required except loopback HTTP at `127.0.0.1`, `localhost` or `[::1]`; all three can be saved and reopened, and all four protocols reject HTTP redirects (`redirect: 'error'`) so credentials never follow a redirect. Switching a provider's backend URL strips opaque reasoning signatures bound to the previous backend. Existing explicit `WIVYN_MODEL_*` environment configuration remains a fallback when no file exists.

Settings shows the effective configuration and its source, with file configuration taking precedence over environment variables and `.env`. The Key is never returned. 获取模型 queries the unsaved service draft and offers up to 256 unique IDs through the existing Select component. Manual entry and saving remain available when discovery is empty or unsupported. 测试连接 sends a minimal Chat Completions request for the draft model and requires a valid assistant reply. Neither operation saves or applies the draft. Edits and unmount invalidate pending UI results.

Private v19 adds fixed `model_discover` and `model_test` requests, with 16,384-byte requests and 65,536-byte replies. Sender checks, strict schemas, correlation and reply-kind checks apply. The core rejects redirects, bounds HTTP response bodies to 262,144 bytes and requests to 10 seconds, and accepts JSON replies or completed SSE replies (including multiline `data:` fields joined within each event for LF and CRLF). Discovery validates the catalog shape and deduplicates IDs. Fixed errors distinguish authentication, model, URL, network, timeout, unsupported discovery, invalid response and missing credentials. Provider response bodies never reach the renderer.

## Sidebar projects

`~/.wivyn/projects.json` is written by the core through `conversations.project` (WIVYN-97), atomically with mode 0600. It is an array of `{ cwd, pinned, lastUsedAt, hidden }`. Canonical directories distinguish projects even when their folder names match. Existing conversation bindings seed missing entries. Hidden entries keep removed projects out of the sidebar while preserving their files and conversation bindings; adding the folder again restores its entry. Invalid saved data is reported rather than replaced. Expanding a project is a native app preference, stored in UserDefaults, not in this file.

## Skills

Skills live at `~/.wivyn/skills/<name>/SKILL.md`. Valid files are available by default. The prompt includes names, descriptions and paths, and `read` loads full instructions on demand. The agent can create and edit files using its ordinary computer tools. The Skills tab lists metadata and reads instructions when a row opens. Files are scanned on each read; editing and deleting them takes effect without a settings switch or content fingerprint.

```markdown
---
name: example
description: Use when preparing a reproducible project report.
---
Read the project instructions, run its checks, and cite the resulting artifacts.
```

## Memory

Memory is Markdown in the home, kept by the memory module ([ADR-0018](DECISIONS/0018-hiraeth-memory.md)). Wivyn writes it with its own `write` and `edit`; the owner may edit or delete any of it, on the 记忆 page in the sidebar or in any editor, and a change reaches the next request. The page lists every file below by kind, shows it as Markdown, edits it in place, deletes it after asking, and searches memory and past conversations; it follows changes made elsewhere.

| File | Holds | In the prompt |
| --- | --- | --- |
| `USER.md` | Who the owner is | Always, up to 8,000 characters |
| `MEMORY.md` | Lasting facts and lessons | Always, up to 12,000 characters |
| `projects/<key>/MEMORY.md` | One project's conventions, commands and pitfalls | In that project's conversations, up to 12,000 characters |
| `memory/YYYY-MM-DD.md` | The day's notes, in local time | Never |
| `VESPER.md` | The log of the paused consolidation module; read-only until it returns | Never |

A project's key is the base name of its directory, a dash and the first eight hex digits of the SHA-256 of its canonical path, for example `wivyn-3f2a9c1b`. A longer file is cut at its limit and ends with `[truncated: read <path> for the rest]`. The prompt also tells Wivyn which file holds what and gives their paths. Switching memory off in Settings → modules takes all of it out of the prompt and leaves the files alone.

Wivyn finds what is not in the prompt with two tools. `memory_search` looks through every memory file above (and `VESPER.md`) by paragraph and returns paths, lines and snippets; `session_search` looks through the owner's and Wivyn's messages in every other conversation, optionally in one project directory, and returns titles, times and snippets. Tool output is not searched. Every word of a query must appear; words match inside text, so Chinese needs no spaces, and words shorter than three characters fall back to a substring match. The index is `<dataDirectory>/modules/memory/index.sqlite` (SQLite FTS5 with the trigram tokenizer). It is brought up to date before each search, and deleting it is always safe: the next search rebuilds it from the files and conversations.

## Web and MCP

Web is a built-in module. `web_fetch` is available out of the box without an API Key and cleans HTML into readable text (stripping script/style/template/svg blocks and decoding HTML entities, bounded to 40,000 characters). `web_search` reads `~/.wivyn/web.json` on demand (`{"apiKey":"<Brave Search key>"}` by default, `{"provider":"tavily"|"exa","apiKey":"..."}` or `{"provider":"searxng","baseUrl":"https://..."}`, with `WIVYN_WEB_API_KEY` as a fallback), so adding or updating `web.json` (in 设置 → 联网 via `web.settings` / `web.save`, mode 0600, never echoing the Key) takes effect immediately without restarting the core.

`~/.wivyn/mcp.json` contains standard named MCP servers, managed in 设置 → MCP via `mcp.list`, `mcp.save` and `mcp.remove` (mode 0600).

```json
{
  "mcpServers": {
    "example": { "command": "/absolute/path/to/server", "args": [], "env": {} },
    "remote": { "url": "https://example.com/mcp", "headers": {} }
  }
}
```

The core auto-connects stdio and streamable HTTP servers at startup. Commands run as the owner with the process environment plus explicit overrides. `tool_search` discovers matching names, descriptions and schemas and uses Pi Durable's `control.addTools` to expose deferred tools on the next request. They execute through the actual MCP client without tool grants or read-only attestations. `tool_call` also accepts an exact discovered name and arguments. Startup configuration changes require restarting the core. There is no OAuth login UI or automatic reconnect in this milestone.

Tool discovery follows every `nextCursor` page; a repeated cursor fails that server and closes its client without publishing a partial catalog.

## Boundaries and decisions

Settings use the `models`, `skills`, `mcp` and `trellis` modules over the one channel ([contracts](PROTOCOL.md#the-channel-adr-0017-wivyn-77)). Only the core reads files, owns provider objects and writes SQLite. The renderer has no filesystem access.

HTTP diagnostics reject configured MCP before spawning a process or connecting, and reject home modules before evaluating their modules. They install no home module watcher, file-skill prompt or plugin tools, so files added after startup cannot enter HTTP model requests. Home settings operations require private transport. These restrictions preserve the unauthenticated diagnostic adapter's boundary.

Two designs were compared. Adapting the old skill/MCP settings documents would retain switches, content identities and owner attestations in ordinary agent execution. The chosen design uses separate home-file modules and a new settings contract. This keeps frozen task APIs compatible while production v2 startup has no dependency on their grants. Named settings DTOs gather boundary rules in the protocol. Model selection and extension updates use the existing Harness and registry rather than creating another runtime.

Runtime tests cover actual model requests before and after switching and restart, mode-0600 persistence, strict key-free replies, skill edits/deletion, TS registry replacement/failure/deletion, and a real MCP subprocess call. The isolated Electron smoke journey covers saving a model from a keyless launch, sending immediately and recovering configuration after keyless relaunch.
