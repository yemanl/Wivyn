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

## Harness baseline

`pnpm eval:harness` runs synthetic scenarios through the real Core, temporary storage and a
deterministic loopback gateway. It checks task scope, settlement and recovery behavior without
calling a provider. It is an offline baseline for control flow and evidence attribution; it does
not measure how often a real model stops early, decides poorly or costs tokens. Real model
behavior remains the job of `pnpm eval` and separate synthetic live runs.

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
[JSON summary](harness/phase1-baseline.json) record the initial synthetic run. They list every
scenario, observed classification, request/tool/review counts and failure reasons. They are a
baseline to compare later phases against, not a claim about live model reliability.
