# ADR-0010: Lean verification

Status: owner decision, 2026-10-23. Supersedes the "complete isolated Electron suite", exact-head evidence and per-Issue evidence-record requirements of [ADR-0009](0009-local-verification-gates.md) and [AUTONOMOUS-DEVELOPMENT](../AUTONOMOUS-DEVELOPMENT.md). ADR-0006's choice of Electron with Playwright stays. Amended by [ADR-0011](0011-frontend-v2.md): the UI journeys were removed with the old renderer and come back as the new one is built.

## Context

By October 2026 the repository held about 880 test cases and 24 MB of evidence records. Most of the desktop E2E (171 cases) and renderer unit tests (306) asserted exact copy, markup and focus details, or regexed source files to enforce past styling decisions. A full isolated run took about an hour. A presentation-only rebuild broke dozens of these tests while the product worked, and the evidence trail was mostly per-Issue snapshots that nobody reads.

## Decision

- Keep tests that protect something real: durable data, safety policies (file writes, tools, MCP, Skills, Web), strict IPC and contract validation, the native-E2E guard, and a handful of core desktop journeys.
- Desktop E2E is one smoke suite, [`tests/desktop/smoke.spec.ts`](../../tests/desktop/smoke.spec.ts): the security boundary, an answer surviving a full quit, a visible provider failure, conversation management, every panel opening, and memory durability. It still runs only through `pnpm e2e:isolated`.
- The renderer has no markup-level unit tests. UI behaviour is covered by the smoke suite and by review in the design preview (`apps/renderer/preview/`).
- Verification before merge: `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm run docs` and `pnpm e2e:isolated`. The PR lists what ran. Per-Issue evidence directories are no longer kept.

## Consequences

Feedback takes minutes, and UI work is not blocked by copy assertions. Edge-case recovery paths in the renderer (lost acknowledgements, race windows) are no longer pinned by tests. When one of them breaks in practice, add a focused test for that case rather than restoring the old suites. The removed tests stay in git history.
