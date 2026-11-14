# ADR-0010: Lean verification

> **Amended** by [ADR-0019](0019-native-core.md) (accepted, 2026-11-13): the Electron E2E suite is replaced by one background native GUI smoke suite, `pnpm smoke:gui`, driven by `cua-driver` (WIVYN-106). The rest stands.

Status: owner decision, 2026-10-23. Supersedes the "complete isolated Electron suite", exact-head evidence and per-Issue evidence-record requirements of [ADR-0009](0009-local-verification-gates.md) and AUTONOMOUS-DEVELOPMENT (retired 2026-11-09). ADR-0006's choice of Electron with Playwright stays. Amended by [ADR-0011](0011-frontend-v2.md): the UI journeys were removed with the old renderer and come back as the new one is built. Amended the same day by the owner: desktop E2E runs on demand, not on every change (see Decision).

## Context

By October 2026 the repository held about 880 test cases and 24 MB of evidence records. Most of the desktop E2E (171 cases) and renderer unit tests (306) asserted exact copy, markup and focus details, or regexed source files to enforce past styling decisions. A full isolated run took about an hour. A presentation-only rebuild broke dozens of these tests while the product worked, and the evidence trail was mostly per-Issue snapshots that nobody reads.

## Decision

- Keep tests that protect something real: durable data, safety policies (file writes, tools, MCP, Skills, Web), strict IPC and contract validation, the native-E2E guard, and a handful of core desktop journeys.
- Desktop E2E is one smoke suite, `tests/desktop/smoke.spec.ts`: the security boundary, an answer surviving a full quit, a visible provider failure, conversation management, every panel opening, and memory durability. It still runs only through `pnpm e2e:isolated`.
- The renderer has no markup-level unit tests. UI behaviour is covered by the smoke suite and by review in the design preview (`apps/pergola/preview/`).
- Verification before every push to `main` ([ADR-0012](0012-direct-to-main.md)): `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm run docs`. The Linear issue lists what ran. Per-Issue evidence directories are no longer kept.
- Desktop E2E (`pnpm e2e:isolated`) is slow, so it runs only when a change touches what only a real window proves:
  - the desktop host: `apps/desktop` main or preload, IPC handlers, the `wivyn://` protocol and CSP, window or process lifecycle;
  - Engine startup, shutdown, restart persistence or its worker transport;
  - bridge shapes in `packages/accord`;
  - the E2E harness itself (`tests/desktop`, `tests/isolated`, `scripts/e2e-*`);
  - Electron, Playwright or Node upgrades.

  It also runs once at the end of each milestone, and whenever the owner asks. Everything else, including renderer-only UI work, docs and Engine logic covered by unit tests, skips it; UI is checked in the design preview. The Linear issue says whether E2E ran, and why or why not.

## Consequences

Feedback takes minutes, and UI work is not blocked by copy assertions or by a Docker run. A regression in a journey can go unnoticed until the next E2E run; the milestone run bounds that gap. Edge-case recovery paths in the renderer (lost acknowledgements, race windows) are no longer pinned by tests. When one of them breaks in practice, add a focused test for that case rather than restoring the old suites. The removed tests stay in git history.
