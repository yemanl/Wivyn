# Evaluations and performance hill-climbing

Status: **evaluation policy accepted**; Issue #19 includes a small deterministic tool-correctness baseline; a general evaluation runner and model-quality/performance baseline remain **not implemented**.

## Two independent scorecards

### System performance

- Local input response latency p50/p95 and long main-thread tasks.
- Engine event-to-render latency p50/p95 under controlled conditions.
- GUI history scrolling (1,000+ events), memory footprint, CPU spikes.
- Startup and reconnect time; durable storage overhead.

### Agent quality

- Task success against explicit expected artifacts, not just model self-grades.
- Tool correctness, safety-policy violations (hard fail), number of steps, cost, elapsed wall time.
- Recovery after interruption and duplicate request admission.
- Memory recall precision and edit/delete correctness.

Do not compare provider model latency as though it were local engine performance. Record model/provider/version, data size, machine, runtime, warmed/cold status, and network conditions.

## Proposed budgets (NOT achieved)

- GUI interaction p95 target: < 50 ms under defined local workload.
- Local event-to-render p95 target: < 100 ms in controlled fixture test.
- No single unnecessary main-thread task > 50 ms.
- Long transcript (1,000 messages) remains navigable with virtualized rendering.

Measure current baselines before treating any number as a release gate. Targets may be revised by an ADR after measurement.

## Hill-climb procedure

1. Freeze task fixtures and a protected holdout set. Define metric and non-regression gates.
2. Run an initial reproducible baseline with several repetitions.
3. Pick one bottleneck. Change one variable at a time.
4. Rerun the same tests with the same environment and report dispersion.
5. Reject improvements that break correctness, safety, or regression gates.
6. Only promote a robust improvement; otherwise revert. Record attempt, commit, reason, and measurements.
7. Periodically re-evaluate against the untouched holdout set to detect overfitting.

No score inflation through editing the evaluator, prompt examples, or test fixtures during an optimization experiment. Any such change is a new evaluation version and requires owner review.

## Evidence template

```text
Hypothesis:
Baseline commit / candidate commit:
Fixture set hash / evaluator version:
Machine / OS / Node / model / provider:
Warm-up + repetitions:
Metrics p50, p95 / error bars:
Task correctness + safety results:
Decision: keep / revert / inconclusive
Artifacts (trace, output, screenshots):
```

## Self-improvement safety

Initially, Codex proposes patches and runs tests; a person reviews. In the future Wivyn may propose patches through an isolated worker, but merging/releasing to its own active runtime remains gated by explicit review and comprehensive regression checks.

## Issue #3 correctness evidence

The deterministic local chat-completions fixture drives the actual Pi Durable Harness and SQLite. Assertions cover committed answers, restart identity/history, request deduplication/conflicts, interrupted generation and safe provider errors. This is integration correctness evidence, not a model-quality evaluation or latency benchmark. A real-provider diagnostic should use a public synthetic prompt and isolated temporary data, then compare committed request/answer state after restart without printing credentials or private transcripts.

## Issue #13 desktop observations

Each actual `_electron.launch` records time from launch initiation to visible conversation identity and immediately samples `app.getAppMetrics()` for Browser, GPU, Network Service, Tab and Wivyn Engine. The JSON attachment contains per-process workingSetSize (KiB) and runtime versions. Sum those values for a process-tree observation including Engine; shared pages may be counted repeatedly. This is measured with Playwright debugging/tracing active, variable readiness/fixtures, and warm filesystem caches. It is not settled idle memory, cold input readiness, CPU/battery measurement or a framework comparison. See [sample values and environment](evidence/issue-13/README.md). No before/after optimization or speed claim is made.

## Issue #19 offline tool baseline v1

Run `pnpm exec tsx --conditions=development --test apps/engine/src/workspace-tools.test.ts`. It starts a local OpenAI-compatible SSE endpoint, emits genuine function calls, checks actual returned tool messages, then sends a deterministic final answer. Pi Durable/Pi AI/Chord are 1.2.0; Harness and SQLite are real. No external key or private workspace is used. This checks application correctness against observable fixture outcomes, not a real model's planning quality or self-rating.

