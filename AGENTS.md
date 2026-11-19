# Agent instructions for Wivyn

Read this file, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for where everything lives, and the README of every package you touch.

## What wins when things conflict

1. The owner's request for the current task.
2. Accepted ADRs and [PRODUCT](docs/PRODUCT.md).
3. The code and its tests. [STATUS](docs/STATUS.md) must agree with them.

If a request conflicts with an invariant below, stop and say so instead of working around it.

## Invariants

- Wivyn is a **native macOS desktop app**, not a website ([ADR-0019](docs/DECISIONS/0019-native-core.md)). **Pi Durable is the only Agent runtime** and its only kernel ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md)).
- The core is a **fixed set of modules, not a plugin platform**: no plugin host, module switches or code extensions loaded at run time. Wivyn extends itself with Skills, scripts and MCP. Parts have **plain industry names, no aliases**; old wisteria names remain only in historical records ([ADR-0019](docs/DECISIONS/0019-native-core.md)).
- The agent is not gated: writes, shell commands, network access and tool use run without approval. Do not add permission layers, approval flows or capability ceilings.
- Skills and extensions remain files in the Wivyn home (`~/.wivyn`); identity and mind state (self, memory, emotion and pulse) have their source of truth in core-owned module SQLite databases ([ADR-0022](docs/DECISIONS/0022-mind.md)).
- Only the core process (today `apps/core`) owns and writes the SQLite database. The app never depends on Pi Durable or the schema, and talks to the core only through the protocol package.
- Provider secrets stay in the core; the app never reads them or the database.
- Never commit secrets, transcripts, private memories, local SQLite data or prompts with private content.
- Pin dependency versions. A new framework, database or process manager, and every third-party Swift package, needs the owner's approval.

## Working

- Stay in scope. Note missing work as a follow-up rather than broadening the change.
- Make the smallest end-to-end change that works, with a test where a test protects something real: data durability, a safety policy, an IPC boundary, or a core user journey. Do not write tests that only restate markup or copy.
- UI: the native app takes every colour and size from its tokens and builds its own components from system controls ([ADR-0019](docs/DECISIONS/0019-native-core.md)). The owner's experience of the running app is the only acceptance.
- Update `docs/STATUS.md` when user-visible behaviour changes, and add an ADR for a significant technical choice.
- Report facts. Never claim tests, benchmarks or screenshots that were not run. A performance claim needs a before/after measurement.

## Verification ([ADR-0010](docs/DECISIONS/0010-lean-verification.md))

```bash
pnpm typecheck && pnpm test && pnpm build && pnpm run docs   # every change
```

Use `pnpm run docs`, not `pnpm docs`. The native app's end-to-end check is `pnpm smoke:gui` (background GUI smoke through `cua-driver`, [ADR-0019](docs/DECISIONS/0019-native-core.md#5-verification)), with WivynKit `swift test` and `xcodebuild`; the core's fixture tests drive it through the protocol.

## Delivery

Work directly on `main` ([ADR-0012](docs/DECISIONS/0012-direct-to-main.md)): commit verified changes that name their Linear issue, push, and keep the issue's status current. Report what was run and what was not in the issue. Releases and deployments are owner-only.
