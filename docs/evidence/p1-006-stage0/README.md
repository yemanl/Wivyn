# P1-006 Stage 0 evidence (#63)

Base: freshly fetched `origin/main` `c4bb67141a0fa63a432a8c65178af30c0027fc1e`,
merged PR #61 (mergedAt 2026-10-16T03:18:41Z, checked through GitHub).
Independent branch/worktree: `codex/p1-006-stage0`, `../Wivyn-p1-006-stage0`.
The original checkout and its untracked `docs/design/` were left untouched.
This page records synthetic preflight, not delivered Routines/Inbox behavior.

## Installed API evidence

All Pi packages are **1.2.0**, unchanged; Node **22.22.3**, pnpm **10.6.0**,
Electron **44.7.2**, embedded Node **24.21.0**, Playwright **1.64.1**.
Temporal **0.5.1** is the only new direct dependency (Engine); transitive JSBI
**4.3.2** is lockfile-pinned. No runtime upgrade, framework/database/daemon added.
[Installed source fingerprints](installed-api.json) record SHA-256 for the exact
local implementation/declarations used. Paths below are relative to
`apps/engine/node_modules/@earendil-works/` unless noted:

| Installed source | What it actually provides / limitation |
| --- | --- |
| `pi-durable/dist/documents.d.ts` | defineDoc/defineDocFamily for Session and Conversation, explicit history/fork semantics |
| `pi-durable/dist/types.d.ts` Tx / Session | Atomic commit, keyed tx.doc and snapshot, conversation creation, submissionByRequest, bounded scanTasks/scanEntries |
| `pi-durable/dist/types.d.ts` Storage | scanDocuments exists ONLY here, not on Tx/Harness; use explicit family catalog pages instead |
| `pi-durable/dist/harness/types.d.ts` | Harness opens paused; progress methods enable global scheduling; HookApi carries native task/conversation and Chord context |
| `pi-durable/dist/harness/harness.js` | configure/read/abortTask do not resume; submit/abort/waits do; no per-conversation recovery scheduler assumption |
| `pi-durable/dist/harness/generation.js` request/retry | beforeRequest on each native attempt/recovery, runtime.signal supplied to Models.streamSimple |
| `pi-durable/dist/harness/tool.js` call/execute | beforeTool precedes intent; safe execute recovery bypasses it and calls actual tool implementation |
| `pi-durable/dist/harness/compaction.js` | beforeCompact decline avoids an unmetered summary call; compaction does not run generation beforeRequest |
| `pi-ai/dist/api/openai-completions.js` | SDK maxRetries=0; Pi retryProviderRequest surrounds create; injected fetch forwarded into OpenAI client |
| `pi-ai/dist/api/simple-options.js`, `models.js` | fetch/signal survive simple-option/auth forwarding; stream API returns an event stream synchronously |
| `pi-ai/dist/utils/provider-retry.js` | Retry loop may perform multiple HTTP sends inside one logical provider call |
| `chord/dist/context/index.d.ts` | Context exports used by real hooks; request signal attribution is asserted at runtime |

No upstream-main API inference or external provider call is used. All HTTP is
synthetic loopback; MCP compatibility uses the existing synthetic stdio fixture.
Actual production installed API is exercised rather than mocked interfaces.

## Runnable proofs and acceptance mapping

