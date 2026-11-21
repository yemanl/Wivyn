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

`pnpm nightly:seed` copies whitelisted home files (`skills/`, `config.json`, `mcp.json`, `web.json`, `projects.json`) one way from `~/.wivyn` into `~/.wivyn-nightly` and exports ordered read-only snapshots of the four mind databases while holding Nightly's locks, keeping `0600` on private files, `0700` on directories and `0700` on executable skill scripts, rewriting `~/.wivyn` path references inside `mcp.json`, and leaving source main/WAL bytes unchanged (SQLite may rebuild derived SHM). Target database/sidecar backups are retained; imported runtime scheduling, injections, workspace, compaction caches and budgets are reset. Conversation history and its session index are excluded. `--blank` omits mind import. Nightly never writes mind state back to Stable. See the [release checklist](RELEASE-030.md) for the Owner-only upgrade cleanup.

WIVYN-29, WIVYN-30, WIVYN-31, WIVYN-32 and WIVYN-42 implement the v2 settings path from [ADR-0014](DECISIONS/0014-v2-architecture.md); paths written as `~/.wivyn/...` below refer to `<WIVYN_HOME>/...` of the active channel.

## Model

Open 设置 → 模型. Choose a protocol (`OpenAI 兼容`, `OpenAI Responses`, `Anthropic`, or `Google Gemini`), enter a service name, Base URL, model ID and API Key. Save writes `~/.wivyn/config.json` with mode 0600 through the core and configures new Pi Durable conversations immediately. Existing conversations retain their selected model when it remains in the configured list, otherwise they use the new default. A request already running finishes using the provider it captured. Auxiliary model calls such as automatic conversation titles (`title`) also use the saved default model. A blank Key reuses the effective file or environment Key only at the same provider `id` (when multiple providers are configured), normalized service address and protocol (`api`). Changing either the address or `api` requires an explicit new Key. No settings reply includes the Key. `WIVYN_HOME` relocates all these files.

The file contains `providers` (1–16 provider entries with `id`, `name`, optional `api` (`openai-completions` | `openai-responses` | `anthropic-messages` | `google-generative-ai`, defaulting to `openai-completions` when omitted), `baseUrl`, `enabled`, `apiKey`, and `models: [{ id, label?, contextWindow, maxTokens, reasoning, thinking?, images }]`), `defaultModel: { provider, modelId }`, `compaction: { enabled, thresholdPercent }`, and optional `slots: { title?: { provider, modelId }, mind?: { provider, modelId } }`: the model a module uses when it calls a model of its own (`title` names new conversations; `mind` performs one post-turn introspection per queued batch). A slot left out, or naming a model that is no longer there or has no key, uses the default model. Optional `embedding: { provider, modelId, dimensions }` names the model that turns text into vectors; it must belong to an enabled provider with a key that speaks an OpenAI-compatible protocol (`openai-completions` or `openai-responses`), which the core calls at `<baseUrl>/embeddings` with the same redirect refusal. Without one, or when its provider is gone, nothing is embedded, and a reply whose vectors are not `dimensions` long is refused. It has no settings page yet. When configured, the durable background worker embeds only each node's title and recall cue, batches at most 16 nodes, stores derived vectors outside the journal and journals top-eight cosine neighbors at similarity ≥0.75. Cue text hashes skip unchanged inputs; the endpoint/model/dimensions fingerprint excludes secrets and rebuilds after model changes. Removing Embedding configuration clears its derived vectors and similarity edges. Explicit recall may embed a query; synchronous activation never does. Each provider holds up to 64 models with per-model context windows, token limits, and (for reasoning models) a default `thinking` level (`off` | `low` | `medium` | `high` | `max`, defaulting to `medium`), which initializes `pi.agent.thinkingLevel` on new conversations and can be overridden per conversation from the composer (`models.thinking`). The core maps every model's window into Pi Durable 1.4 `settings.compaction.modelOverrides` (`provider/modelId`). The Composer groups configured models by provider, updates context limits and compaction thresholds when switching models, and reports provider `cacheRead` and `cacheWrite` counts without subtracting cached tokens from context occupancy. HTTPS is required except loopback HTTP at `127.0.0.1`, `localhost` or `[::1]`; all three can be saved and reopened, and all four protocols reject HTTP redirects (`redirect: 'error'`) so credentials never follow a redirect. Switching a provider's backend URL strips opaque reasoning signatures bound to the previous backend. Existing explicit `WIVYN_MODEL_*` environment configuration (`WIVYN_MODEL_ENABLED=1`, `WIVYN_MODEL_BASE_URL`, `WIVYN_MODEL_ID`, optional `WIVYN_MODEL_API`, optional JSON array `WIVYN_MODEL_IDS`, and `WIVYN_MODEL_API_KEY`) remains a fallback when no file exists.

