# Wivyn

> Grows with you.

Wivyn is a local-first personal AI agent for the owner's Mac, with strong coding ability. It runs as a **native macOS app** in `apps/macos` over the core ([ADR-0019](docs/DECISIONS/0019-native-core.md); the Electron app was deleted in WIVYN-90, with `1f27b5e` as the last commit that has it). See [Status](docs/STATUS.md).

The core is `apps/core`: Node.js + strict TypeScript, Pi Durable/Pi AI and the SQLite storage (`wivyn.sqlite`, module mind databases and a derived session search index). `packages/protocol` holds the protocol schemas the app and core share. Model, Skills, Web and MCP settings are files in the Wivyn home ([file configuration](docs/CONFIGURATION.md)).

## Wivyn's computer and home ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md))

Every conversation has a real computer: Pi Durable's `read`, `write`, `edit` and `bash`, with no approval step. Tools start in the conversation's selected project directory, or the owner's home directory. **The agent can change or delete anything your user account can**; use git and the transcript to recover.

Wivyn's identity and subjectivity base are neutral code constants in `context`; home files do not set her personality. Memory, emotion and self live in core-owned module SQLite stores coordinated through pulse's changeset log ([ADR-0022](docs/DECISIONS/0022-mind.md)). Local recall and bounded turn thoughts precede a request; queued introspection and explicit remember/revise tools write supported memory afterwards. Skills and configuration remain home files. The native mind page exposes 脉络, 记忆 and 修枝: daily feelings, concerns, learned self, graph memories, evidence and compensated rollback. Sleep and idle exploration continue outside foreground turns; explorations open read-only in the app. The old file-memory architecture is removed without import. See the [0.3.0 release checklist](docs/RELEASE-030.md) before upgrading Stable.

## Storage and recovery

Only the core owns `wivyn.sqlite` and its WAL files in its data directory (`WIVYN_DATA_DIRECTORY`). This private directory contains prompts, answers and runtime records. No v1 database or memory migration runs. Identity is a code constant; mind state uses module SQLite databases and Skills remain home files. Export, retention and secure erasure remain unavailable.

Exclusive `engine.lock` (in `WIVYN_DATA_DIRECTORY`) and `home.lock` (in `WIVYN_HOME`) directories prevent two core writers. Graceful shutdown aborts an incomplete model call and closes storage before releasing ownership. On restart, configured cores resume pending input from the durable checkpoint; an unfinished model request may be sent again. Committed answers are reused. This is not an exactly-once guarantee for provider requests. SQLite uses upstream WAL with synchronous NORMAL; process-restart tests do not establish power-loss guarantees.

Each lock records `{ pid, startedAt }` in `owner`, so stale locks from a dead process or a reused PID are reclaimed automatically on startup. A lock held by a live matching process, or a legacy bare-PID lock without `startedAt`, blocks startup for manual inspection. Never remove SQLite or WAL files to clear a lock. Recovery without model configuration preserves readable history and leaves pending work awaiting configuration.

## Verify

```sh
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
pnpm smoke
```

Default tests require no credentials. They use a local deterministic HTTP provider with the actual Pi Durable Harness and SQLite, including answer settlement, idempotency, shutdown/reopen, interrupted generation and safe failures. No real-provider quality or speed claim follows from these checks. Node 22 may print its SQLite experimental warning.

`pnpm eval:mind:c1` emits deterministic C1 metrics; `pnpm eval:mind:live:c1` uses the existing model environment for scored synthetic memory/abstention cases and a separate judge request. Real-provider evaluation is separate from default tests. Measured results and unfinished gates are in [EVALS](docs/EVALS.md#c1-exit-baseline-wivyn-153-2026-11-14).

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

`pnpm eval:cache --isolated` runs the unchanged twelve-turn WIVYN-121 workload through a temporary real core with exact provider usage telemetry; `--off memory,emotion,self,pulse` supplies the paired mind-off mode. The default command still drives the installed Nightly UI. `pnpm eval --preflight --repeat 2` probes availability first and stops on provider 402/403/429 or an explicit quota error.

Evaluation usage is tracked per upstream request. Reports retain known token subtotals and an explicit unreported-request count when a total is unknown; provider limits stop forwarding, while ordinary model text mentioning quota does not.


`pnpm nightly:seed` exports Stable's four mind databases read-only and copies whitelisted configuration/Skills to Nightly. Existing Nightly mind databases are retained in a backup directory before replacement. `pnpm nightly:seed --blank` skips mind export and removes the active Nightly mind databases into that backup. Source main/WAL files are unchanged; SQLite may rebuild its SHM index. See [ADR-0020](docs/DECISIONS/0020-packaging-and-channels.md) for isolation, replay and runtime cleanup. Seeding actual installed channels is an owner operation.
