# File-backed configuration and Vines

> **Partly outdated.** [ADR-0019](DECISIONS/0019-native-core.md) removes `~/.wivyn/extensions` and `vines.json`; model, Skills, Web and MCP files stay.

WIVYN-29, WIVYN-30, WIVYN-31, WIVYN-32 and WIVYN-42 implement the v2 settings path from [ADR-0014](DECISIONS/0014-v2-architecture.md).

## Model

Open 设置 → 模型. Enter a service name, OpenAI-compatible Base URL, model ID and API Key. Save writes `~/.wivyn/config.json` with mode 0600 through Heartwood and configures new Pi Durable conversations immediately. Existing conversations retain their selected model when it remains in the configured list, otherwise they use the new default. A request already running finishes using the provider it captured. Subsequent automatic-memory inference also uses the saved model. A blank Key reuses the effective file or environment Key only at the same normalized service address. A changed address requires an explicit new Key. No settings reply includes the Key. `WIVYN_HOME` relocates all these files.

The file contains `providers` (1–16 provider entries with `id`, `name`, `baseUrl`, `enabled`, `apiKey`, and `models: [{ id, label?, contextWindow, maxTokens, reasoning }]`), `defaultModel: { provider, modelId }`, and `compaction: { enabled, thresholdPercent }`. Each provider holds up to 64 models with per-model context windows and token limits. Heartwood maps every model's window into Pi Durable 1.4 `settings.compaction.modelOverrides` (`provider/modelId`). The Composer groups configured models by provider and immediately updates context limits and compaction thresholds when switching models. HTTPS is required except loopback HTTP at `127.0.0.1`, `localhost` or `[::1]`; all three can be saved and reopened. The adapter supports the OpenAI chat-completions protocol. Existing explicit `WIVYN_MODEL_*` environment configuration remains a fallback when no file exists.

Settings shows the effective configuration and its source, with file configuration taking precedence over environment variables and `.env`. The Key is never returned. 获取模型 queries the unsaved service draft and offers up to 256 unique IDs through the existing Select component. Manual entry and saving remain available when discovery is empty or unsupported. 测试连接 sends a minimal Chat Completions request for the draft model and requires a valid assistant reply. Neither operation saves or applies the draft. Edits and unmount invalidate pending UI results.

Private v19 adds fixed `model_discover` and `model_test` requests, with 16,384-byte requests and 65,536-byte replies. Sender checks, strict schemas, correlation and reply-kind checks apply. Heartwood rejects redirects, bounds HTTP response bodies to 262,144 bytes and requests to 10 seconds, and accepts JSON replies or completed SSE replies (including multiline `data:` fields joined within each event for LF and CRLF). Discovery validates the catalog shape and deduplicates IDs. Fixed errors distinguish authentication, model, URL, network, timeout, unsupported discovery, invalid response and missing credentials. Provider response bodies never reach the renderer.

## Graft

Skills live at `~/.wivyn/skills/<name>/SKILL.md`. Valid files are available by default. The prompt includes names, descriptions and paths, and `read` loads full instructions on demand. The agent can create and edit files using its ordinary computer tools. The Graft tab lists metadata and reads instructions when a row opens. Files are scanned on each read; editing and deleting them takes effect without a settings switch or content fingerprint. A Skill whose frontmatter has `origin: vesper` was drafted by Vesper's daily review from a procedure done at least twice; edit it like any other, or delete it, and Vesper will not draft that name again. Vesper never changes a Skill without its origin.

```markdown
---
name: example
description: Use when preparing a reproducible project report.
---
Read the project instructions, run its checks, and cite the resulting artifacts.
```

## Vines

Write `~/.wivyn/extensions/example.ts` or `.js`, or a folder with `index.ts` (otherwise `index.js`). There is no manifest. The default export is `defineVine({ ... })`, or `defineVine(ctx => ({ ... }))`, with everything imported from `@wivyn/vine`:

```typescript
import { defineVine, section } from '@wivyn/vine';

export default defineVine({
  name: 'example',
  description: 'Prefers reproducible results.',
  sections: [section('example', () => 'Prefer reproducible results.')],
});
```

Heartwood checks the extensions every 750 ms and replaces a changed Vine while it runs. A version that fails to load leaves the old one running, and Settings → Vines reports the failure; deleting the file unloads the Vine. Tools, methods, events, the context and the `effect` every tool should declare are in the guide, [VINES](VINES.md).

Every Vine that is not essential has a switch in Settings → Vines. The switches live in `~/.wivyn/vines.json` (mode 0600), for example `{ "off": ["title", "mcp"] }`. Heartwood reads the file with the extensions, so a hand edit also takes effect within 750 ms; a file that is not valid JSON of that shape changes nothing. A Vine that is off adds nothing to the next model request and its methods answer `vine_off`; a Vine that `requires` it is off too. Names of Vines that do not exist yet are kept, so a Vine installed later starts off. The essential built-in Vines (Trellis, conversations, models, tendril, pins and activity) have no switch, and listing them in the file does nothing. Auto titles are the title Vine, so switching it off replaces the old `WIVYN_AUTO_TITLE=0`.

The burgeon Vine seeds `~/.wivyn/extensions/pele/index.ts` (Mermaid diagram guidance and the `diagram_check` syntax check, `pele@1.12.0`) and `~/.wivyn/extensions/web/index.ts` (`web_fetch` and `web_search`) once from [apps/heartwood/seeds](../apps/heartwood/seeds) and never overwrites them. Pele and Web files seeded before WIVYN-78 export a plain extension whose tools declare no effect; delete the folder to get the current version on the next start.

## Memory

