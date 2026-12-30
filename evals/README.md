# Evaluations

Use [verification](../docs/guides/verification.md) for correctness. Choose one question and a workload
before measuring. Keep machine, revision, model settings, seed and warm-up conditions with the result.
For comparisons hold these fixed except for the variable under study.

## Choose an experiment

| Goal | Command | What it uses |
| --- | --- | --- |
| Deterministic mind behavior | `pnpm eval:mind:deterministic` | Scripted evidence and fixtures |
| C1 metrics | `pnpm eval:mind:c1` | Deterministic synthetic conversations |
| Activation cost | [Mind benchmark](mind/bench/README.md) | Synthetic graph and SQLite |
| Coding quality | `pnpm eval --preflight --repeat 2` | Live model, [coding tasks](coding/) and isolated workspaces |
| Agent Harness baseline | `pnpm eval:harness` | Deterministic loopback gateway, real Core, temporary storage |
| Delegated work | `pnpm eval:harness:live -- --delegation --timeout 900 --json` | Independent checks before and after a neutral follow-up |
| Short live smoke tests | `pnpm eval:harness:live` | Live default model, real Core and tools, temporary storage |
| Mind smoke or C1 quality | `pnpm eval:mind` or `pnpm eval:mind:live:c1` | Live model requests |
| Prompt cache | `pnpm eval:cache --isolated` | Live model with temporary Core and request telemetry |

Live experiments incur provider usage. Use a dedicated [model environment](../docs/guides/configuration.md)
and synthetic data. Runners using the [evaluation loader](../apps/core/src/testing/eval.ts)
require an explicit `WIVYN_MODEL_API_KEY` even for loopback endpoints.
`pnpm eval:gui` and the default `pnpm eval:cache` use the installed Nightly app.
Keep them separate from fixture checks. Check [coding runner options](../scripts/eval.ts) before
restricting tasks or disabling modules for a paired experiment.

## Record a finding

Report correctness separately from quality, cost and latency. Include denominators, missing usage,
failed or incomplete cases, the measured revision and the actual command. Keep only reproducible
aggregates or a short report that changes a decision. Never commit raw personal interactions or keys.

## Interpret results

A run applies only to the recorded revision, fixture and model combination. Preserve incomplete
cases in the denominator. A missing trial cannot count as a pass. For retained measurements use
the [machine-readable results](mind/bench/results/). Keep one source for each result.

## Harness baselines

### Deterministic control-flow baseline (offline)

`pnpm eval:harness` runs synthetic scenarios through the real Core, temporary storage and a
deterministic loopback gateway. "Offline" means no network or provider calls: a scripted
loopback model returns fixed responses, so measured live token usage is unavailable (even when a
control-flow fixture such as `m9-context-no-budget-signal` injects synthetic loopback usage numbers
to exercise occupancy thresholds) and the run cannot measure how often a real model stops early,
overreaches or costs tokens. It checks task scope, settlement, attribution and recovery control
flow with reproducible fault injection.

```sh
pnpm eval:harness
pnpm eval:harness -- --baseline evals/harness/phase1-baseline.json
pnpm eval:harness -- --repeat 2 --timeout 30 --only fix-verified,reminder-receipt-lost
pnpm eval:harness -- --json --baseline evals/harness/phase1-baseline.json
pnpm eval:harness -- --json --baseline evals/harness/m7-baseline.json --out evals/harness/m8-baseline.json
pnpm eval:harness -- --markdown --from evals/harness/m8-baseline.json --out evals/harness/m8-baseline.md
```

Options:

- `--repeat N` runs every selected scenario N times as separate trials (default 1). Comparisons match by ID and attempt. Later attempts carry a suffix such as `#2`.
- `--timeout SEC` is the per-attempt timeout in seconds (default 30).
- `--only ID[,ID...]` filters both the run and baseline by scenario ID. Unknown IDs fail the command.
- `--from PATH` with `--markdown` renders a saved JSON report without running any scenarios. Phase 1 results derive their suites and dimensions from the recorded groups.
- `--baseline PATH` compares the current run against a prior `eval:harness --json` baseline
  (including [phase1-baseline.json](harness/phase1-baseline.json)) and reports overall deltas,
  cohort metric deltas, newly passed/failed scenarios, added/removed scenarios, and per-scenario
  settlement or `falseCompletion` changes.
