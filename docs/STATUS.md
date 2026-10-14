# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: Pi Durable/SQLite Agent Engine merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4).** Electron + React/TypeScript + Playwright is the accepted **next Desktop direction**, **not yet implemented**. The current Vite/React GUI is only a browser development diagnostic. Unmerged GPUI experiment [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) is No-Go, not product code. No installable Desktop, native chat UI, tools, streaming or memory UI are claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented | Node 22.22.3, pnpm 10.6.0, frozen lockfile |
| Shared transport contract | Strict v1 app schemas | `packages/contracts/src/index.ts`, contract tests |
| Browser-only development diagnostic | React/Vite health polling and readiness | `apps/web`; **not an installable desktop app** |
| Electron Desktop + Playwright E2E | **Planned, not implemented** | [Desktop plan](DESKTOP.md) and [E2E gate](E2E.md) |
| GPUI experimental PoC | No-Go; unmerged | [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) research only |
| Pi Durable runtime | Actual Harness and Node SQLite adapter | Pi Durable/Pi AI/Chord 1.2.0, `apps/engine/src/agent.ts` |
| Model access | Opt-in OpenAI-compatible chat-completions provider | Explicit engine-only URL/model/key; offline HTTP transport tests |
| Durable input and answer | Persisted stable app UUID, ordered input, committed assistant text | Real Harness settlement and reopen tests |
| Request idempotency | Same normalized payload converges across restart; conflict returns 409 | Concurrent duplicate, reopen, HTTP tests |
| Interrupted generation | Pending input resumes when configured; keyless history remains readable | Deterministic held-provider shutdown/reopen test |
| SQLite ownership | Exclusive lock and graceful close | Second-owner rejection, lifecycle tests; crash leaves manual stale-lock recovery |
| HTTP boundaries | Exact loopback Host/Origin, strict JSON, body limit | `pnpm smoke` |
| Dev lifecycle | Engine-only env loading, signal/startup cleanup | `scripts/lifecycle.test.mjs` |
| Current Node/React CI | Last verified green on Engine merge `3ae2720` | [CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38537663232) and [docs-check](https://github.com/Yeman-sker/Wivyn/actions/runs/38537662899); Electron E2E not set up |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Transcript persistence is not memory CRUD |
| Evaluation runner / performance baseline | Not implemented | `docs/EVALS.md` |
| Desktop packaging | Not implemented | Requires Electron lifecycle, testable bundled Engine and OS-specific install verification |

## Verification and limitations

The offline suite uses a real local HTTP provider, actual Harness generation, and SQLite rather than a persistence simulation. It checks durable answer settlement, request conflicts and retries, restart identity/history, interrupted calls, keyless pending recovery, sanitized provider failure, schema rejection, API boundaries, and dev process cleanup. The bundle check scans generated web assets for injected fake keys and Pi Durable references. See [reproduction commands](../README.md).

The configured local gateway passed the [real-provider restart diagnostic](evidence/issue-3/README.md) on 2026-10-14 using `antigravity/gemini-3.8-flash`: a synthetic answer committed, survived a process restart unchanged, and remained a single record after an identical retry. This proves the exercised gateway path, not model quality. No latency or quality improvement is claimed. Pending provider calls may be repeated after interruption. Committed answers are recovered without replay. SQLite WAL synchronous NORMAL has no asserted power-loss guarantee. SIGKILL leaves an ownership lock requiring manual recovery, and no automated crash-lock reclamation is attempted.

Windows cleanup, real Electron Playwright E2E, screen-reader behavior, encrypted storage, retention/export/delete UX, authenticated remote access, multiple conversations, pagination, and streaming remain unverified or deferred. Raw private runtime failure records may exist in SQLite; only fixed safe errors cross the public API. Exact executed commands and live provider evidence belong in the PR.
