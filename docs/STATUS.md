# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: durable engine merged in main; Issue #9 adds a native GPUI technical PoC pending owner review.** The React GUI remains a connection diagnostic. The native executable is a local validation artifact, not a shipped desktop product. No tools, streaming chat UI, or preference memory are claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented | Node 22.22.3, pnpm 10.6.0, frozen lockfile |
| Shared transport contract | Strict v1 app schemas | `packages/contracts/src/index.ts`, contract tests |
| React GUI | Health polling, retry, agent readiness | Existing connection flow; no chat composer |
| Pi Durable runtime | Actual Harness and Node SQLite adapter | Pi Durable/Pi AI/Chord 1.2.0, `apps/engine/src/agent.ts` |
| Model access | Opt-in OpenAI-compatible chat-completions provider | Explicit engine-only URL/model/key; offline HTTP transport tests |
| Durable input and answer | Persisted stable app UUID, ordered input, committed assistant text | Real Harness settlement and reopen tests |
| Request idempotency | Same normalized payload converges across restart; conflict returns 409 | Concurrent duplicate, reopen, HTTP tests |
| Interrupted generation | Pending input resumes when configured; keyless history remains readable | Deterministic held-provider shutdown/reopen test |
| SQLite ownership | Exclusive lock and graceful close | Second-owner rejection, lifecycle tests; crash leaves manual stale-lock recovery |
| HTTP boundaries | Exact loopback Host/Origin, strict JSON, body limit | `pnpm smoke` |
| Dev lifecycle | Engine-only env loading, signal/startup cleanup | `scripts/lifecycle.test.mjs` |
| CI | Configured; hosted result requires PR inspection | `.github/workflows/ci.yml` |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Transcript persistence is not memory CRUD |
| Native GPUI window / editing | Technical PoC on macOS ARM64 only | [Desktop build and limitations](../apps/desktop/README.md) |
| Private desktop IPC | Strict versioned stdio; host supervises Node child | Desktop contracts, adapter and child-process tests |
| Desktop measurements | Reproducible baseline and explicitly labelled proxies | [Issue #9 evidence](evidence/issue-9/README.md) |
| Desktop distribution / accessibility | Not validated for product adoption | Packaging, native accessibility and broader IME gates remain open |

## Verification and limitations

The offline suite uses a real local HTTP provider, actual Harness generation, and SQLite rather than a persistence simulation. It checks durable answer settlement, request conflicts and retries, restart identity/history, interrupted calls, keyless pending recovery, sanitized provider failure, schema rejection, API boundaries, and dev process cleanup. The bundle check scans generated web assets for injected fake keys and Pi Durable references. See [reproduction commands](../README.md).

The configured local gateway passed the [real-provider restart diagnostic](evidence/issue-3/README.md) on 2026-10-14 using `antigravity/gemini-3.8-flash`: a synthetic answer committed, survived a process restart unchanged, and remained a single record after an identical retry. This proves the exercised gateway path, not model quality. No latency or quality improvement is claimed. Pending provider calls may be repeated after interruption. Committed answers are recovered without replay. SQLite WAL synchronous NORMAL has no asserted power-loss guarantee. SIGKILL leaves an ownership lock requiring manual recovery, and no automated crash-lock reclamation is attempted.

Windows cleanup, hosted CI, screen-reader behavior, encrypted storage, retention/export/delete UX, authenticated remote access, multiple conversations, pagination, and streaming remain unverified or deferred. Raw private runtime failure records may exist in SQLite; only fixed safe errors cross the public API. Exact executed commands and live provider evidence belong in the PR.

## Issue #9 native validation

Rust never imports Pi Durable or accesses SQLite. The native host launches a trusted explicit Node executable, validates bounded private JSON-lines IPC, and displays Engine readiness and persisted snapshots. Submit uses the existing durable admission ledger. A deterministic localhost provider exercises actual Pi Durable and restart idempotency without live credentials. The separate synthetic 1k/10k list contains no private transcripts.

The [evidence report](evidence/issue-9/README.md) records performed checks, raw measurements, unmeasured gates and the GPUI Go / No-Go recommendation. Custom input and action controls currently expose no usable accessibility nodes; candidate-popup placement, true cold-start-to-input and distribution remain unverified. No Windows/Linux support or performance improvement over another framework is claimed.