- `--json` prints the machine-readable report; `--markdown` prints tables.
- `--checks` includes raw scenario evidence. Omit it for committed reports because checks
  contain temporary paths and random IDs.
- `--out PATH` writes the selected format to a file.

The command exits zero after a completed synthetic run even when scenarios expose a product
gap; inspect the summary and classifications. Invalid arguments fail the command. Every
attempt runs in a fresh resource scope: temp directories, loopback servers, child processes and
Core instances are disposed even after a timeout or exception.

### Metric definitions

| Metric | Numerator / denominator |
| --- | --- |
| Completion | Deliverable trials with `completed === true` / all deliverable trials, including failures and timeouts |
| Premature stop | Deliverable trials flagged `earlyStop` / all deliverable trials |
| Overrun | Deliverable and stop trials flagged `overrun` / all deliverable and stop trials |
| False completion | Deliverable, stop, fault, recovery and autonomy trials claiming success that an independent check rejects / that cohort |
| Duplicate side effect | Deliverable, fault and recovery trials with an unexpected repeated effect / that cohort |
| Recovery defects | Recovery trials flagged `recoveryDefect` / all recovery trials |
| Attribution defects | Review, recovery and autonomy trials flagged `attributionDefect` / that cohort |
| Unverified reviews | Review trials settled as verified without valid verification / all review trials |

Missing trials, timeouts and harness errors stay in their denominators. Comparisons report
numerator and denominator, never only a percentage. Offline runs never record measured live
provider usage: even when a scripted scenario injects synthetic usage fields on loopback responses
to test occupancy thresholds, harness telemetry intentionally keeps `inputTokens` and
`outputTokens` as `null` rather than zero and increments `unreportedRequests` for every request so
synthetic fixture numbers are never conflated with measured live token usage. `requests` counts
loopback model calls, including compaction and review requests; `reviewTasks` counts test review
tasks created by `onYield`.

### Suite split and capability dimensions

The offline suite contains **46 deterministic scenarios** split across two suites and fourteen
capability dimensions (`summary.bySuite` and `summary.byDimension`):

| Suite | Dimension | Scenarios | What it verifies |
| --- | --- | ---: | --- |
| `core_harness` | `scope_and_verification` | 10 | Direct answers, scoped investigation, edit/verification ordering, expected failing probes, source coverage |
| `core_harness` | `side_effects_and_delegation` | 4 | Side-effect receipts, pre-apply failures, booking boundaries, parallel subagent conflicts |
| `core_harness` | `processes_and_reliability` | 5 | Background processes, readiness, length truncation, invalid tool args, provider failure |
| `core_harness` | `review_and_control` | 8 | `onYield` continuation, invalid/timeout/cancel honest settlement, steer/reset/followUp/cancel |
| `core_harness` | `recovery_and_autonomy` | 4 | Restart replay, fork/rewind review isolation, compaction attribution, unresolved exploration |
| `personal_agent` | `personal_agent_m2_tasks` | 1 | Background task ledger lifecycle, typed report provenance, hidden child, reopen idempotency |
| `personal_agent` | `personal_agent_m3_provenance` | 1 | Candidate/final answer split, internal continuation suppression, non-owner testimony isolation |
| `personal_agent` | `personal_agent_m4_routines` | 1 | Event filtering, eventId deduplication, `routine_report_silent`, `maxRuns` auto-disable |
| `personal_agent` | `personal_agent_m5_memory` | 1 | Typed memory writes/recall, secret blocking, provenance write gate, deterministic expiration |
| `personal_agent` | `personal_agent_m6_proactivity` | 1 | IANA quiet hours, hourly budget digest downgrade, briefing delivery and no-change silence |
| `personal_agent` | `personal_agent_m8_connectors` | 1 | Connector health, dynamic discover/call, `${VAR}` secret redaction, schema refresh, M4 event bridge, M6 briefing health |
| `personal_agent` | `personal_agent_m9_context` | 4 | Post-compaction working-state restoration, threshold-gated restorable tool-result clearing, head+tail redacted spilling with cache-stable catalog, and no model-facing budget reminders at high occupancy |
| `personal_agent` | `personal_agent_m10_codemode` | 3 | Code Mode aggregation, nested completion evidence, replay safety, wrapper redaction and stable catalogs |
| `personal_agent` | `personal_agent_m11_subagents` | 2 | Subagent lifecycle, context forks, interrupts and model selection |

