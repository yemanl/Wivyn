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
and synthetic data. `pnpm eval:gui` and the default `pnpm eval:cache` use the installed Nightly app.
Keep them separate from fixture checks. Check [coding runner options](../scripts/eval.ts) before
restricting tasks or disabling modules for a paired experiment.

## Record a finding

Report correctness separately from quality, cost and latency. Include denominators, missing usage,
failed or incomplete cases, the measured revision and the actual command. Keep only reproducible
aggregates or a short report that changes a decision. Never commit raw personal interactions or keys.

## Read historical evidence

The following measurements apply to their recorded revisions and model combinations only.

- C1 covers memory and abstention. Compare [initial](mind/bench/results/c1-baseline.json) and
  [follow-up](mind/bench/results/c1-followup-formal.json) cohorts with their own settings.
- C2 includes attribution, stance and calibration. The [Chinese](mind/bench/results/c2-chinese-summary.md)
  and [Terra](mind/bench/results/c2-terra-summary.md) summaries preserve separate gates.
  See the [initial run](mind/bench/results/batch14.md), [prompt changes](mind/bench/results/batch15.md)
  and [rerun limits](mind/bench/results/batch16.md) for failures and method changes.
- The [C3 baseline](mind/bench/results/c3-final.json) combines a reused deterministic cohort and
  live placeholder models. [Native inspection](mind/bench/results/c3-gui.json) was incomplete.
  Real populated mind views, rollback and owner acceptance cannot be inferred from that baseline.

For the original long-form measurement logs see `git show b57f2060:docs/EVALS.md` and
`git show b57f2060:evals/mind/bench/README.md`.
