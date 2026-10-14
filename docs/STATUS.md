# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: Pi Durable/SQLite Agent Engine merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4).** Electron + React/TypeScript with real Playwright window E2E is merged in [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14). Issue #18 replaces the unapproved Issues #15/#17 Reading Workbench appearance on Draft PR #16 with a **temporary MonoCode-inspired shell**. It retains the single real conversation, bounded composer, polling/admission logic and all ten actual Electron scenarios. Local macOS E2E passes; current hosted evidence is linked from PR #16 and the [new gallery](evidence/issue-18/README.md). Appearance awaits one quick owner review; this is not final UI/UX approval. Agent capabilities and reliability are next, with a complete redesign deferred. The current Vite/React GUI is only a browser development diagnostic. Unmerged GPUI experiment [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) is No-Go, not product code. No installer, tools, streaming or memory UI are claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented | Node 22.22.3, pnpm 10.6.0, frozen lockfile |
| Shared transport contract | Strict v1 app schemas | `packages/contracts/src/index.ts`, contract tests |
| Browser-only development diagnostic | React/Vite health polling and readiness | `apps/web`; **not an installable desktop app** |
| Electron Desktop + Playwright E2E | Merged in PR #14; local macOS and hosted Linux six-test runs passed | [Desktop](DESKTOP.md), [E2E](E2E.md), [Issue #13 evidence](evidence/issue-13/README.md) |
| Temporary desktop shell | Issue #18 implemented on Draft PR #16; unmerged, quick owner review pending | [Current scope](DESIGN-PREVIEW.md), [six actual Electron captures](evidence/issue-18/README.md); Issues #15/#17 evidence is historical |
| GPUI experimental PoC | No-Go; unmerged | [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) research only |
| Pi Durable runtime | Actual Harness and Node SQLite adapter | Pi Durable/Pi AI/Chord 1.2.0, `apps/engine/src/agent.ts` |
| Model access | Opt-in OpenAI-compatible chat-completions provider | Explicit engine-only URL/model/key; offline HTTP transport tests |
| Durable input and answer | Persisted stable app UUID, ordered input, committed assistant text | Real Harness settlement and reopen tests |
| Request idempotency | Same normalized payload converges across restart; conflict returns 409 | Concurrent duplicate, reopen, HTTP tests |
| Interrupted generation | Pending input resumes when configured; keyless history remains readable | Deterministic held-provider shutdown/reopen test |
| SQLite ownership | Exclusive lock and graceful close | Second-owner rejection, lifecycle tests; crash leaves manual stale-lock recovery |
| HTTP boundaries | Exact loopback Host/Origin, strict JSON, body limit | `pnpm smoke` |
| Dev lifecycle | Engine-only env loading, signal/startup cleanup | `scripts/lifecycle.test.mjs` |
| Current Node/React CI | Last verified green on Engine merge `3ae2720` | [CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38537663232) and [docs-check](https://github.com/Yeman-sker/Wivyn/actions/runs/38537662899); Linux xvfb Electron foundation passed in [PR #14 CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38571490762) |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Transcript persistence is not memory CRUD |
| Evaluation runner / performance baseline | Runner deferred; startup/process-tree observations attached by desktop E2E | [Methodology](EVALS.md) |
| Desktop packaging | Not implemented | Requires Electron lifecycle, testable bundled Engine and OS-specific install verification |

## Verification and limitations

The offline suite uses a real local HTTP provider, actual Harness generation, and SQLite rather than a persistence simulation. It checks durable answer settlement, request conflicts and retries, restart identity/history, interrupted calls, keyless pending recovery, sanitized provider failure, schema rejection, API boundaries, and dev process cleanup. The bundle check scans generated web assets for injected fake keys and Pi Durable references. See [reproduction commands](../README.md).

The configured local gateway passed the [real-provider restart diagnostic](evidence/issue-3/README.md) on 2026-10-14 using `antigravity/gemini-3.8-flash`: a synthetic answer committed, survived a process restart unchanged, and remained a single record after an identical retry. This proves the exercised gateway path, not model quality. No latency or quality improvement is claimed. Pending provider calls may be repeated after interruption. Committed answers are recovered without replay. SQLite WAL synchronous NORMAL has no asserted power-loss guarantee. SIGKILL leaves an ownership lock requiring manual recovery, and no automated crash-lock reclamation is attempted.

Windows cleanup, screen-reader behavior, encrypted storage, retention/export/delete UX, authenticated remote access, multiple conversations, pagination, and streaming remain unverified or deferred. Raw private runtime failure records may exist in SQLite; only fixed safe errors cross the public API. Exact executed commands and live provider evidence belong in the PR.

## Merged Issue #13 desktop slice

Electron 44.7.2/Playwright 1.64.1 opens a sandboxed local window; the Engine runs actual Pi Durable in utilityProcess with embedded Node 24.21.0. Six real-window scenarios cover keyless history/isolation, committed answer and full restart, lost ACK after admission, absent-admission same-ID UI retry, provider failure/disconnected draft, and interrupted model work. Each controlled quit verifies process metrics PIDs plus Engine owner exit and released ownership lock. Synthetic screenshots/traces and HTML/JSON reports are captured. See [evidence](evidence/issue-13/README.md) for exact local and hosted results.

Unsent ordinary drafts survive disconnect only while the window stays open. Ambiguous submissions persist across controlled app restart in a private sidecar. No automatic Engine restart, crash-lock reclamation, power-loss claim, installer, native IME certification, 10k-list result, model-quality claim or GPUI comparison is made.
