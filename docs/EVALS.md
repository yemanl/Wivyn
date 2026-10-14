# Evaluations and performance hill-climbing

Status: **evaluation policy accepted**; baseline and runner **not implemented**.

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