Settings shows the effective configuration and its source, with file configuration taking precedence over environment variables (and `.env` in `dev` or unchanneled CLI runs; `stable`, `nightly` and `uitest` ignore `.env`). The Key is never returned. 获取模型 queries the unsaved service draft and offers up to 256 unique IDs as toggleable rows. Manual entry and saving remain available when discovery is empty or unsupported. 测试连接 sends a minimal protocol-appropriate request for the draft model (`chat/completions`, `responses`, `v1/messages`, or `models/:generateContent`) and requires a valid assistant reply. Neither operation saves or applies the draft. Edits or closing the provider form invalidate pending UI results.

Over the core's stdio channel, `models.discover` and `models.test` enforce strict schemas (`ModelProbeCode`: `auth`, `model`, `url`, `network`, `timeout`, `unsupported`, `invalid_response`, `key_required`, `runtime_unavailable`). The core rejects redirects (`redirect: 'error'`), bounds HTTP response bodies to 262,144 bytes and requests to 10 seconds (discovery caps results at 256 unique IDs and 60,000 JSON bytes), and accepts JSON replies or completed SSE replies (including multiline `data:` fields joined within each event for LF and CRLF). Discovery validates the catalog shape and deduplicates IDs. Provider response bodies never reach the app.

## Sidebar projects

`~/.wivyn/projects.json` is written by the core through `conversations.project` (WIVYN-97), atomically with mode 0600. It is an array of `{ cwd, pinned, lastUsedAt, hidden }`. Canonical directories distinguish projects even when their folder names match. Existing conversation bindings seed missing entries. Hidden entries keep removed projects out of the sidebar while preserving their files and conversation bindings; adding the folder again restores its entry. Invalid saved data is reported rather than replaced. Expanding a project is a native app preference, stored in UserDefaults, not in this file.

## Skills

Skills live at `~/.wivyn/skills/<name>/SKILL.md` (global) and in a bound project's `.agents/skills/<name>/SKILL.md` or `.wivyn/skills/<name>/SKILL.md` (project scope, taking precedence). Valid files are available by default. The prompt includes names, descriptions, paths and `baseDir` (plus `origin`, `scope` and `commands` when present), and `read` loads full instructions on demand. The agent can create and edit files using its ordinary computer tools. 设置 → Skills lists metadata and reads instructions when a row opens. Files are scanned on each read; editing and deleting them takes effect without a settings switch or content fingerprint.

```markdown
---
name: example
description: Use when preparing a reproducible project report.
---
Read the project instructions, run its checks, and cite the resulting artifacts.
```

## Identity

The `context` module emits identity and six neutral subjectivity clauses from code constants. It neither creates nor reads home identity files. There is no persona file to configure. Sleep phase 2 derives narrative and relationship versions in `self.sqlite`; the next local day makes them eligible for root prompt ground, while children retain only the base ([ADR-0022](DECISIONS/0022-mind.md)).

## Mind journal

`<dataDirectory>/modules/pulse/pulse.sqlite` stores the append-only mind journal. Startup verifies its hash chain once, records the first mismatch in `events` as `tamper`, and continues from the stored tail. This has no configuration switch or approval gate. `context_edits` holds journaled forgetting plans and their delivery state; unreachable summarized ranges create `forget_unreachable` events. Tombstones contain only evidence turn positions without forgotten plaintext; there is no lexical fingerprint/key file generated by the core. The barrier changes model context and mind extraction, not immutable history stored on disk. `summaries` caches the decided compaction text before placement; `compaction_degraded` events mark local fallback checkpoints. The hook uses a 40-second deadline calibrated by the long-dialogue measurements in EVALS from the injected clock and never delegates unstripped context to the built-in summarizer. Commits check participant watermarks; missing suffixes are replayed before the next write.

## Memory

