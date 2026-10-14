# Actual implementation status

Last reviewed: **2026-10-14**.

**Status:** Pi Durable/SQLite Engine is merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4); Electron foundation in [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14); the temporary MonoCode-inspired shell in [PR #16](https://github.com/Yeman-sker/Wivyn/pull/16), squash commit `2ab9de3`. Issue #18 is complete and UI/UX redesign remains deferred. This Issue #19 branch ([Draft PR #20](https://github.com/Yeman-sker/Wivyn/pull/20)) adds actual Pi Durable read-only workspace tools with explicit Engine-only grant, bounded filesystem policy and deterministic Agent/SQLite recovery tests. It is a review candidate, not yet merged. No write tools, shell, approval UI, streaming, memory UI or installer are claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented | Node 22.22.3, pnpm 10.6.0, frozen lockfile |
| Shared transport contract | Strict v1 app schemas | `packages/contracts/src/index.ts`, contract tests |
| Browser-only development diagnostic | React/Vite health polling and readiness | `apps/web`; **not an installable desktop app** |
| Electron Desktop + Playwright E2E | Merged in PR #14; local macOS and hosted Linux six-test runs passed | [Desktop](DESKTOP.md), [E2E](E2E.md), [Issue #13 evidence](evidence/issue-13/README.md) |
| Temporary desktop shell | Issue #18 merged in PR #16; ten real Electron scenarios retained | [Current scope](DESIGN-PREVIEW.md), [six actual Electron captures](evidence/issue-18/README.md); Issues #15/#17 evidence is historical |
| GPUI experimental PoC | No-Go; unmerged | [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) research only |
| Pi Durable runtime | Actual Harness and Node SQLite adapter | Pi Durable/Pi AI/Chord 1.2.0, `apps/engine/src/agent.ts` |
| Model access | Opt-in OpenAI-compatible chat-completions provider | Explicit engine-only URL/model/key; offline HTTP transport tests |
| Durable input and answer | Persisted stable app UUID, ordered input, committed assistant text | Real Harness settlement and reopen tests |
| Request idempotency | Same normalized payload converges across restart; conflict returns 409 | Concurrent duplicate, reopen, HTTP tests |
| Interrupted generation | Pending input resumes when configured; keyless history remains readable | Deterministic held-provider shutdown/reopen test |
| SQLite ownership | Exclusive lock and graceful close | Second-owner rejection, lifecycle tests; crash leaves manual stale-lock recovery |
| HTTP boundaries | Unauthenticated diagnostic only; current or prior Workspace grants reject startup before listener/recovery; exact Host/Origin and strict bounded JSON retained for never-granted data | Real Harness/provider refusal, process cleanup regressions; `pnpm smoke` |
| Dev lifecycle | Engine-only env loading, signal/startup cleanup | `scripts/lifecycle.test.mjs` |
| Current Node/React CI | Merged main `2ab9de3` verified green before branching | [CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38596806959), [docs-check](https://github.com/Yeman-sker/Wivyn/actions/runs/38596807053); Issue #19 candidate evidence below |
| Read-only workspace tools | Issue #19 review candidate: actual Pi Durable registration/execution, explicit local grant | [API, offline Agent and SQLite evidence](evidence/issue-19/README.md) |
| Write/shell tools and approvals | Not implemented | No such tools installed; [security gates](SECURITY.md) |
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

## Issue #19 candidate verification

Nine new deterministic tool tests pass locally on macOS arm64 / Node 22.22.3: real model-issued list/read/search; adversarial path/secret/link/binary/size and unavailable-tool rejection; absent grant; committed result reuse; root replacement; native safe replay and revoked-grant interruption; resource limits/cancellation; actual Engine subprocess restart with unchanged requestId. SQLite queries after closing the owner verify terminal tool receipts, committed result text, one native submission, and the pre-result `execute` / `safe` checkpoint. The test-only afterTool gate does not mock tool execution. Original ten real Electron + Playwright scenarios pass locally and in [hosted Linux CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38602461946); hosted contract/Engine 18/18 and lifecycle 3/3 also pass. See [full evidence and hosted links](evidence/issue-19/README.md).

Blocking limits for broader use: portable checks do not defeat hostile concurrent parent-directory swaps; authorize only stable user-controlled local trees. Windows workspace grants fail closed. Deadlines are cooperative; ordinary filenames do not guarantee absence of secrets. No production sandbox, prompt-injection-free reasoning or model-quality improvement is claimed. Removing a grant disables new reads but does not erase SQLite context already sent to providers. See [Security](SECURITY.md).

## PR #20 blocking-review fix candidate

The security review correctly identified that no-Origin native HTTP clients could reach a granted Agent. HTTP startup now fails closed for both a current Workspace setting and a database retaining a prior Workspace binding, including grant revocation. The storage-marker check runs before task recovery; rejection closes Harness/SQLite and releases the lock. A supplied private Agent is also rejected before listener creation. Host/Origin are explicitly documented as filters, not authentication. Electron utilityProcess/private IPC remains the supported Workspace mode; never-granted HTTP diagnostics remain available.

Two additional real Harness/SQLite/local-provider scenarios check no-Origin history/submission attempts, supplied-Agent refusal, retained-history protection after revocation, no pending provider resumption, actual HTTP/dev-supervisor failure exit, absent listeners/locks, and successful private reopening. All prior tool/restart scenarios remain. A new actual Electron scenario verifies granted file reads through private IPC, absent native HTTP access, and keyless private-history recovery, in addition to the original ten desktop scenarios. Current validation and hosted links are recorded in [Issue #19 evidence](evidence/issue-19/README.md).
