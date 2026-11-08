# Heartwood

Heartwood is Trellis plus the built-in Vines ([ADR-0017](../../docs/DECISIONS/0017-trellis.md)). `desktop.ts` is the utility-process entry. `serve.ts` lists the built-in Vines, opens Trellis and serves it over the private parent port (`trellis/channel.ts`).

## Trellis

`trellis/trellis.ts` is the only host. It locks the data directory (`trellis/lock.ts`), defines every built-in Vine, loads the user Vines from `~/.wivyn/extensions` (`trellis/user-vines.ts`) and the owner's switches from `~/.wivyn/vines.json` (`trellis/switches.ts`). It installs the Vines that should run into one Pi Durable registry, in install order, and opens one Harness over `rings.sqlite`. The Harness takes its models and execution environment from the one running Vine that provides each, and its settings from all of them. Then Trellis starts the Vines, each after the Vines it `requires`. It routes each `call(vine, method, input)` to the Vine's method table, forwards each Vine's events, and stops the Vines in reverse order on close. Trellis knows no feature.

A Vine that is switched off, or whose required Vines are not running, is stopped and uninstalled but stays known: its stopped instance describes it in Settings, and switching it on makes a fresh one from its factory or file. `trellis.switch` writes `vines.json` and rearranges without a restart; `trellis.changed` tells the window. Essential Vines have no switch.

A Vine (`@wivyn/vine`, in `packages/vine`; guide in [VINES](../../docs/VINES.md)) is a Pi Durable extension plus `methods`, an `api` for other Vines, `provides`, `requires`, `essential`, `start` and `stop`. Its factory receives a `VineContext`: `home`, `directory` (`~/.wivyn/vines/<name>` for a built-in), `harness()`, `use(name)` for another Vine's api, `has(name)`, `emit(event, payload)` and `tool(name)`. A tool may declare its `effect` (`none`, `files`, otherwise unknown), its `content` kind and whether it `waitsOnOwner`. A Vine can wrap every installed tool with one effect, so the changes Vine observes any `files` tool without knowing who wrote it.

## Built-in Vines (`vines/`)

In install order:

- **mien**: the system prompt from `~/.wivyn/SOUL.md` (seeded), the project's `AGENTS.md`/`CLAUDE.md` and the environment.
- **hiraeth**: memory as files ([ADR-0018](../../docs/DECISIONS/0018-hiraeth-memory.md)): `USER.md`, `MEMORY.md` and the project's `projects/<key>/MEMORY.md` in every prompt, within their limits, and where each kind of memory goes. `memory_search` and `session_search` search every memory file and past conversations through an FTS5 trigram index in `~/.wivyn/vines/hiraeth`, brought up to date before each search; the window searches through its `search` method. Its api gives other Vines the paths, search, and reads and writes of the memory files, and refuses any other path. Its methods `files`, `read`, `write`, `remove` and `search` serve the 记忆 page through the same checks (an absolute memory file path, no `..`, no symbolic link), and its `changed` event says a memory file changed, whoever changed it.
- **tendril**: Pi Durable `read`/`write`/`edit`/`bash`, ungated, in the saved project directory or the home directory, and read-only `find` (glob) and `grep` (regular expression), which follow `.gitignore` in Git and return a match count for the transcript's `search` rows. Provides the execution environment.
- **todo**: `todo_write`, Wivyn's task list for multi-step work, kept in the conversation's Pi Durable document (forks start with the list as it was at the fork). Its prompt section asks for a list before three or more steps; `read` gives the list and `changed` says it was written.
- **task**: `task`, subagents. Each call runs an `explore` (tools with effect `none`) or `general` subagent in a child conversation owned by the call, so stopping the turn stops it, and returns its answer; several calls run in parallel. A subagent has the same prompt sections and memory, but no `task` and no tool that `waitsOnOwner`.
- **ask**: `ask_owner`, answered durably by the owner ([ADR-0016](../../docs/DECISIONS/0016-ask-owner.md)). It `waitsOnOwner`, so subagents do not get it.
- **mcp**: MCP servers from `mcp.json` with deferred tool discovery.
- **graft**: file Skills from `~/.wivyn/skills`, listed in the prompt with their `origin` when a Vine drafted them. Its api's `draft` lets a Vine write a Skill of its own origin and never replaces anyone else's.
- **burgeon**: seeds every Vine in `seeds/` (Pele and Web, real typed files) once and tells the model how to write a Vine, pointing it at the guide.
- **changes**: durable per-turn Git project deltas and known-write intent for `files` tools (WIVYN-43). Conversations shows its deltas when it runs.
- **models**: the model configuration from `~/.wivyn/config.json` or the environment, readiness, discovery, tests and the composer. Provides the models and the compaction settings. Its api's `complete` makes one request to the default model for a Vine that needs a model of its own.
- **pins**: pinned conversations.
- **title**: names a new conversation from its first message.
- **vesper**: reflects on memory ([ADR-0018](../../docs/DECISIONS/0018-hiraeth-memory.md)). Before a compaction it asks the default model for what the part being summarized away adds to today's note and appends it through hiraeth; it never holds up or changes the compaction. Once a day it reviews the week's notes into the curated files with exact edits, planned by one model call and saved in `~/.wivyn/vines/vesper/state.json` before they are written, so a restart finishes them. While Graft runs, the review also drafts Skills (`origin: vesper`) for procedures done at least twice, and never again one the owner deleted. Every run is logged in `VESPER.md`. `run` and `status` review now and report the last review. It requires hiraeth.
- **activity**: the live tool activity stream.
- **conversations**: the registry, admissions, the transcript snapshot, submit and cancel. Its api gives other Vines the conversation list, each conversation's messages after a given entry, and `child`, which registers a child conversation under a parent: readable by id, never listed, never written to by the owner. It starts last because it resumes the saved work.

## Lifecycle

Only Heartwood writes SQLite. An exclusive `engine.lock` protects ownership. Close waits for running calls, stops the Vines, closes the Harness and then releases the lock. Project selection canonicalizes an existing directory and commits it with native `pi.agent.cwd`; it is refused while any admitted input is pending. Model settings resolve from the home file before the environment ([configuration](../../docs/FILE-CONFIGURATION.md)). The 32,768-token gateway uses a native compaction policy with 4,096 reserved tokens, 8,192 recent tokens and a 4,096-token background lead.

`pnpm test` runs the real Harness and SQLite against deterministic local provider and MCP fixtures; no real provider is required. Tests sit beside the Vine they cover and open Heartwood through `fixtures/heartwood.ts`, which calls Trellis with the same typed clients Pergola uses.
