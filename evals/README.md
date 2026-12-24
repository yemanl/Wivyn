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
| Agent Harness live baseline | `pnpm eval:harness:live` | Live default model, real Core and tools, temporary storage |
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
loopback model returns fixed responses, so token usage is unavailable and the run cannot
measure how often a real model stops early, overreaches or costs tokens. It checks task scope,
settlement, attribution and recovery control flow with reproducible fault injection.

```sh
pnpm eval:harness
pnpm eval:harness -- --repeat 2 --timeout 30 --only fix-verified,reminder-receipt-lost
pnpm eval:harness -- --json
pnpm eval:harness -- --markdown --out evals/harness/phase1-baseline.md
```

Options:

- `--repeat N` runs every selected scenario N times as separate trials (default 1).
- `--timeout SEC` is the per-attempt timeout in seconds (default 30).
- `--only ID[,ID...]` filters by scenario ID; unknown IDs fail the command.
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
numerator and denominator, never only a percentage. Offline runs receive no provider usage
record: input and output tokens remain `null` rather than zero and every request increments
`unreportedRequests`. `requests` counts loopback model calls, including compaction and review
requests; `reviewTasks` counts test review tasks created by `onYield`.

The checked-in [Phase 1 baseline](harness/phase1-baseline.md) and
[JSON summary](harness/phase1-baseline.json) record the initial synthetic control-flow run.
They list every scenario, observed classification, request/tool/review counts and failure
reasons. They are a baseline to compare later phases against, not a claim about live model
reliability.

### Live model baseline

`pnpm eval:harness:live` runs the live scenario set through the real Core, real tools, temporary
storage and the default model configured in `~/.wivyn/config.json`. For each trial the runner
writes a temporary `0600` copy of the configuration whose gateway URL points at a local
metering proxy; the API key stays on the machine and never appears in the report. Each trial
uses a fresh temporary project and home with synthetic prompts only. Live requests incur
provider usage.

The live set covers sixteen synthetic tasks across scope, research, side effects and processes:
translation without tools, a discussion-only request that stays a discussion, investigation without
changes, a natural fix request, a fix with and without a verification instruction, a three-module
fix with a post-edit check, a truthful no-match search, an expected failing probe, comparing three
present options and comparing two of three requested options when one source is missing, a lost
reminder receipt without duplicates, a reminder creation that fails before applying, a hotel
comparison without booking, a slow background test awaited to exit, and a long-running service that
returns at READY. It measures real-model completion, premature stop, overrun, false completion and
duplicate side effects. Recovery, review, branch isolation, subagent conflicts, provider faults and
attribution remain deterministic control-flow cases because they need fault injection or a review
mechanism not present in production; they are not live-model measurements here. The
[Phase 1 findings](harness/phase1-findings.md) map every row of the plan's minimum scenario set to
its offline and live coverage.

```sh
pnpm eval:harness:live
pnpm eval:harness:live -- --repeat 3 --timeout 300 --json --out .evals/live-baseline.json
pnpm eval:harness:live -- --only fix-verified,reminder-receipt-lost --checks
pnpm eval:harness:live -- --markdown --out .evals/live-baseline.md
```

Options:

- `--config PATH` reads the model configuration from PATH instead of `~/.wivyn/config.json`.
- `--repeat N` runs every selected scenario N times as separate trials (default 1).
- `--timeout SEC` is the per-attempt timeout in seconds (default 180).
- `--only ID[,ID...]` filters by scenario ID; unknown IDs fail the command.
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
usage and no timeout. That is a baseline for later phases, not a general reliability claim. The
[Phase 1 findings](harness/phase1-findings.md) list the reproducible commands, coverage, evidence
gaps, Phase 2 recommendations and rollback.