Memory is Markdown in the home, kept by the hiraeth and vesper Vines ([ADR-0018](DECISIONS/0018-hiraeth-memory.md)). Wivyn writes it with its own `write` and `edit`; the owner may edit or delete any of it, on the 记忆 page in the sidebar or in any editor, and a change reaches the next request. The page lists every file below by kind, shows it as Markdown, edits it in place, deletes it after asking, and searches memory and past conversations; it follows changes made elsewhere.

| File | Holds | In the prompt |
| --- | --- | --- |
| `USER.md` | Who the owner is | Always, up to 8,000 characters |
| `MEMORY.md` | Lasting facts and lessons | Always, up to 12,000 characters |
| `projects/<key>/MEMORY.md` | One project's conventions, commands and pitfalls | In that project's conversations, up to 12,000 characters |
| `memory/YYYY-MM-DD.md` | The day's notes, in local time | Never |
| `VESPER.md` | What Vesper did to memory and why, one dated section per run | Never |

A project's key is the base name of its directory, a dash and the first eight hex digits of the SHA-256 of its canonical path, for example `wivyn-3f2a9c1b`. A longer file is cut at its limit and ends with `[truncated: read <path> for the rest]`. The prompt also tells Wivyn which file holds what and gives their paths. Switching hiraeth off in Settings → Vines takes all of it out of the prompt and leaves the files alone.

Before a conversation is compacted, the vesper Vine reads the part about to be summarized away and adds what today's note does not have yet, with one request to the default model, as points under the time, the conversation's title and its project. The compaction does not wait for it. Every run adds a section to `VESPER.md`, including one that could not reach the model. With no model configured Vesper does nothing; switching it off in Settings → Vines stops it, and switching hiraeth off switches it off too.

Once a day, at the first start on a new day or within 15 minutes after midnight while Heartwood runs, Vesper reviews the last seven days of notes, with what the owner said in recent conversations, into `USER.md`, `MEMORY.md` and recent projects' memory. It promotes what recurs and removes what the notes show is outdated, with exact edits that keep each file under its limit, and adds a `Daily review` section to `VESPER.md` that says what changed and why. Its state, including a review planned but not yet written, is `~/.wivyn/vines/vesper/state.json`; a restart finishes that review without asking the model again, and leaves alone a file edited since the review read it. Settings → Vines → vesper runs a review now (`run`) and shows the last one (`status`).

Wivyn finds what is not in the prompt with two tools. `memory_search` looks through every memory file above (and `VESPER.md`) by paragraph and returns paths, lines and snippets; `session_search` looks through the owner's and Wivyn's messages in every other conversation, optionally in one project directory, and returns titles, times and snippets. Tool output is not searched. Every word of a query must appear; words match inside text, so Chinese needs no spaces, and words shorter than three characters fall back to a substring match. The index is `~/.wivyn/vines/hiraeth/index.sqlite` (SQLite FTS5 with the trigram tokenizer). It is brought up to date before each search, and deleting it is always safe: the next search rebuilds it from the files and conversations.

## Web and MCP

Web is a seeded Vine in `~/.wivyn/extensions/web/`. `web_fetch` is available out of the box without an API Key and cleans HTML into readable text (stripping script/style/template/svg blocks and decoding HTML entities, bounded to 40,000 characters). `web_search` reads `~/.wivyn/web.json` on demand (`{"apiKey":"<Brave Search key>"}` by default, `{"provider":"tavily"|"exa","apiKey":"..."}` or `{"provider":"searxng","baseUrl":"https://..."}`, with `WIVYN_WEB_API_KEY` as a fallback), so adding or updating `web.json` takes effect immediately without restarting Heartwood.

`~/.wivyn/mcp.json` contains standard named MCP servers.

```json
{
  "mcpServers": {
    "example": { "command": "/absolute/path/to/server", "args": [], "env": {} },
    "remote": { "url": "https://example.com/mcp", "headers": {} }
  }
}
```

Heartwood auto-connects stdio and streamable HTTP servers at startup. Commands run as the owner with the process environment plus explicit overrides. `tool_search` discovers matching names, descriptions and schemas and uses Pi Durable's `control.addTools` to expose deferred tools on the next request. They execute through the actual MCP client without tool grants or read-only attestations. `tool_call` also accepts an exact discovered name and arguments. Startup configuration changes require restarting Heartwood. There is no OAuth login UI or automatic reconnect in this milestone.

Tool discovery follows every `nextCursor` page; a repeated cursor fails that server and closes its client without publishing a partial catalog.

## Boundaries and decisions

Settings use the `models`, `graft`, `mcp` and `trellis` Vines over the one channel ([contracts](CONTRACTS.md#the-channel-adr-0017-wivyn-77)). Only Heartwood reads files, owns provider objects and writes SQLite. The renderer has no filesystem access.

HTTP diagnostics reject configured MCP before spawning a process or connecting, and reject home Vines before evaluating their modules. They install no home Vine watcher, file-skill prompt or plugin tools, so files added after startup cannot enter HTTP model requests. Home settings operations require private transport. These restrictions preserve the unauthenticated diagnostic adapter's boundary.

Two designs were compared. Adapting the old skill/MCP settings documents would retain switches, content identities and owner attestations in ordinary agent execution. The chosen design uses separate home-file modules and a new settings contract. This keeps frozen task APIs compatible while production v2 startup has no dependency on their grants. Named settings DTOs gather boundary rules in Accord. Model selection and extension updates use the existing Harness and registry rather than creating another runtime.

Runtime tests cover actual model requests before and after switching and restart, mode-0600 persistence, strict key-free replies, skill edits/deletion, TS registry replacement/failure/deletion, and a real MCP subprocess call. The isolated Electron smoke journey covers saving a model from a keyless launch, sending immediately and recovering configuration after keyless relaunch.
