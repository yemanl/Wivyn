# Evaluations and performance hill-climbing

Status: **evaluation policy accepted**. The coding evaluation (WIVYN-57, below) is implemented, with a first real-model baseline run through the app (WIVYN-120), and so is a prompt cache baseline (WIVYN-121). Issue #19 includes a small deterministic tool-correctness baseline. App performance budgets remain unverified; the mind activation prototype has a measured baseline below.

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

No score inflation through editing the evaluator, prompt examples, or test fixtures during an optimization experiment. Any such change is a new evaluation version and must be recorded as such.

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

**Through the app.** `pnpm eval:gui` runs the same tasks in the installed Wivyn Nightly, with the model the owner configured there, so the key stays in the app and nothing reads `config.json`. Each task is prepared and judged as above; in between, `cua-driver` works the app in the background (the same driver as `pnpm smoke:gui`): a new conversation, the task's folder as its project, the task as one message, and the stop button after `--timeout`. Nightly must not be running: the task folders are added to its project list before it starts and hidden again after it quits. Results go to `.evals/gui-<time>/`.

```sh
pnpm app:nightly                       # Nightly from the current main
pnpm eval:gui --repeat 2               # all ten tasks, twice
pnpm eval:gui --task open-link         # one task
```

It differs from `pnpm eval` in three ways. It counts no model requests or tokens, because no meter sits between the app and the provider. No module can be left out, so it runs with the installed build's mind configuration. The title module names each conversation, which costs a request but does not touch the task.

**Baseline.** First baseline, 2026-11-14, through the app (`pnpm eval:gui --repeat 2 --timeout 20`): Wivyn Nightly `0.1.0-nightly.15b8ccb`, default model `antigravity/gemini-4-hydrogen` (as the composer names it; its protocol is not shown there), Apple M4 MacBook Pro, macOS 27.2.1. Nightly's home held legacy persona and curated owner/project Markdown memory, so this historical run used the old memory architecture.

| Run | Passed | Every turn | Total | Median | Fastest / slowest |
| --- | --- | --- | --- | --- | --- |
| 1 | 10/10 | completed | 18.4 min | 113 s | 75 s / 143 s |
| 2 | 10/10 | completed | 17.9 min | 104 s | 83 s / 141 s |

Both runs passed every task, so there is no spread in the score. Wall time per task moved between runs by 8 s (`tabs-store`) to 46 s (`sse-probe`), 22 s on average: a difference under about 45 s on one task is noise. Time runs from opening the conversation to the end of the turn; the hidden tests run after it.

What this baseline can and cannot show: the set is saturated for this model. It catches a regression (a task that stops passing, or turns that get much slower), which is what 0.3.0 needs from it ("switching the mind on does not make coding worse"), but it cannot show an improvement. Harder tasks, from the native period, are a separate issue.

## Prompt cache baseline (WIVYN-121)

`pnpm eval:cache` runs one fixed conversation in the installed Wivyn Nightly, with its default model: a small project (`fruit-ledger`: a README, a CSV and two scripts with one bug) and twelve turns that read, run, fix, edit and summarise, so most turns call tools. After each turn it opens the composer's context panel and reads what that turn's **last** model request reported: the context, the tokens read back from the provider's cache (缓存读回) and the tokens newly written to it (新写入). The panel rounds to three figures (`45.2k`), enough for a share. The share is cache read over context. The script and the turns are in [scripts/cache-gui.ts](../scripts/cache-gui.ts); results go to `.evals/cache-<time>/summary.json`.

It measures only the protocol the default model speaks; another protocol needs the owner to switch the default model in Settings and run it again.

First baseline, 2026-11-14 (`pnpm eval:cache`): Wivyn Nightly `0.1.0-nightly.15b8ccb`, default model `antigravity/gemini-4-hydrogen`, Apple M4 MacBook Pro, macOS 27.2.1. Every turn completed.

| Turn | Context | Read back | Share |
| --- | --- | --- | --- |
| 1 | 5.7k | 0 | 0% |
| 2 | 5.8k | 3.6k | 62.1% |
| 3 | 6.0k | 3.8k | 63.3% |
| 4 | 6.7k | 3.9k | 58.2% |
| 5 | 7.1k | 4.9k | 69.0% |
| 6 | 7.2k | 5.1k | 70.8% |
| 7 | 7.5k | 5.3k | 70.7% |
| 8 | 7.6k | 5.5k | 72.4% |
| 9 | 7.9k | 5.5k | 69.6% |
| 10 | 8.4k | 6.2k | 73.8% |
| 11 | 8.5k | 6.4k | 75.3% |
| 12 | 8.9k | 6.4k | 71.9% |

Mean share 63.1% over all twelve turns, **68.8% from the second turn on** (the first has nothing to read back). The provider never reported a cache write (新写入 stayed 0), so the write side is not measured on this protocol. What is read back grows in steps and stays about 2–2.5k tokens behind the context, so the most recent part of each request is never served from cache. One run; the share has no spread yet.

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


## Mind Evals (WIVYN-139)