Memory lives in `<dataDirectory>/modules/memory/memory.sqlite`; emotion, self and pulse use their own module databases. The native mind page reads graph memory, daily feelings, concerns, portrait and journal through the protocol. The previous architecture is removed without import, backup or compatibility methods.

`memory_recall` searches graph nodes; `memory_remember` and `memory_revise` submit supported proposals through pulse's journal, with exact evidence from the current owner request. Local pre-turn activation performs no network work. Post-turn introspection uses the `mind` model slot.

`session_search` reads original owner/assistant messages from other conversations, optionally restricted to a project. Tool output and injected thoughts are excluded. Its rebuildable `<dataDirectory>/modules/memory/index.sqlite` contains conversations and a trigram FTS messages table; short terms use literal substring matching. Child sessions receive only graph recall from the memory module, restricted to concepts/procedures; root-only tools and prompt sections are excluded at selection and execution/replay without a configuration switch. Deleting this derived index is safe while the core is closed; the next search rebuilds it from conversation history.

## Exploration budget

Settings → General → 她的探索 reads and writes `pulse.settings`, with defaults of 80,000 tokens per run and 300,000 per local day. The core persists owner changes in pulse's journal and runtime settings; changing a budget does not start a run. Idle exploration uses a channel-local sandbox, yields to foreground input and records project status observations. It keeps the ordinary tool set without an approval layer. Skill drafts stay in sandbox files and surface as a concern for foreground work to install if useful. Exploration conversations appear through the mind page and open read-only in the app.

## Web and MCP

Web is a built-in module. `web_fetch` is available out of the box without an API Key: for public URLs when `~/.wivyn/web.json` is configured with `exa` or `tavily`, it first fetches clean Markdown via the provider's content extraction API (`Exa /contents` or `Tavily /extract`); for local/private hosts, other providers, unconfigured setups, or provider extraction failures, it falls back to direct HTTP fetch and HTML cleaning (stripping active blocks and page chrome such as `script`/`style`/`template`/`svg`/`nav`/`header`/`footer`/`aside`, extracting meta description, and decoding HTML entities, bounded to 40,000 characters). `web_search` reads `~/.wivyn/web.json` on demand (`{"apiKey":"<Brave Search key>"}` by default, `{"provider":"tavily"|"exa","apiKey":"..."}` or `{"provider":"searxng","baseUrl":"https://..."}`, with optional `baseUrl` also accepted for `brave`/`tavily`/`exa` and `WIVYN_WEB_API_KEY` as a fallback for Brave), so adding or updating `web.json` (in 设置 → 联网 via `web.settings` / `web.save`, mode 0600, never echoing the Key) takes effect immediately without restarting the core.

`~/.wivyn/mcp.json` contains standard named MCP servers, managed in 设置 → MCP via `mcp.list`, `mcp.save` and `mcp.remove` (mode 0600).

```json
{
  "mcpServers": {
    "example": { "command": "/absolute/path/to/server", "args": [], "env": {}, "cwd": "/optional/dir" },
    "remote": { "url": "https://example.com/mcp", "headers": {} }
  }
}
```

The core auto-connects stdio and streamable HTTP servers at startup. Commands run as the owner with the process environment plus explicit overrides. `tool_search` discovers matching names, descriptions and schemas and uses Pi Durable's `control.addTools` to expose deferred tools on the next request. They execute through the actual MCP client without tool grants or read-only attestations. `tool_call` also accepts an exact discovered name and arguments. Startup configuration changes require restarting the core. There is no OAuth login UI or automatic reconnect in this milestone.

Tool discovery follows every `nextCursor` page; a repeated cursor fails that server and closes its client without publishing a partial catalog.

## Boundaries and decisions

Settings use the `models`, `skills`, `mcp` and `web` modules over the stdio channel ([contracts](PROTOCOL.md#the-channel-wivyn-92)). Only `apps/core` reads home config files, owns provider credentials/objects and writes SQLite; the native macOS app (`apps/macos`) never reads provider secrets or the database directly.

Core tests (`pnpm test`), `WivynKit` stdio integration tests and the isolated native GUI smoke suite (`pnpm smoke:gui`) cover multi-protocol model persistence and probes, mode-0600 atomic writes, key-free replies, skill scanning, MCP discovery/mutation/restart, web search configuration, and channel isolation.
