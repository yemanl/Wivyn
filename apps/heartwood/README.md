# Heartwood

Heartwood owns one Pi Durable Harness, the provider configuration and SQLite. `desktop.ts` is the utility-process entry; `serve.ts` opens the agent and serves the built-in Vines over the private parent port (`trellis/channel.ts`, `trellis/host.ts`, `built-ins.ts`); `agent.ts` binds the runtime; `transcript.ts` projects native Rings into the [transcript contract](../../docs/CONTRACTS.md#transcript-v2-wivyn-36).

## What every conversation gets

- **Tendril** (`core/tendril.ts`): Pi Durable `read`/`write`/`edit`/`bash`, ungated, starting in the saved project directory or the home directory.
- **Mien** (`core/mien.ts`): the system prompt from `~/.wivyn/SOUL.md`, `USER.md`, the project's `AGENTS.md`/`CLAUDE.md` and the environment.
- **Ask** (`core/ask.ts`): `ask_owner`, answered durably by the owner ([ADR-0016](../../docs/DECISIONS/0016-ask-owner.md)).
- **Turn changes** (`core/turn-changes.ts`, `core/file-changes.ts`): durable per-turn Git project deltas and known-write intent (WIVYN-43).
- **Home extensions**: hot-reloaded TS/JS Vines from `~/.wivyn/extensions` (`core/vines.ts`), MCP servers from `mcp.json` with deferred tool discovery (`core/plugins.ts`), and file Skills from `~/.wivyn/skills` (`core/file-skills.ts`). `prepareHome` seeds the Web and Pele Vines.

Every conversation is reconfigured with the current extension selection at startup and whenever a Vine changes.

## Lifecycle

Only Heartwood writes SQLite. An exclusive `engine.lock` protects ownership; close stops wakes, drains operations, cancels native work and releases the lock after Harness shutdown. Project selection canonicalizes an existing directory and commits it with native `pi.agent.cwd`; it is refused while any admitted input is pending. Model settings resolve from the home file before the environment ([configuration](../../docs/FILE-CONFIGURATION.md)). The 32,768-token gateway uses a native compaction policy with 4,096 reserved tokens, 8,192 recent tokens and a 4,096-token background lead.

`pnpm test` runs the real Harness and SQLite against deterministic local provider and MCP fixtures; no real provider is required.
