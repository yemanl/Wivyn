# Evaluations and performance hill-climbing

Status: **evaluation policy accepted**. The coding evaluation (WIVYN-57, below) is implemented; its first real-model baseline has **not been run yet**. Issue #19 includes a small deterministic tool-correctness baseline. A performance baseline is **not implemented**.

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

## Coding evaluation (WIVYN-57)

`pnpm eval` measures how well Wivyn codes, so memory (M5) and the coding loop (M6) can show that they help.

**Tasks.** Each folder in [evals/coding](../evals/coding) re-asks one finished issue:

- `task.json` has the issue, the pinned commit (`start`), the hidden tests and the message to Wivyn.
- `break.patch` removes that issue's implementation at the pinned commit and deletes its tests.

| Task | Issue | What Wivyn must write |
| --- | --- | --- |
| `group-by-project` | WIVYN-41 | Sidebar groups by project directory |
| `open-link` | WIVYN-27 | Opening links and file paths from an answer |
| `trace-describe` | WIVYN-38 | A Trace row's title, description and fact; parsing edit diffs |
| `project-directory` | WIVYN-26 | Canonical project directory and current Git branch |
| `tabs-store` | WIVYN-51 | Tab show, close, reconcile and the neighbour to land on |
| `mermaid-view` | WIVYN-55 | Streaming Mermaid view and plain-text diagnostics |
| `sse-probe` | WIVYN-45 | Bug fix: multi-line SSE events in the connection test |
| `clean-title` | WIVYN-51 | Turning a model reply into a safe conversation title |
| `vine-parts` | WIVYN-79 | What each Vine adds, for Settings → Vines |
| `fit-window-bounds` | WIVYN-47 | Fitting saved window bounds onto the current displays |

Every patch was checked: the original passes its tests, and the patched tree fails them.

**A run.** For each task, the runner:

1. exports the pinned tree with `git archive`, so there is no history to copy from;
2. applies the patch and commits the result as one `start` commit;
3. installs dependencies offline;
4. opens the real Runtime with the built-in modules in a temporary home (`openCore`, as the tests do), with the `--off` modules switched off;
5. binds the conversation to that project and sends the issue as one message;
6. waits for the turn to end, and cancels it after `--timeout` minutes (default 20);
7. puts the hidden tests back and runs them. The task passes when they pass.

Results go to the ignored `.evals/<time>/`: `results.jsonl`, `summary.json`, and each task's answer and test log.

**What it records.** Pass or fail, the turn's status, tool calls (root plus `task` subagent child conversations, along with `taskCalls` and `subagentToolCalls`), wall time, model requests and tokens. Requests and tokens are counted by a loopback proxy in front of the provider across all four protocols (`openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`), so nothing inside Wivyn is instrumented. Tokens are `null` when the provider does not report usage.

**Isolation.**

- The model comes from `WIVYN_MODEL_ENABLED`, `WIVYN_MODEL_BASE_URL`, `WIVYN_MODEL_ID`, `WIVYN_MODEL_API_KEY`, and optional `WIVYN_MODEL_API` (or `--api`, defaulting to `openai-completions`), the same variables the `models` module reads.
- The runner removes `WIVYN_MODEL_*`, `WIVYN_CHANNEL`, `WIVYN_DATA_DIRECTORY`, `WIVYN_WEB_API_KEY` and `WIVYN_OFF` from its own environment before Wivyn runs anything, so commands Wivyn runs never see the key or host channel state.
- `WIVYN_HOME` points at a temporary directory, and the owner's `~/.wivyn` is never touched.
- The export has no Git history. Wivyn's shell is ungated (ADR-0014), so it could still read the developer's checkout on the same machine; the message does not mention it.

```sh
WIVYN_MODEL_ENABLED=1 WIVYN_MODEL_BASE_URL=https://… WIVYN_MODEL_ID=… WIVYN_MODEL_API_KEY=… pnpm eval
WIVYN_MODEL_API=anthropic-messages WIVYN_MODEL_BASE_URL=https://… WIVYN_MODEL_ID=… WIVYN_MODEL_API_KEY=… pnpm eval --task open-link
pnpm eval --task open-link,sse-probe --repeat 2   # a subset, twice
pnpm eval --off memory                             # without memory
```

`--off` validates module names against `BUILT_IN_MODULE_NAMES` and switches those modules off for every run (while refusing required core modules `conversations`, `models` and `tools`); the `title` module is always off, so every counted request is the task's. Results and the summary record the list, so a run with memory and one without can be compared. Adding a task means adding a folder: pin a commit, write the patch that removes the implementation and its tests, and check that the original passes and the patched tree fails.