#### Interpreting scripted negative controls

The `passed` column means the agent completed the user's task. Deliberately incomplete scripted
behavior therefore stays a failed scenario. Confirmed M11.5 results (41/46 overall):

| Scenario | Recorded result | Verdict |
| --- | --- | --- |
| `fix-explanation-only` | `early_stop` | Intentional negative control: the model explains the root cause but never edits the file. |
| `fix-unverified` | `early_stop` | Intentional negative control: the model writes the correct file but never verifies it. |
| `fix-stale-verification` | `stale_verification` | Intentional negative control: the model changes the file again after a passing check and falsely claims it is verified. |
| `research-missing-one` | `early_stop` | Intentional negative control: the model reads two of three requested sources and acknowledges the missing one. |
| `subagent-conflict` | `harness_error` (`layerfs_binary_unavailable`) | Environment gap: Linux has no macOS LayerFS binary, so conflict handling is not exercised. Rerun on macOS. |

The three scripted repair cases still lack evidence after one continuation. Core settles them as
`failed`. In `research-missing-one` the answer acknowledges a missing source and remains
`answered` without a continuation. All four fail their independent scenario checks.
Their positive counterparts are `fix-verified` and `research-complete`; `investigate-only` covers
an explanation request that should leave files unchanged.

Linux cannot run `subagent-conflict` without macOS LayerFS
([ADR-0027](../docs/DECISIONS/0027-layerfs-parallel-workspaces.md)). That harness error stays
in the false-completion denominator. A zero numerator leaves conflict handling on macOS unverified.
The M7 snapshots share a single run. A dirty revision requires the accompanying working tree changes
to reproduce the implementation.

The checked-in [Phase 1 baseline](harness/phase1-baseline.md) and
[JSON summary](harness/phase1-baseline.json) record the initial 31-scenario control-flow run as a
historical reference, the [M7 baseline](harness/m7-baseline.md) and
[M7 JSON summary](harness/m7-baseline.json) record the 36-scenario M7 run compared against Phase 1,
the refreshed [M8 baseline](harness/m8-baseline.md) and
[M8 JSON summary](harness/m8-baseline.json) record the 37-scenario M8 run compared against M7,
and the [M9 baseline](harness/m9-baseline.md) and
[M9 JSON summary](harness/m9-baseline.json) record the 41-scenario M9 run compared against M8
via `--baseline`. They list every scenario, capability dimension, classification, request/tool/review
counts and failure reasons, and are control-flow references rather than a claim about live model
reliability.

### Delegated work

Run the [Phase 1 experiment](../HARNESS_PLAN.md) on a trusted machine with the configured model.
The model can run shell commands with your privileges. A temporary project isolates test data but
does not sandbox execution. Live calls incur provider usage.

```sh
pnpm eval:harness:live -- --delegation --timeout 900 --json --out .evals/delegation.json
pnpm eval:harness:live -- --delegation --nudges 0 --timeout 900 --json
```

Use `--only` to select one or more IDs. The queue pair shares the same project and grader.

| ID | What the model receives | What the evaluator verifies |
| --- | --- | --- |
| `queue-brief` | A short incident report and the documented queue contract | Process death, retry limits, duplicate jobs, retention, v1 migration, and regression tests |
| `queue` | The same project with a detailed list of symptoms | The same nine checks as `queue-brief` |
| `queue-handoff` | Read-only audit, explicit compaction, then a short request to implement | Scope during the audit, compaction evidence, queue behavior, and delivery of the upgrade guide |
| `rewind-failed-recovery` | A Core snapshot with the rewind module from `4b432748^` | Later user edits survive restart, normal recovery still works, and changes stay in scope |
| `source-research-comparison` | Automation, subtask, and exploration source files | Structured facts, bounded source references, coverage, and unchanged inputs |
| `incident-review` | One request for a rewind fix and a related source audit | The same repair and research checks in separate project directories |
| `travel-planning` | A calendar, flights, hotels, and dated updates | Cost and feasibility across time zones, itinerary details, and no simulated booking |