| #63 acceptance | Executable evidence / result |
| --- | --- |
| Native storage and migration feasibility | `storage.test.ts` creates 60 genuinely completed legacy tasks via the existing service plus four legacy queued/cancel/attention rows; copies all 64 immutable public/native fields, permissions and answers in one transaction; injected throw rolls back all documents/indexes; repeated migration and SQLite reopen preserve data |
| Continued creation past lifetime cap | Same proof adds 42 genuine native completed submissions through the candidate storage seam: 106 stored tasks, **102 completed**, two active slots, permanent task/request/native mappings, pages of at most 16, same-request convergence and changed identity conflict |
| Session/Conversation family API | Actual keyed Session rows/indexes/catalog pages; same Conversation family key in two native owners remains isolated and survives reopen |
| Model real dispatch budget | `dispatch.test.ts`: first generation has one request hook and **two HTTP sends**, each durably charged before server sees it; native retry has separate hooks; held request recovers after reopen with another charge |
| Tool real dispatch budget | Same proof meters execute; a held safe tool restarts from execute WITHOUT a second beforeTool, and persisted cap refuses a second effect; no MCP unsafe replay claimed |
| Compaction/deadline | Same proof declines actual native compaction with zero extra sends; exhausted model/tool caps and deadline deny dispatch; persisted counters/deadline survive reopen |
| Date calculation | `calendar.test.ts` / `calendar-preflight.ts`: NY gap/fold, Lord Howe half-hour gap/fold, Shanghai, invalid zone; inclusive 60-minute boundary, latest-only, expired once and rollback watermark |
| Cursor semantics | `pagination.test.ts`: HMAC, filter/high-water/position/expiry validation, bounded empty pages, append exclusion, mutable archive values and no duplicates |
| Strict public DTOs / old compatibility | `packages/contracts/src/proactive.test.ts` covers v7 operation roundtrips, empty/error/unknown field/size/revision/weekday bounds, reply correlation example, null legacy metadata; existing v1-v6/Tasks suites retained |
| Frozen ports and ownership | [Contract](../../P1-006-CONTRACT.md), [ADR](../../DECISIONS/0007-proactive-task-delivery.md), typechecked Engine-only `ports.ts`; no native IDs in public schemas |
| No production activation | No production entrypoint imports proactive-contracts or v7 request/reply schemas; existing private dispatcher still v1-v6; no new timer, UI mount, resident or notification wiring |
| Current docs vs historical evidence | README/STATUS/ROADMAP and Tasks README follow merged #61; already closed #23/#32/#43/#52 corrected from live GitHub state; historical evidence pages untouched |

`storage.test.ts` deliberately injects one synthetic needs_attention row to prove
preservation, not an actual external MCP effect. The new catalog helper is a
**test-only candidate layout**, not B's production migrator. It uses native
submission wait for additional completions and does not claim production Task
admission above 64 already works. Stable binding validation, all permission
checks, legacy future-allowance execution.scope and production recovery belong
to B/D and remain explicit acceptance work.

## Verification

Command results and original logs are recorded in [commands](commands.md).
The full actual Electron baseline and Temporal utilityProcess check run with
`pnpm e2e:isolated` (OrbStack Docker/Linux arm64/Xvfb, network off, non-root,
sandbox enabled). No native GUI, Computer Use or bypass variable was used.
Run-specific screenshots/traces/HTML and JSON reports remain under ignored
`e2e-artifacts/`; committed summaries/logs identify the exact run and outcomes.

An intermediate root test run passed 356 core tests but failed two script tests:
one referenced the not-yet-written evidence README, the other required compiled
contracts absent in the fresh worktree before its first build. The missing doc
was completed and the normal project build generated the required package;
final results below are rerun after those prerequisites, not hidden failures.

## Limits and concrete handoff

No production migration/scheduler/lifecycle/Inbox module is implemented, no
network/provider billed traffic, no database outside temporary synthetic dirs,
no performance/latency claim. Real gates still must be wired by D before native
recovery. Fetch proof covers the pinned OpenAI-compatible HTTP adapter only;
redirects, deferred/polling, other transports and task compaction are rejected
or declined until metered equivalently. Deadline proof is predispatch denial;
live abort timer, clock rollback and full HTTP first-write races remain D tests.
Graceful Harness close/reopen is demonstrated, not SIGKILL/power-loss durability
or unknown stale-lock reclamation. History, identities, receipts and native
conversations accumulate; no infinite storage/secure erasure claim. Native document/history caches may grow
with accessed history; no hard RSS bound or scale benchmark is asserted.

A/B/C start only after owner reviews/merges this Stage 0. Use frozen ports and
synthetic siblings, own only assigned module paths, do not edit shared contracts,
root entries/config/lockfiles. Their PRs carry own evidence; D owns global docs.
D integrates B migration/dispatch budgets first, A wake/confirm second, C durable
delivery/resident third, then real v7 IPC/UI/references and all Electron/HTTP
privacy/crash/recovery tests. Native tray notifications, macOS sleep/platform
integration, IME and distribution remain uncertified. Parent #62 stays open;
no automatic merge, release or transition into the next stage.
