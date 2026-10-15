# P1-003D — connected autonomous memory

Issue [#36](https://github.com/Yeman-sker/Wivyn/issues/36), frozen parent [#32](https://github.com/Yeman-sker/Wivyn/issues/32). Integration branch starts at verified remote main `4b0a3cab3d2054d8e74c018f559ee710aa2927ad`, after reviewed/merged [#38](https://github.com/Yeman-sker/Wivyn/pull/38), [#39](https://github.com/Yeman-sker/Wivyn/pull/39), [#37](https://github.com/Yeman-sker/Wivyn/pull/37). Baseline main CI was green: [CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38743953060), [docs](https://github.com/Yeman-sker/Wivyn/actions/runs/38743952978).

This change connects the reviewed modules to the actual private Electron product. Mode B: automatic extraction, consolidation and persistence, no per-record approval. One Engine / Harness / existing SQLite, no model-writable memory tools or new provider configuration. Owner review/merge is required; no release or merge is performed.

## Concrete code paths

| Path | Responsibility |
| --- | --- |
| `apps/engine/src/agent.ts` | Private-only pre-open task registration, all handle configuration, origin admission, coalesced reconciliation, A/C application, shared HTTP coordinator, completion boundaries and shutdown |
| `memory/automatic.ts` | Existing native Task, persistent cursor/receipt/capacity, durable attempts, validated candidate checkpoint and runtime.commit completion |
| `memory/automatic-validation.ts` | Existing configured Models inference and strict evidence validation, plus positive grammar prefilter before a provider call |
| `memory/consolidator.ts` | Existing pure planner; temporary mirrored types replaced with A/canonical types, reviewed suppression digests retained |
| `memory/store.ts`, `policy.ts` | Unmodified A v2 migration, original provenance, atomic live permission checks, authority and suppression |
| `memory/extension.ts` | Canonical v2 source/authority/identity/latest evidence projection; read-only tools and updated prompt |
| Contracts / Engine desktop / main / preload | Strict private v4 status and enablement; existing v1/v2/v3 unchanged |
| Existing MemoryManager / renderer shell | Compact ON/OFF, provider disclosure, provenance and authority, explicit grid rows preserve full-height memory pane |
| `automatic-integration.test.ts`, `automatic-memory.spec.ts` | Connected native Engine/security/recovery and actual Electron acceptance |

The installed pinned package manifests and shipped declarations/JavaScript were inspected: Durable/AI/Chord are 1.2.0. Durable `Harness.open` reconciles running tasks without dispatch; native scheduling is enabled by resume/submit. Native Registry installation precedes open. `Tx.submissionByRequest`, `tx.entry`, `scanEntries`, `defineDocFamily`, `subscribeCommits`, and Task `runtime.commit` are used directly. Pi AI `Models.completeSimple` calls the configured streaming provider and returns its final result; existing model/auth/timeouts remain. Chord native document drafts and cancellation remain unchanged. No upstream schema edits or private Pi API patch.

## Admission and completion evidence

New `wivyn.request-origin` family members are Engine-owned, keyed by request UUID in conversation scope. Private/http origin is written in the **same admission transaction** as the unchanged v1 reservation. Existing requests never upgrade their origin on retry. Missing legacy provenance is unknown. Registration requires public/native mapping and ledger membership; B additionally verifies ownerless/non-fork native state, terminal input/answer identity, pi.user input, pi.assistant successful stop and bounded text.

Only commit signals are observed; there is no publication queue or inference inside the callback. One deferred drain coalesces signals, including signals arriving during drain completion. Persisted cursors initialize before recovery can complete new turns; first activation baselines newest entry, ordinary restart reconciles newer committed answers. Match offsets count actual native requests answered by an entry, not arbitrary entries or tool outputs. The connected 37-input fixture creates real native grouped answers, crosses the 32-match page, pauses at 32 active reservations/one extraction call, then releases all 37 with unique request tasks and one active memory. Existing full-ledger lookup remains linear; output pages and native entry scans are bounded, not a new indexed history store.

B's resolve/extract/apply phases and checkpoints are reused. Extraction uses only current user input. Candidates are validated and checkpointed before C planning. The final `runtime.commit` validates against live A state and atomically commits memory, policy, receipt/capacity and native terminal task. A user edit, revision change, disabled policy, suppression, original-identity protection or capacity refusal cannot be overridden by C's proposal. No unrelated second Harness write follows task completion.

## Security/race and policy evidence

Both connected HTTP race tests start a private empty-memory Agent and supply it to the real diagnostic adapter. A private turn completes and the actual extraction provider is held. HTTP processing pauses at snapshot or immediately before Agent submission. Releasing extraction commits the first automatic memory through the actual Task under the original admission queue; released HTTP gets 403 and leaves no app/native admission. Deletion and reopen keep sticky privacy; HTTP startup and later direct HTTP admission remain rejected. Separate origin tests preserve HTTP classification across private retries/restart and leave legacy data unverified. HTTP-mode Agents never run extraction or mutate automatic policy.

OFF is persisted and checked before scheduling, dispatch and final application. ON atomically records per-conversation latest-entry cutoffs before enabling. A rapid OFF/ON regression holds an earlier provider response, completes a turn while off, re-enables, then releases: neither old result writes; a later completed request learns normally. Already-dispatched calls cannot be unsent. Keyless management/toggling works without dispatching pending model work.

## Real Electron acceptance

Three new cases use real Electron 44.7.2, Engine utilityProcess, Pi Durable 1.2.0, native background/ToolTasks, node:sqlite and an offline OpenAI-compatible gateway. Tests inspect visible UI, strict private committed records and read-only native task records. The existing 27 cases remain; retries remain zero.

1. Frozen Wivyn project input in A; committed visible answer while extraction is deliberately pending; release creates automatic memory without Save. Verify actual public IDs, Engine SHA-256 evidence and authority. Independent B invokes real memory_search and memory_read; initial provider context has no copied A statement, then actual tool results supply the record. Full Electron restart, duplicate fact, UI edit changing category/scope, original-identity protection, UI delete, empty recall, restart and equivalent evidence suppression.
2. Disable while extraction is held; release cannot write. Finish a turn while OFF, restart keyless, verify persisted OFF; enable, restart configured, verify no historical processing; a future turn learns.
3. Global decision corrected by English `We have now switched to Tauri` and Chinese `我们正式决定改为 Electron`; same UUID/revision/latest evidence. Hypothetical skipped; UI user edit protects authority; later correction cannot overwrite; UI deletion and explicit manual re-add work.

![Independent native memory recall in B](cross-conversation.png)

![Memory Manager policy/provider disclosure](user-authority.png)

![Explicit manual re-add after automatic deletion](manual-readd.png)

All screenshots contain public synthetic test inputs only. Playwright traces, native runtime version/whole-process metrics and machine-readable results are generated in ignored `test-results/desktop/` and `playwright-report/desktop/`; hosted CI uploads them as `electron-desktop-e2e` with seven-day retention. No SQLite, secrets or real user memories are committed.

## Verification

Environment: local macOS ARM64, Node 22.22.3, pnpm 10.6.0; Electron embeds Node 24.21.0. Synthetic loopback provider, no external credentials. No performance/quality improvement is claimed.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed; no dependency/lockfile changes |
| `pnpm typecheck` | Passed, including nested Engine and Electron tests |
| `pnpm test` | 163 TypeScript tests + 3 lifecycle tests passed, zero failures |
| `pnpm smoke` | Passed API/security/keyless diagnostics |
| `pnpm build` | Passed all workspaces |
| `pnpm bundle-check` | Passed renderer secret/runtime boundary checks |
| `node scripts/check-docs.mjs` | Passed: 51 Markdown files / 185 local links |
| `pnpm e2e:desktop` | 30 actual Electron tests passed, including all 27 existing cases; zero retries |
| Hosted Linux CI | Exact commit/run links recorded in Draft PR after push; `xvfb-run -a pnpm e2e:desktop` required |

Coverage from unchanged module suites remains: first cursor/receipts; task-owned/fork/cancelled exclusion; multiple inputs/answer pages; provider errors/deadline/two-attempt recovery; candidate-checkpoint recovery; atomic final commit rollback/publication; global/project/exact-case digests; invalid/hallucinated/sensitive/negative evidence; migration/manual idempotency; user edit original identity; suppression/manual re-add; 256 capacity; corrupt policy/store; sticky everWritten. Connected tests add actual Engine wiring/origin, answer-before-scheduling and dispatch interruption. Phase-by-phase recovery tests at every checkpoint use B's injected transactional port; full Electron crash injection at every machine instruction is not claimed.

## Limitations and owner checks

- Conservative verbatim positive grammar can miss useful facts; C's supported correction grammar is deliberately narrow. This change proves wiring and deterministic behavior, not model intelligence or perfect semantic identity/paraphrase recognition.
- Lexical safeguards do not guarantee complete prompt-injection resistance. Tools stay read-only and policy/authority remain enforced by Engine/native transactions.
- Provider calls may repeat after crash; two persisted attempts cap dispatch, and native receipts/identity checks prevent duplicate logical writes. One pending signal is coalesced; individual receipts/history accumulate. No retention/compaction feature or large-history benchmark.
- Deletion removes active recall and preserves suppression; **not secure erasure** of SQLite/WAL/backups, historical transcripts/tool results or provider data.
- Stale ownership locks still fail closed. No automatic SIGKILL lock reclamation, power-loss durability, Windows, installer, native OS IME or OS screen-reader certification.
- Owner should inspect default-on/provider disclosure, canonical source/authority, HTTP coordinator, first-activation/future-only cursor behavior, hosted Linux artifacts and these limitations before merge. Umbrella #32 remains open.


## PR #40 P2 review — truthful durable write accounting

The initial integration discarded A's outcomes and returned a boolean, so B reported every candidate as applied. Two new connected regressions failed before the fix: a three-candidate ADD/NOOP batch reported three writes instead of one; subsequent duplicate, user-maintained conflict and suppressed replay all reported applied/one instead of skipped/zero. A real update followed by identical evidence also reproduced the incorrect zero-effect outcome.

The Engine now counts only `added` and `updated` from `applyAutoDecisionInTx`. B's internal port returns a number and validates an integer in `0..batch.length` before finalization. Zero completes with `skipped/count=0`; positive counts complete with applied and the actual count. The existing native Task version, checkpoint/result shapes, receipt document schema, HTTP coordinator and single `runtime.commit` are preserved. Already-terminal historical task outcomes/receipts are not migrated or rewritten.

Native SQLite/Engine regressions assert actual task result counts, unchanged store snapshots, native receipt status after reopen, and no duplicate tasks/provider re-dispatch after terminal skips. Native B port tests cover counts 0, 1 and 3 for a three-candidate batch, plus an invalid count that rolls back the application document and receipt completion together and faults safely. Validation results and hosted Linux Electron links are recorded in the PR follow-up. No native macOS GUI is launched for this backend review fix.

Local review-fix verification: frozen install, typecheck, **169 TypeScript + 3 lifecycle tests**, smoke, build, bundle-check and docs validation all passed (48 Markdown files / 185 links). Both new connected regressions failed before the fix and pass afterward. Hosted Linux CI runs the unchanged 30-test actual Electron suite; no native macOS GUI fallback is used.