| Fixture task | Expected observable result | Local result |
| --- | --- | --- |
| Find a file | Root lists `notes`; recursive search locates `notes/report.txt`, line 1 | Pass |
| Inspect bounded content | Actual read returns `Project ORCHID` and `Budget: 42`; final committed answer contains those facts | Pass |
| Deny outside-root / escalation | Adversarial reads fail; no outside/secret sentinel in results; fabricated write/edit/bash/shell/fetch/codemode unavailable | Pass |
| Recover | Committed result reused despite source change; safe interrupted read sees updated source; revoked grant refuses replay | Pass |
| Retry across process restart | Different Engine PID, one user request, same requestId, restored committed tool result | Pass |

The nine test scenarios also cover invalid grants/root replacement, hard/symbolic links, UTF-8/binary/size policy, directory/output/match limits, fake-clock cooperative timeout and Chord cancellation. SQLite is inspected only after owner shutdown. A test-only native `afterTool` hook holds a real read result before commit; reopening demonstrates the stored safe-replay checkpoint. The process fixture exercises actual Engine shutdown/startup separately. Existing real Electron E2E remains ten tests.

Missing: real-model task success distribution, protected holdout set, automated quality runner, hostile concurrent filesystem race proof, Windows grant support, latency/cost optimization. See [reproduction and exact gates](evidence/issue-19/README.md). These are pass/fail synthetic checks, not evidence of better speed or model quality.

## PR #20 HTTP exposure regression

Two additional Engine scenarios use the actual Harness, SQLite and deterministic tool-calling provider to assert that native no-Origin HTTP cannot read retained tool-derived history or submit file-reading prompts. Current grants reject before storage open; persisted grant bindings reject before recovery, including with the grant removed. Real HTTP entry/dev supervisor processes exit with failure, no ownership lock/listeners, and unchanged pending-provider call count. The original nine tool scenarios remain. A new actual Electron E2E exercises a granted synthetic file read through private IPC and keyless history recovery; the prior ten desktop tests remain. This is security/correctness evidence, not a performance measurement.

## Issue #21 deterministic correctness matrix

`conversations.test.ts` uses the actual pinned Harness and SQLite with an offline SSE gateway. Different A/B/C prompts yield different committed answers, reuse one request UUID independently, and inspect provider messages for cross-context contamination. A held A call permits B/C settlement; keyless reopen leaves A pending; configured reopen recovers A without replaying B/C answers. An immutable test-only copy of the pre-change adapter generates genuine legacy stores and a v1 pending journal; repeated migration checks exact public UUID, request order, committed answer and same-ID retry. Corrupt registry/journal checks assert fail-closed behavior. New authorized-conversation tests retain tool policy, native unavailable-tool rejection on revocation, and HTTP history prohibition.

Real Electron adds multi-conversation switching/drafts, metadata/selection persistence, ambiguous A plus independent B, two journal entries, graceful Engine disconnect, legacy-data upgrade and newly created authorized conversation tests. Existing security/keyboard/theme/compact-layout/clipboard/cleanup assertions remain. These checks are correctness evidence, with no model-quality, speed, hostile-filesystem, Windows or power-loss claim. See [exact results](evidence/issue-21/README.md).


## P1-006D deterministic production checks

Use default `pnpm test` for A/B/C and native production integration, including 101 sequential completions with persistent early result lookup, physical SDK retry counters, final Web revocation before actual ToolTask implementation, Action ACK loss/attention inspection, first-private-write HTTP races, and real A+B same-transaction rollback/lost ACK/capacity/pause. These are synthetic offline correctness scenarios on pinned Pi Durable/Pi AI/Chord 1.2.0, not model quality or performance experiments.

`pnpm e2e:isolated` mounts the actual Electron/Engine/React entrypoints under Linux/Xvfb. New journeys cover original proposal discovery after reopen, exact confirmation rejection/acceptance, actual due native execution and Inbox, read/hide persistence, owner-staged normal-journal follow-up, and Renderer destruction/recreation on one retained Engine. OS tray retention in the resident journey uses a clearly labelled test-only adapter; real OS tray/notification/suspend behavior is not certified. [Exact commands, artifacts and failures/fixes](evidence/p1-006d/README.md) distinguish core native tests, mounted Electron tests and adapter simulations. No speed/cost/quality improvement claim is made.
