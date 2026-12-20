# ADR-0028: Deterministic Engineering Guardrails and Runtime Verification

> **Accepted** Engineering checks and native runtime verification.

- **Status:** Accepted
- **Date:** 2026-11-22
- **Related:** [ADR-0010 (Lean verification)](0010-lean-verification.md), [ADR-0014 (v2 architecture)](0014-v2-architecture.md), [ADR-0019 (Native macOS app)](0019-native-core.md)

## Context

As Wivyn evolved rapidly across TypeScript (`apps/core`, `packages/protocol`, `scripts/`) and Swift (`apps/macos/Wivyn`, `apps/macos/WivynKit`), structural drift accumulated faster than manual code review could catch:

1. **Unformatted and minified TypeScript**: Large sections of the mind subsystem (`pulse/`, `memory/`, `emotion/`, `self/`) were written in compressed single-line style (300–1,700 characters per line), hurting readability and reviewability.
2. **Boundary leaks**: Direct `Date.now()` calls leaked into core modules instead of using `ctx.now`, cross-module value imports bypassed `runtime/` and `ctx.api`, and `runtime/` imported a module type directly.
3. **Script blind spot**: `scripts/*.ts` were outside `pnpm typecheck`, allowing stale imports and broken GUI smoke checks to go unnoticed.
4. **Swift design-token & hygiene drift**: Over 150 raw `.font(.system(size: ...))`, raw `Color`/`NSColor`, and bare animation curves bypassed `Theme.swift` and `Motion.swift`, while `Session.swift` grew to nearly 3,000 lines.
5. **UI test drift**: `scripts/gui-smoke.ts` drifted behind single-gateway settings and rewind copy changes, and there was no automated check tying documented UI surfaces to real Swift accessibility identifiers.

## Decision

Introduce a fast, deterministic, zero-flake quality gate (`pnpm check`) that complements [ADR-0010](0010-lean-verification.md) without adding brittle copy/markup tests:

1. **Unified Formatter & Linter (`@biomejs/biome`)**:
   - Pin Biome in `package.json` with `biome.json` enforcing consistent formatting (2-space indent, single quotes, 110-char line width) and strict TypeScript linting (`noExplicitAny: "error"` on production code, relaxed overrides for tests/evals).
   - Expose `pnpm lint` and `pnpm format`.

2. **Full Script Typechecking (`tsconfig.scripts.json`)**:
   - Include all `scripts/**/*.ts` in `pnpm typecheck` so automation, packaging, guardrails, and GUI verification scripts never silently rot.

3. **Custom Architectural Guardrails (`scripts/guardrails.ts` + `scripts/guardrails-baseline.json`)**:
   - Every failure prints the exact file, line, rule ID, root cause, and a concrete fix instruction.
   - **Zero-tolerance rules** (must always be 0):
     - `core-no-date-now`: use `ctx.now` or `runtime/clock.ts`.
     - `core-no-cross-module-value-import`: use `import type`, `ctx.api`, or lift shared pure helpers to `runtime/`.
     - `core-no-runtime-module-leak`: `apps/core/src/runtime/` never imports from `../modules/`.
     - `no-legacy-aliases`: ban deprecated historical aliases (`VINE_ERROR`).
     - `feature-map-drift`: every file/screenshot referenced in `.wivyn/feature-map.json` must exist on disk, and every accessibility identifier referenced in `scripts/gui-smoke.ts` must exist in `apps/macos/Wivyn/**/*.swift`.
   - **Monotonic ratchet budgets** (checked against `scripts/guardrails-baseline.json`; can tighten via `--tighten-baseline` and never regress):
     - `swift-raw-font`, `swift-raw-color`, `swift-raw-animation` (ratcheted down to `0` across `apps/macos/Wivyn/`).
     - `ts-minified-line` and oversized-file budgets for TypeScript and Swift source files.
   - Guardrails themselves are unit-tested in `scripts/guardrails.test.ts` on temporary fixtures.

4. **Canonical Runtime Verification Surfaces**:
   - Maintain `.wivyn/feature-map.json` as the living atlas of user-facing screens and shared UI terminology (superseding the earlier `docs/FEATURE-MAP.md`).
   - Provide `pnpm verify:app` (`scripts/verify-app.ts`) for fast, background, zero-focus-steal `cua-driver` tree snapshots and screenshots of `UITest` builds.
   - Lock core algorithmic and state-machine invariants with deterministic, seed-reproducible property-based tests in both TypeScript (`apps/core/src/modules/task/merge.property.test.ts`, `apps/core/src/runtime/serial-queue.property.test.ts`) and Swift (`apps/macos/WivynKit/Tests/WivynKitTests/StateMachinePropertyTests.swift`), documented alongside [turn lifecycle](../architecture/conversations.md).

## Consequences

- **Faster, self-correcting feedback**: `pnpm check` runs `typecheck` + Biome lint + architectural guardrails + doc link checks in a few seconds, catching boundary violations and stale UI IDs before tests even start.
- **No more silent regressions**: Design-token bypasses, `Date.now()` leaks, cross-module value imports, and stale `.wivyn/feature-map.json` / `gui-smoke.ts` references fail the guardrail check with actionable diagnostics.
- **Gradual debt paydown without churn**: File-size ratchets prevent new god-files while allowing deliberate decomposition at a sustainable pace.
- **Cost**: Updating `.wivyn/feature-map.json` or `gui-smoke.ts` requires matching files and Swift identifiers to exist first; lowering a ratchet requires running `pnpm exec tsx scripts/guardrails.ts --tighten-baseline`.

## Review

Revisit if Wivyn adds a second UI surface or splits `apps/core` into separate workspace packages.
