# Agent instructions for Wivyn

Read this file, then [docs/README.md](docs/README.md) and the README of every package you touch.

## What wins when things conflict

1. The owner's request for the current task.
2. Accepted ADRs, [PRODUCT](docs/PRODUCT.md) and [SECURITY](docs/SECURITY.md).
3. The code and its tests. [STATUS](docs/STATUS.md) must agree with them.

If a request conflicts with an invariant below, stop and say so instead of working around it.

## Invariants

- Wivyn is an **Electron desktop app**, not a website. **Pi Durable is the only Agent runtime** and its only kernel ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md)).
- Core capabilities (Tendril, Mien, Hiraeth, Graft, Burgeon) are always installed; everything else is a Vine (plugin): a Pi Durable extension plus a small manifest. Names come from the [glossary](docs/GLOSSARY.md) ([ADR-0015](docs/DECISIONS/0015-naming.md)).
- The agent is not gated: writes, shell commands, network access and tool use run without approval. Do not add permission layers, approval flows or capability ceilings.
- Identity, memory, skills and extensions are files in the Wivyn home (`~/.wivyn`); databases only index them.
- Only Heartwood (the core process) owns and writes the SQLite database. The GUI never depends on Pi Durable or the schema.
- Renderer: no Node integration, context isolation and sandbox on, a narrow preload API, validated senders and payloads. Provider secrets stay in Heartwood.
- Never commit secrets, transcripts, private memories, local SQLite data or prompts with private content.
- Pin dependency versions. A new framework, database or process manager needs the owner's approval.

## Working

- Stay in scope. Note missing work as a follow-up rather than broadening the change.
- Make the smallest end-to-end change that works, with a test where a test protects something real: data durability, a safety policy, an IPC boundary, or a core user journey. Do not write tests that only restate markup or copy.
- UI: build from the [component stack](docs/design/README.md#stack-one-library-per-job); restyle components through tokens and utilities, never through override stylesheets.
- Update `docs/STATUS.md` when user-visible behaviour changes, and add an ADR for a significant technical choice.
- Report facts. Never claim tests, benchmarks or screenshots that were not run. A performance claim needs a before/after measurement.

## Verification ([ADR-0010](docs/DECISIONS/0010-lean-verification.md))

```bash
pnpm typecheck && pnpm test && pnpm build && pnpm run docs   # every change
pnpm e2e:isolated   # only when needed: desktop smoke suite in OrbStack Docker + Linux + Xvfb
```

Desktop E2E is slow; do not run it on every change. Run it only for the cases listed in [ADR-0010](docs/DECISIONS/0010-lean-verification.md#decision) (desktop host, IPC, Heartwood lifecycle, bridge contracts, the E2E harness, runtime upgrades), at the end of a milestone, or when the owner asks. Use `pnpm run docs`, not `pnpm docs`. On macOS, run desktop E2E only through `pnpm e2e:isolated`. Never run native Electron E2E or set `WIVYN_ALLOW_NATIVE_E2E=1` unless the owner opts in. A Docker failure is a blocker, not a reason to fall back to native.

## Delivery

Work directly on `main` ([ADR-0012](docs/DECISIONS/0012-direct-to-main.md)): commit verified changes that name their Linear issue, push, and keep the issue's status current. Report what was run and what was not in the issue. Releases, deployments, and changes to security rules or this file are owner-only.
