# First GitHub Issue seed

This is a one-time *draft to publish as a GitHub Issue*, not a second task tracker. Once the Issue exists, the Issue is authoritative. Remove this seed in a later docs-cleanup PR if desired.

## Title

`P0-001: Bootstrap runnable monorepo and typed GUI-engine contract`

## Goal

Turn the docs-only scaffold into a runnable, safe vertical skeleton for Wivyn, WITHOUT implementing the full agent runtime yet.

## Read before work

`AGENTS.md`, `docs/PRODUCT.md`, `docs/ARCHITECTURE.md`, `docs/CONTRACTS.md`, `docs/SECURITY.md`, and ADR-0001.

## Scope

- Add reproducible pinned package manager tooling and TypeScript strict build configuration.
- Implement Vite/React app showing a real local engine connection and a connection error state.
- Implement a loopback-bound Node engine with `/health` and a typed API handler or transport stub.
- Create a typed shared contract package with runtime validation and roundtrip tests for message submission and an event envelope.
- Make dev, typecheck, test and build commands work from the root.
- Make CI run docs check, typecheck and tests; include a smoke test.
- Document how to run it locally and update `docs/STATUS.md`.

## Out of scope

- No real model or durable integration in this Issue (P0-002).
- No shell / filesystem write tools and no unrestricted remote access.
- No Tauri packaging, plugin marketplace or polished app graphics.

## Acceptance criteria

1. One root command starts both frontend and backend on loopback.
2. GUI displays engine-connected / disconnected states correctly, without mock success.
3. `node scripts/check-docs.mjs`, typecheck, tests and build pass on clean install.
4. At least one schema/contract test and one API smoke test pass.
5. API keys do not appear in frontend bundles. Engine binds only to 127.0.0.1.
6. README and STATUS truthfully document working commands and limitations.
7. PR includes screenshots or a short reproduction, commands, test results and remaining risks.

## Implementation instructions for Codex

Work on an isolated branch, commit only scope-related files, open a draft PR linking this Issue, and do not merge it. If exact framework versions conflict, choose tested versions, pin them, and state the decision in the PR.
