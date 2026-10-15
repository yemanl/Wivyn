# P1-003B: native automatic extraction module

Draft module for [Issue #34](https://github.com/Yeman-sker/Wivyn/issues/34), following the frozen [Issue #32](https://github.com/Yeman-sker/Wivyn/issues/32) contract. Base: merged PR #31, `0972e33026ce78f3c1243665bc50856f40d89204`.

**native extraction module is not wired to all actual Wivyn Conversations/Store/desktop**. The factory does not install itself, subscribe, resume a Harness, create a Conversation, or write the Memory Store. Sequential [Issue #36](https://github.com/Yeman-sker/Wivyn/issues/36) supplies the real A/C application ports and private-mode wiring after #33/#34/#35 merge. Automatic saving without an approval queue remains the frozen product decision; this module adds no approval mechanism.

## Delivered files and boundaries

- `apps/engine/src/memory/automatic.ts`: inert factory, named task-only extension, native durable Task, public-request receipts, bounded completion cursor/reconciliation and synchronous observer adapter.
- `apps/engine/src/memory/automatic-validation.ts`: local structural mirrors, strict candidate/evidence validation, conservative filtering, configured Pi AI Models adapter.
- `apps/engine/src/memory/automatic.test.ts`: real Pi Durable Harness/Session/SQLite tests with deterministic offline provider and injected transactional ports.
- This evidence page only. No existing Engine entry point, Store/domain/policy/extension, shared contract/export, Desktop/UI, root script or central documentation changed. The frozen exclusive-file assignment intentionally leaves `docs/STATUS.md` to #36.

No new dependency, framework, database, provider configuration, writable model tool, visible assistant Conversation or raw SQL mutation.

## Verified pinned APIs

Validated against installed Pi Durable / Pi AI / Chord **1.2.0** declarations and implementation, including `dist/types.d.ts`, `documents.d.ts`, `tasks.d.ts`, `harness/types.d.ts`, `harness/generation.js`, `harness/inbox.js`, `harness/scheduler.js`, and Pi AI `models.d.ts` / `types.d.ts`.

- `defineTask({name:'wivyn.memory.extract', version:1, initial, phases, abort})`, installed by `defineExtension({name:'wivyn.memory.auto', tasks:[task]})` before opening/resuming work.
- `tx.createTask(task, job, {ownership:{kind:'conversation'}, conversationId:nativeId, background:true})`. `abandonOnRestart` is omitted: reservations survive restart.
- `defineDocFamily` supplies one native receipt per public `(conversationId,requestId)` and one cursor per registered conversation; `defineDoc` supplies a scalar Session capacity counter.
- `subscribeCommits` listeners execute synchronously after adoption. This adapter only invokes a synchronous signal; it does not resolve requests, await, schedule work or call the provider there.
- `runtime.commit` accepts document writes plus the returned task outcome in the same native commit. Tests inspect actual commit publications to prove application document, receipt and terminal task share that commit, after an earlier validated-batch checkpoint.
- Pi Durable rejects table reads after the first table write. Reconciliation therefore verifies the entire bounded page before any task creation.
- `Models.completeSimple` uses the already configured Wivyn provider/model, with no tools, no assistant context, no provider discovery, no ambient credentials, no new Agent Runtime, 2,048 output tokens, provider retries disabled and a 15-second deadline.

## Discovery and bounded recovery

The integrator explicitly calls `bind(harness)` once and reconciles registered public conversations **before any resume/submission**, establishing a first-enablement baseline. An absent cursor snapshots only the newest entry (including an initialized-empty sentinel); it never scans historical transcripts. Existing cursors are retained across reopen.

Each reconciliation reads at most 32 new native entries and at most 32 public requests for an individual answer page. A persisted `answerOffset` continues a shared answer with more requests; restart in the middle of that page is tested with 36 genuine queued native inputs and `followUpMode:'all'`. The native cursor, request receipt and task reservation commit atomically. Already committed receipts deduplicate concurrent/repeated reconciliation.

Only registered ownerless, non-fork user conversations qualify. The module rereads the native input Submission by public request ID: it must be `type:'input', status:'done'`, with exactly the discovered answer ID, a prior `pi.user` entry containing one text user message and a committed `pi.assistant` normal answer. Pending, failed, cancelled, passive writes, tool results, task-owned conversations, anonymous forks, fabricated IDs and HTTP-tagged admissions fail eligibility. The Engine supplies a separate per-request private-admission verification port, so a private conversation cannot accidentally legitimize an older HTTP request.

At most 32 logical jobs are active. Capacity exhaustion leaves the current answer unconsumed and returns `more:false`; the caller waits for a later terminal-task signal instead of spinning. Successful, skipped and explicitly aborted jobs release capacity in their terminal commit. There is no ever-growing Session JSON request array. Individual bounded native receipts and native task history accumulate per request, as allowed by #32; this is not a retention/compaction feature.

A crash after a reply commits but before scheduling leaves the prior cursor in place; explicit startup reconciliation finds that reply. First enablement deliberately skips already answered history. While disabled/keyless, normal reconciliation still advances discovery without creating jobs; #36 must continue draining signals while disabled and drain startup gaps before switching back on if historical disabled-period ingestion is to be excluded.

## Task phases and model bounds

1. `resolve`: verify the exact committed request and checkpoint its bounded normalized user input. No transcript, assistant answer, tool result or chain-of-thought is copied into the extraction prompt.
2. `extract`: acquire the single provider slot, recheck live permission, then durably consume an attempt **before** provider dispatch. Checkpointed backoff is 1s/2s. No more than two provider attempts are available across reopen, including interrupted dispatches.
3. Parse/validate and commit `phase:'apply'` with the validated batch **before** invoking the application port. Invalid output is skipped without a retry; provider errors/deadlines consume the finite attempt budget. Raw provider output/errors are not written to the checkpoint/result.
4. Enter the injected existing HTTP first-memory coordination queue, then invoke `apply(tx,batch,source)` inside `runtime.commit`. It rechecks exact native evidence and live permission. Application writes, receipt terminal state, capacity release and native task completion commit together. `false` from the application port means skipped. An already committed terminal task never invokes apply again.

A provider response lost before its checkpoint may cause a second model call. Exactly-once provider invocation is **not** claimed. Cancellation-aware waits release native invocations during shutdown, including a held coordination queue. If an injected provider ignores abort, its slot stays occupied until that actual promise settles; another extraction call cannot overlap it. Normal conversation execution remains independent.

## Validation policy

- Strict envelope and objects; 0..3 candidates, four existing categories, exact global/project scope, text 1..1200 Unicode code points, quote 1..4000, identity keys normalized by NFKC/lowercase/trim and bounded to 1..80 code points.
- User input normalization is NFKC plus CRLF/CR to LF. Evidence must be an exact substring after that normalization; project labels remain case-sensitive and must occur in the quote. Only identity keys are lowercased. Evidence hashes are SHA-256 over the Engine-bound public conversation/request IDs, full normalized current user input and validated quote. Model-supplied provenance or hashes reject the batch.
- This first module conservatively accepts **verbatim explicitly stated facts**, rather than paraphrased memory text. Text must occur inside the quote. This deliberately reduces recall, including some useful indirect statements.
- Conservative rejection covers speculative/temporary statements, copied/quoted documents, injection directives, common credential/token patterns, identifiers and common personal sensitive topics. Input over 8,000 code points, forbidden controls, output over 16,000 UTF-8 bytes, malformed JSON, missing evidence and any invalid candidate reject extraction. One bad candidate rejects the whole batch.
- These lexical filters and model instructions are **not a complete semantic sensitive-information or prompt-injection classifier**. Passing tests prove the named synthetic cases, not arbitrary-language safety or extraction quality. No recall/quality/performance improvement is claimed.

## PR #39 review correction

The [blocking P1 review](https://github.com/Yeman-sker/Wivyn/pull/39#discussion_r4282144980) identified a positive-grammar mismatch: the original eligibility regex rejected the exact #36 project fact and C-supported explicit corrections. Two added regression tests first failed against `f938e9d` (validator rejected the project fact; native task returned `skipped`), then passed with the correction.

Positive recognition now anchors at the start of the evidence quote and admits these bounded forms:

- A named project (1..80 letters/digits/underscore/hyphen characters) followed by `uses`, `runs on` or `is built with`. This path requires category `project_fact` and an exact, case-sensitive matching project scope.
- Explicit completed English switches/decisions, including `We have now switched to Tauri` and `We have officially decided to switch to Tauri`.
- Explicit Chinese corrections `我们正式决定改为 Tauri` and `我们已经改为 Tauri`, alongside the existing direct user statements.

The native fixture uses **all five exact review statements**, the configured Pi AI Models API, actual committed user submissions and background Tasks, the existing checkpoint/apply path, and SQLite reopen. It asserts canonical category/scope/normalized identity/text/quote, Engine-bound public IDs and absence of assistant/tool context. No unmerged sibling code is imported. Shapes were checked against A's reviewed canonical schemas and C's actual global `decision` / `wivyn` + `desktop` correction fixtures; real combined A/C persistence/planning remains #36's responsibility.

The same tests reject hypothetical, uncertain, negated, reported, quoted/inline-code, interrogative, conditional and sensitive variants. Checks run against the **whole NFKC-normalized current input**, so selecting an otherwise positive substring cannot hide surrounding negation or quoted context. Exact substring evidence, project case separation, Unicode bounds, model-provenance rejection and safe empty batches remain enforced. These conservative lexical rules still do not constitute a semantic classifier.

The review fix changes only the B-owned validator/tests and this evidence page. The native scheduler, shared contracts, actual Store, planner and Desktop wiring are unchanged. Local verification after the fix: 110 default tests plus 3 lifecycle tests, typecheck, smoke, build, bundle/docs checks and the existing actual Electron baseline. No new automatic-memory UI acceptance is claimed.

## Required integration port obligations (#36)

`createAutomaticMemory(ports)` compiles without importing unmerged A/C work. The local mirrors follow #32. The canonical implementations remain A/C-owned.

| Port / operation | Integrator responsibility |
| --- | --- |
| `registered(tx,conversation)` | Verify real public UUID/native mapping, current private session, no fabricated fallback. |
| `privateRequest(tx,conversation,requestId)` | Verify this individual real Engine admission is private user chat; reject HTTP/tool/internal input. |
| `requestsForAnswer(tx,conversation,entry,offset)` | Return stable `{requests,more}` pages, max 32 IDs, from a bounded admission/completion index. Never scan all transcripts. The test fixture uses its small synthetic native admission index; it is not the shipped Engine adapter. |
| `enabled(tx)` | Read current A policy and readiness/capacity fail closed; false while off, unavailable/full or corrupt. No nested Session reads inside a transaction. |
| `infer` | `createAutomaticInference(existingProvider)` or an equivalent configured Models adapter. Undefined when unavailable. Honor AbortSignal. |
| `coordinate(operation)` | Use the **same #31 Engine queue** as manual first-memory creation and HTTP admission. Wrap only the final short commit, never inference. |
| `apply(tx,batch,source)` | Pure C planning plus canonical A policy/store mutations **using this supplied transaction only**. Recheck current toggle, revision, authority, suppression, capacity, provenance and sticky `everWritten`; return false without mutations when denied. No nested commit, HTTP-lock bypass, provider call or external side effect. |
| Installation / startup | Never install/start extractor in HTTP mode. Register extension before native tasks can resume; bind one factory per Harness; establish cursors before first submits; coalesce observer signals into a deferred reconciler; drain pages and restart gaps. |

Unexpected trusted-port exceptions/native corruption fail closed and may fault a native task or stop reconciliation; do not silently reset receipts/capacity or retry poison work forever. Such faults require Engine diagnostics/recovery handling in #36. Normal provider/validation/off/keyless/capacity cases are handled and tested here.

## Reproducible verification

Environment: macOS 27.0.1 ARM64, Node **22.22.3**, pnpm **10.6.0**, Electron **44.7.2**, Playwright **1.64.1**. Offline loopback provider only; no real provider credentials or user data. No performance measurement or production-security claim.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile` | Passed; no dependency/lockfile changes |
| Typecheck | `pnpm typecheck` | Passed across all packages and Desktop tests |
| Native extraction tests | `pnpm exec tsx --conditions=development --test apps/engine/src/memory/automatic.test.ts` | 17 tests, also discovered by default test glob |
| Default tests | `pnpm test` | 110 tests passed, plus 3 lifecycle tests; zero failures |
| Smoke | `pnpm smoke` | Passed native HTTP health/configuration/validation/Host/Origin/body boundaries |
| Build | `pnpm build` | Passed all packages |
| Bundle | `pnpm bundle-check` | Passed secrets/runtime/test-flag exclusions |
| Docs | `node scripts/check-docs.mjs` | Passed |
| Existing actual Desktop E2E | `pnpm e2e:desktop` | **27/27 passed**, zero retries, actual Electron/utilityProcess/Playwright |

The first Desktop invocation downloaded Electron and finished 26/27 with an initial launch timeout. A second complete invocation passed all 27 unchanged tests. No assertions/timeouts/retries were weakened. Local synthetic artifacts remain ignored under `test-results/` and `playwright-report/`; no SQLite, raw traces or private data are committed.

The 17 extraction tests cover multilingual exact evidence/Unicode bounds; configured Models integration and isolated prompt; background reply/idle independence and another conversation progressing; atomic checkpoint/application publication; completion-before-scheduling recovery; concurrent dedupe/no backfill/bounded entry pages; interrupted provider dispatch and checkpointed apply reopen; absent/off/HTTP/pending/failed input; finite retry and invalid output; inert factory/synchronous signals; 0/3 candidates and malicious/oversized input; cancelled/passive/task-owned/fork sources; two interrupted attempts with no third call; active capacity and wake-driven draining; the real 15-second deadline; corrupt cursor persistence; and request pagination across reopen.

## Limits and follow-up

Actual A/C Store application, #31 first-auto-save HTTP race acceptance, disclosure/default-on/switch/provenance UI and all mounted automatic-memory E2E belong to #36. Existing Desktop tests demonstrate baseline compatibility only. No end-to-end automatic-memory product claim. No semantic classifier completeness, exactly-once network call, SIGKILL stale-lock reclamation, power-loss durability, secure erasure, retention compaction, Windows or installer/signing claim. This PR must remain Draft for review and must not be automatically merged.
