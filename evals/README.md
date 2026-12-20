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
