# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: Pi Durable / SQLite Engine merged into `main` in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4), with successful CI. The React/Vite GUI is a development-only connection diagnostic. GPUI exists only as a **measured technical PoC in unmerged Draft [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10)**; its product-adoption recommendation is **No-Go** pending [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11).** No tools, native chat GUI, streaming, or preference memory are claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented | Node 22.22.3, pnpm 10.6.0, frozen lockfile |
| Shared transport contract | Strict v1 app schemas | `packages/contracts/src/index.ts`, contract tests |
| React diagnostic GUI | Health polling, retry, agent readiness | Existing development scaffold; **not** the selected Desktop UI |
| GPUI desktop | PoC in Draft PR #10, NOT merged/shipped; adoption No-Go | [Evidence and review](https://github.com/Yeman-sker/Wivyn/pull/10); [next technical validation](https://github.com/Yeman-sker/Wivyn/issues/11) |
| Pi Durable runtime | Actual Harness and Node SQLite adapter | Pi Durable/Pi AI/Chord 1.2.0, `apps/engine/src/agent.ts` |
| Model access | Opt-in OpenAI-compatible chat-completions provider | Explicit engine-only URL/model/key; offline HTTP transport tests |
| Durable input and answer | Persisted stable app UUID, ordered input, committed assistant text | Real Harness settlement and reopen tests |
| Request idempotency | Same normalized payload converges across restart; conflict returns 409 | Concurrent duplicate, reopen, HTTP tests |
| Interrupted generation | Pending input resumes when configured; keyless history remains readable | Deterministic held-provider shutdown/reopen test |
| SQLite ownership | Exclusive lock and graceful close | Second-owner rejection, lifecycle tests; crash leaves manual stale-lock recovery |
| HTTP boundaries | Exact loopback Host/Origin, strict JSON, body limit | `pnpm smoke` |
| Dev lifecycle | Engine-only env loading, signal/startup cleanup | `scripts/lifecycle.test.mjs` |
| CI | Passed on P0-002 merge commit `3ae2720` | [Engine CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38537663232) and [docs CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38537662899) |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Transcript persistence is not memory CRUD |
| Evaluation runner / performance baseline | Not implemented | `docs/EVALS.md` |
| Tauri desktop build | Deferred | Roadmap only |

## Verification and limitations

The offline suite uses a real local HTTP provider, actual Harness generation, and SQLite rather than a persistence simulation. It checks durable answer settlement, request conflicts and retries, restart identity/history, interrupted calls, keyless pending recovery, sanitized provider failure, schema rejection, API boundaries, and dev process cleanup. The bundle check scans generated web assets for injected fake keys and Pi Durable references. See [reproduction commands](../README.md).

The configured local gateway passed the [real-provider restart diagnostic](evidence/issue-3/README.md) on 2026-10-14 using `antigravity/gemini-3.8-flash`: a synthetic answer committed, survived a process restart unchanged, and remained a single record after an identical retry. This proves the exercised gateway path, not model quality. No latency or quality improvement is claimed. Pending provider calls may be repeated after interruption. Committed answers are recovered without replay. SQLite WAL synchronous NORMAL has no asserted power-loss guarantee. SIGKILL leaves an ownership lock requiring manual recovery, and no automated crash-lock reclamation is attempted.

Windows cleanup, screen-reader behavior, encrypted storage, retention/export/delete UX, authenticated remote access, multiple conversations, pagination, and streaming remain unverified or deferred. Raw private runtime failure records may exist in SQLite; only fixed safe errors cross the public API. Exact executed commands and live provider evidence belong in the PR.