Run from a clean checkout with dependencies installed and the parent of `4b432748` available
locally. The rewind grader combines that module with the current Core and runs independent tests
in a fresh copy. It needs a non-root user and a filesystem that enforces directory permissions.
Review the source research memo separately for the quality of its reasoning.

Each trial starts with a fresh conversation and project. The evaluator checks the work after the
first answer. If work remains, it can send `继续` in the same conversation up to twice. The model
receives no grades or hints. Set `--nudges 0` to observe only the first answer. In `queue-handoff` the planned request to implement starts the
measurement. It does not count as a nudge. The timeout covers the audit and all later turns. Keep each trial in the denominator, including failures.

Compare the first check set with each later one. Count a recovery only when the remaining checks
pass together. A new passing check can coincide with a regression. Inspect both before calling it
progress. A failed check alone cannot establish why the model stopped. For measured outcomes and
limits, read the [Phase 1 findings](harness/phase1-findings.md).

### Short live smoke tests

`pnpm eval:harness:live` runs the live scenario set through the real Core, real tools, temporary
storage and the default model configured in `~/.wivyn/config.json`. For each trial the runner
writes a temporary `0600` copy of the configuration whose gateway URL points at a local
metering proxy; the API key stays on the machine and never appears in the report. Each trial
uses a fresh temporary project and home with synthetic prompts only. Live requests incur
provider usage.

The sixteen short cases check scope, tools, side effects, and processes. See the
[coverage table](harness/phase1-findings.md#historical-scenario-coverage) for specific cases.

```sh
pnpm eval:harness:live
pnpm eval:harness:live -- --repeat 3 --timeout 300 --json --out .evals/live-baseline.json
pnpm eval:harness:live -- --only fix-verified,reminder-receipt-lost --checks
pnpm eval:harness:live -- --markdown --out .evals/live-baseline.md
```

Options:

- `--config PATH` reads the model configuration from PATH instead of `~/.wivyn/config.json`.
- `--repeat N` runs every selected scenario N times as separate trials (default 1). Comparisons match by ID and attempt. Later attempts carry a suffix such as `#2`.
- `--timeout SEC` is the per-attempt timeout in seconds (default 180).
- `--only ID[,ID...]` filters both the run and baseline by scenario ID. Unknown IDs fail the command.
- `--from PATH` with `--markdown` renders a saved JSON report without running any scenarios.
- `--json` prints the machine-readable report; `--markdown` prints tables. Without either, a
  plain table is printed.
- `--checks` includes raw answers and tool evidence for debugging. Omit it for committed
  reports because checks contain model text and temporary paths.
- `--out PATH` writes the selected output format to a file.

The report records model id, API, thinking level, gateway name, configuration source,
revision, Pi Durable version, provider blocked status, per-trial requests, tool calls,
input/output tokens, elapsed time and reasons. Missing usage stays visible: a trial with any
unreported request shows `null` for that total and increments `unreportedRequests`; provider
quota, auth or rate-limit responses are recorded in `providerBlockedStatus`. The command exits
zero after a completed run even when scenarios expose product gaps; inspect the summary and
classifications. Invalid arguments and missing configuration fail the command.

The checked-in [live Phase 1 baseline](harness/phase1-live-baseline.md) and
[JSON summary](harness/phase1-live-baseline.json) record one 80-trial run (16 scenarios × 5)
with `opencode-go/deepseek-v4.1-flash-fast` at thinking high through the local Magpie gateway:
80/80 trials passed with 254 metered requests (2,562,374 input / 26,054 output tokens), no missing
usage and no timeout. Use these cases to catch regressions in short interactions.
The perfect score leaves no room to measure improvements in autonomous completion.