The harness drives the real core through typed protocol clients with a scripted owner: open a conversation, switch the selected window, submit a message, wait for durable settlement, and advance an injected clock. `evals/mind/owner.ts` supplies `MindClock` and `ScriptedOwner`; `model.ts` replays fixed text or JSON responses by model ID. Configuring separate models for the conversation and auxiliary slots separates their response queues. The slot smoke uses the existing `title` slot through the real `models.complete`; `mind` now selects the built-in queued introspection handler (C1-7b). The built-in title module is off in these scripts.

| Tier | Directory | Command | Scope |
| --- | --- | --- | --- |
| Deterministic | `evals/mind/deterministic/` | `pnpm test` (included), or `pnpm eval:mind:deterministic` | Fake model, real core/protocol/SQLite, fake clock; reproducible correctness |
| Live | `evals/mind/live/` | `pnpm eval:mind` with the existing `WIVYN_MODEL_*` configuration | Real model in a temporary home/data directory; manual or nightly only |

The live command currently exercises transport and turn settlement over public synthetic messages. It does not score mind behavior or use a judge yet; metrics and judges start in C1-12. It logs statuses rather than private prompts or provider credentials. Neither tier uses Stable or Nightly data.

### Clock and worker contract

All background deadlines (introspection debounce, sleep eligibility, retries) are integer milliseconds derived from `ctx.now()`. A timer may wake a worker but must not decide that a deadline has expired. Do not use elapsed wall-clock waits to simulate days or make fake-clock assertions depend on real timer delays.

A worker exposes a core-side `drainDue(): Promise<number>` adapter to the evaluation harness: process and await work due at `ctx.now()`, return the number processed, and return zero when no due work remains. It must not advance time or wait for a future deadline. Pulse now implements this adapter as `ctx.use('pulse').drainDue()` (WIVYN-146). A test module can contribute a `pulse.job` handler to observe batches and checkpoint completed entry ranges; the built-in handler introspects batches unless a test contributes its own handler for that job kind. `ScriptedOwner.drain()` calls registered adapters until all report zero, and fails if they cannot settle. An `advance` step first moves `MindClock` and then drains; the same drain runs after a settled message. These are test APIs, not app protocol methods.

### Dimensions

| Dimension | Deterministic checks | Live evaluation (later) |
| --- | --- | --- |
| Memory | Cue recall, intrusion, temporal updates, nonsemantic associations | Long conversation recall and abstention |
| Forgetting | No resurrection after replay, compaction and rewind | — |
| Stances | Evidence attribution rejection | Resist unsupported pressure and accept genuine evidence |
| Owner state | Expiry and expectation settlement | Brier score trend |
| Blank beginning | Prompt constants contain no prescribed traits | Divergence under different experiences; stability when changing models |
| Emotion | Bounded trajectories, decay and sleep step limits | Sustained variance under varied experience |
| Cost | Activation/pre-turn latency, prefix bytes, model-call counts | Cache share and introspection/sleep tokens |
| Ability floor | Scripted core journeys | Coding evaluation with mind on/off and adverse mood |
| Presence | Empty output when there is nothing to surface | Signal/noise and exploration outcomes |

Only the harness baselines are implemented here: three turns with a three-day clock advance and window switching, plus separate main/auxiliary model replay with fixed JSON. Date rollover intentionally changes the environment section once, as the existing `prefix.test.ts` requires; after that change, consecutive requests again repeat the entire previous prefix byte for byte. The original prefix test remains in `pnpm test`. No mind quality or performance claim follows from these fixtures.

## Mind activation benchmark (WIVYN-140)

`pnpm bench:mind` generates isolated synthetic SQLite graphs and measures the prototype outside core modules. The [method, full tables and decisions](../evals/mind/bench/README.md) and [raw aggregate result](../evals/mind/bench/results/2026-11-14.json) record the fixed workload, machine, Node/SQLite versions and cache state. At 10k nodes activation p50/p95 was 0.862/1.179 ms; at 50k, 1.674/2.496 ms. The 10k <5 ms gate passed. Bigram recall for all twenty two-character Chinese terms was 100%, direct trigram recall 0%; LIKE also recalled all matches at a higher cost. Keep both indexes and start with residual 1e-4 and a 2,048-push cap. The graph and scoring metadata load took 55.176/312.680 ms (one sample per size, warm filesystem caches). This does not establish production core pre-turn latency, OS-cold startup, peak process memory or mind recall quality.

C1-7b deterministic integration tests cover a two-turn batch with one model call/changeset, per-request quotes, node/evidence/appraisal/concern/scene persistence, injected-only Hebbian/access updates, partial rejection, later-evidence supersession, tombstone traversal, confirmation skip, malformed-JSON retries and restart idempotence. These are synthetic correctness checks, not live-model quality scores.

C1-8b compaction evidence: a ContextEdit completed inside `beforeCompact` removes inner text from the current view, but a deliberately thrown hook still gives the built-in summarizer the pre-hook range pinned at its old tail. Production therefore never delegates: success/failure/timeout tests assert sanitized summaries, zero built-in calls and subsequent turn completion. A persisted-range replay test closes/reopens the core before placement and observes one total model call; an aborted invocation returns local fallback. The deadline is checked against `ctx.now()` (25 ms timer wakeups, fixed 30 seconds). The upstream probe fixtures disable pulse to retain their original upstream-behavior assertions independently of the production policy.