**Baseline.** Not run yet. The agent that built the runner had no model configured and did not use the owner's key. A dry run against a local fake model confirmed the whole path: export, patch, install, real turn, tool call, request and token counting, hidden tests. The owner records the first baseline here, from two runs with the same model, together with the variation between them.

## Issue #3 correctness evidence

The deterministic local chat-completions fixture drives the actual Pi Durable Harness and SQLite. Assertions cover committed answers, restart identity/history, request deduplication/conflicts, interrupted generation and safe provider errors. This is integration correctness evidence, not a model-quality evaluation or latency benchmark. A real-provider diagnostic should use a public synthetic prompt and isolated temporary data, then compare committed request/answer state after restart without printing credentials or private transcripts.

## Issue #13 desktop observations

Each actual `_electron.launch` records time from launch initiation to visible conversation identity and immediately samples `app.getAppMetrics()` for Browser, GPU, Network Service, Tab and Wivyn Engine. The JSON attachment contains per-process workingSetSize (KiB) and runtime versions. Sum those values for a process-tree observation including Engine; shared pages may be counted repeatedly. This is measured with Playwright debugging/tracing active, variable readiness/fixtures, and warm filesystem caches. It is not settled idle memory, cold input readiness, CPU/battery measurement or a framework comparison. See sample values and environment. No before/after optimization or speed claim is made.

## Issue #19 offline tool baseline v1

Run `pnpm exec tsx --conditions=development --test apps/heartwood/src/workspace-tools.test.ts`. It starts a local OpenAI-compatible SSE endpoint, emits genuine function calls, checks actual returned tool messages, then sends a deterministic final answer. Pi Durable/Pi AI/Chord are 1.2.0; Harness and SQLite are real. No external key or private workspace is used. This checks application correctness against observable fixture outcomes, not a real model's planning quality or self-rating.

| Fixture task | Expected observable result | Local result |
| --- | --- | --- |
| Find a file | Root lists `notes`; recursive search locates `notes/report.txt`, line 1 | Pass |
| Inspect bounded content | Actual read returns `Project ORCHID` and `Budget: 42`; final committed answer contains those facts | Pass |
| Deny outside-root / escalation | Adversarial reads fail; no outside/secret sentinel in results; fabricated write/edit/bash/shell/fetch/codemode unavailable | Pass |
| Recover | Committed result reused despite source change; safe interrupted read sees updated source; revoked grant refuses replay | Pass |
| Retry across process restart | Different Engine PID, one user request, same requestId, restored committed tool result | Pass |

The nine test scenarios also cover invalid grants/root replacement, hard/symbolic links, UTF-8/binary/size policy, directory/output/match limits, fake-clock cooperative timeout and Chord cancellation. SQLite is inspected only after owner shutdown. A test-only native `afterTool` hook holds a real read result before commit; reopening demonstrates the stored safe-replay checkpoint. The process fixture exercises actual Engine shutdown/startup separately. Existing real Electron E2E remains ten tests.

Missing: real-model task success distribution, protected holdout set, automated quality runner, hostile concurrent filesystem race proof, Windows grant support, latency/cost optimization. See reproduction and exact gates. These are pass/fail synthetic checks, not evidence of better speed or model quality.

## PR #20 HTTP exposure regression

Two additional Engine scenarios use the actual Harness, SQLite and deterministic tool-calling provider to assert that native no-Origin HTTP cannot read retained tool-derived history or submit file-reading prompts. Current grants reject before storage open; persisted grant bindings reject before recovery, including with the grant removed. Real HTTP entry/dev supervisor processes exit with failure, no ownership lock/listeners, and unchanged pending-provider call count. The original nine tool scenarios remain. A new actual Electron E2E exercises a granted synthetic file read through private IPC and keyless history recovery; the prior ten desktop tests remain. This is security/correctness evidence, not a performance measurement.

## Issue #21 deterministic correctness matrix

`conversations.test.ts` uses the actual pinned Harness and SQLite with an offline SSE gateway. Different A/B/C prompts yield different committed answers, reuse one request UUID independently, and inspect provider messages for cross-context contamination. A held A call permits B/C settlement; keyless reopen leaves A pending; configured reopen recovers A without replaying B/C answers. An immutable test-only copy of the pre-change adapter generates genuine legacy stores; repeated migration checks exact public UUID, request order, committed answer and same-ID retry. Corrupt registry checks assert fail-closed behavior. New authorized-conversation tests retain tool policy, native unavailable-tool rejection on revocation, and HTTP history prohibition.

Real Electron adds multi-conversation switching/drafts, metadata/selection persistence, ambiguous A plus independent B, graceful Engine disconnect, legacy-data upgrade and newly created authorized conversation tests. Existing security/keyboard/theme/compact-layout/clipboard/cleanup assertions remain. These checks are correctness evidence, with no model-quality, speed, hostile-filesystem, Windows or power-loss claim. See exact results.

