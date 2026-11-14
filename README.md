# Wivyn

> Grows with you.

Wivyn is a local-first personal AI agent for the owner's Mac, with strong coding ability. It runs as a **native macOS app** in `apps/macos` over the core ([ADR-0019](docs/DECISIONS/0019-native-core.md); the Electron app was deleted in WIVYN-90, with `1f27b5e` as the last commit that has it). See [Status](docs/STATUS.md).

The core is `apps/core`: Node.js + strict TypeScript, Pi Durable/Pi AI and the SQLite storage (`wivyn.sqlite` and derived memory search index). `packages/protocol` holds the protocol schemas the app and core share. Model, Skills, Web and MCP settings are files in the Wivyn home ([file configuration](docs/CONFIGURATION.md)).

## Wivyn's computer and home ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md))

Every conversation has a real computer: Pi Durable's `read`, `write`, `edit` and `bash`, with no approval step. Tools start in the conversation's selected project directory, or the owner's home directory. **The agent can change or delete anything your user account can**; use git and the transcript to recover.

Wivyn's identity and memory live in plain files in `~/.wivyn` on Stable (`~/.wivyn-dev` in Dev, `~/.wivyn-nightly` in Nightly, or override with `WIVYN_HOME`): `SOUL.md` (seeded on first start; who Wivyn is), `USER.md` (what Wivyn knows about you), `MEMORY.md` (lasting facts) and `projects/<name>-<hash>/MEMORY.md` (one project's conventions and pitfalls). They go into every prompt, the project memory only in that project, together with `AGENTS.md` or `CLAUDE.md` from the working directory. Wivyn edits them itself, and so can you ([ADR-0018](docs/DECISIONS/0018-hiraeth-memory.md)).

## Storage and recovery

Only the core owns `wivyn.sqlite` and its WAL files in its data directory (`WIVYN_DATA_DIRECTORY`). This private directory contains prompts, answers and runtime records. No v1 database or memory migration runs. Identity, memory and skills live as files in the Wivyn home. Export, retention and secure erasure remain unavailable.

Exclusive `engine.lock` (in `WIVYN_DATA_DIRECTORY`) and `home.lock` (in `WIVYN_HOME`) directories prevent two core writers. Graceful shutdown aborts an incomplete model call and closes storage before releasing ownership. On restart, configured cores resume pending input from the durable checkpoint; an unfinished model request may be sent again. Committed answers are reused. This is not an exactly-once guarantee for provider requests. SQLite uses upstream WAL with synchronous NORMAL; process-restart tests do not establish power-loss guarantees.

Each lock records `{ pid, startedAt }` in `owner`, so stale locks from a dead process or a reused PID are reclaimed automatically on startup. A lock held by a live matching process, or a legacy bare-PID lock without `startedAt`, blocks startup for manual inspection. Never remove SQLite or WAL files to clear a lock. Recovery without model configuration preserves readable history and leaves pending work awaiting configuration.

## Verify

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
pnpm smoke
```

Default tests require no credentials. They use a local deterministic HTTP provider with the actual Pi Durable Harness and SQLite, including answer settlement, idempotency, shutdown/reopen, interrupted generation and safe failures. No real-provider quality or speed claim follows from these checks. Node 22 may print its SQLite experimental warning.

## Repository layout

```text
apps/core/           the core process: runtime/ hosts the modules, modules/<name>/ is each feature
apps/macos/          the native macOS app (SwiftUI + WivynKit)
packages/protocol/   the schemas between the app and the core, one file per module
evals/               coding evaluation tasks
scripts/             one file per pnpm command
docs/                documentation; start with docs/ARCHITECTURE.md
```

[ARCHITECTURE](docs/ARCHITECTURE.md) maps every directory and module and says where to look for a given question. Read [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md) before contributing. Linear issues define scope.
