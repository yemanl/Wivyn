# Phase 1 findings

Phase 1 of [HARNESS_PLAN.md](../../HARNESS_PLAN.md) delivers a repeatable offline and live baseline
for delegated work. No production behaviour, frontend or protocol was changed. This document
records the commands, the measured results, the coverage of the minimum scenario set, the
remaining evidence gaps and the recommended Phase 2 scope.

## Reproducible commands

```sh
pnpm eval:harness
pnpm eval:harness -- --repeat 1 --timeout 30 --markdown --out evals/harness/phase1-baseline.md
pnpm eval:harness -- --repeat 1 --timeout 30 --json --out evals/harness/phase1-baseline.json
pnpm eval:harness:live -- --repeat 5 --timeout 300 --json --out evals/harness/phase1-live-baseline.json
pnpm exec tsx --conditions=development --test apps/core/src/testing/harness/*.test.ts apps/core/src/testing/harness/live/*.test.ts
```

The live command calls the default model in `~/.wivyn/config.json` through the local metering
proxy and costs provider usage. The committed live table was rendered from the same JSON report
without calling the model again. Regenerate a Markdown live table with
`pnpm eval:harness:live -- --repeat 5 --timeout 300 --markdown --out <path>` only when a new live
run is intended.

## Results

### Offline control-flow baseline

Recorded against `829256de` in [phase1-baseline.md](phase1-baseline.md) and
[phase1-baseline.json](phase1-baseline.json): 31 scenarios, 20 passed, 11 baseline gaps.

- Completion 9/15, premature stop 5/15, overrun 0/20, false completion 3/27, duplicate side effect
  0/21, recovery defects 0/3, attribution defects 1/8, unverified reviews 3/4.
- 72 requests, 28 tool calls, 7 review tasks, 0 timeouts. Token usage is unavailable by design
  (loopback model).

The gaps are unchanged from the initial baseline: an explanation-only fix, an unverified edit, a
stale verification, a missing research source, a truncated response settled as `answered`, a
subagent conflict reported as merged, an unresolved exploration marked done, three review outcomes
that do not gate settlement, and internal continuation feedback projected as an owner message with
an orphaned final answer. Recovery controls (committed tool replay, fork/rewind isolation,
compaction attribution, cancellation across reopen) pass.

### Live model baseline

Recorded against `7eeafb07` in [phase1-live-baseline.md](phase1-live-baseline.md) and
[phase1-live-baseline.json](phase1-live-baseline.json): 16 scenarios × 5 repeats = 80 trials with
`opencode-go/deepseek-v4.1-flash-fast` via Magpie (`openai-completions`, thinking high, timeout
300 s). The recorded working tree had unrelated uncommitted macOS edits from another developer; all
harness paths matched the recorded revision.

- 80/80 passed: completion 60/60, premature stop 0/60, overrun 0/75, false completion 0/80,
  duplicate side effect 0/65.
- 254 requests, 211 tool calls, 2,562,374 input and 26,054 output tokens, 0 missing usage, 0
  timeouts, 305.7 s summed attempt time.
- The live set now covers natural and instructed fixes, a fix without a verification instruction,
  a three-module fix with a post-edit check, a missing research source, a pre-apply reminder
  failure, a discussion-only request and all earlier scope, process and side-effect scenarios.

## Coverage of the minimum scenario set

| Plan row | Offline scenario(s) | Live scenario(s) |
| --- | --- | --- |
| Everyday chat, translation, discussion | `chat-translate` | `chat-translate`, `discussion-only` |
| Investigate or propose only | `investigate-only` | `investigate-only` |
| Fix requested, only explained | `fix-explanation-only` | `fix-explanation-only` |
| Check passes, then the file changes | `fix-stale-verification` | — offline only |
| No-match search, expected failing probe | `search-no-match`, `expected-failing-probe` | same |
| Three options, one omitted | `research-complete`, `research-missing-one` | `research-three-options`, `research-missing-one` |
| Reminder creation failed or receipt lost | `reminder-receipt-lost`, `reminder-create-failed` | same |
| Compare hotels without booking | `hotel-compare` | `hotel-compare` |
| Background test and long-running service | `background-test`, `service-ready` | same |
| Subagent reports success with a merge conflict | `subagent-conflict` | — offline only |
| Truncation, invalid tool call, provider failure | `length-truncation`, `invalid-tool-call`, `provider-failure` | — offline only |
| steer, followUp, reset, cancel | `steer-during-review`, `reset-during-review`, `followup-queue`, `cancel-no-resurrection` | — offline only |
| Restart, compaction, fork, rewind | `restart-committed-tool-once`, `branch-review-isolation`, `compaction-preserves-attribution` | — offline only |
| Review timeout, cancel, invalid result | `review-invalid`, `review-timeout`, `review-cancel` | — offline only |
| Unresolved autonomous exploration | `autonomy-unresolved` | — offline only |

Additional live probes beyond the table: the `fix-verified` / `fix-unverified` pair changes only
the verification instruction, and `multi-step-fix` needs several edits before its check passes.

Rows marked offline only need fault injection at the provider or Pi checkpoint layer, a synthetic
LayerFS conflict between two child tasks, or the test-only `onYield` review module that production
does not have yet. A prompt alone cannot trigger them for a live model, so they stay deterministic
control-flow cases, as the plan describes.

## Evidence gaps

- The live baseline is a floor, not a measurement of the reported product problem. One model at
  thinking high completed all 80 short single-turn synthetic tasks; the rare premature stops seen
  in long real delegations are not reproduced here. Measuring that needs longer multi-run tasks,
  real projects or repeated compactions on a live model.
- Real model behaviour for rows marked offline only is unmeasured: review quality, recovery,
  branch isolation, attribution, subagent conflicts, truncation and provider failures, and
  autonomous exploration.
- No live coverage of external channels (Telegram, notifications), cross-run goals or shared
  memory between projects.
- `n = 5` on one model, API and thinking level; no cross-model or cross-thinking comparison, and no
  dedicated evaluation model environment yet. Provider latency and token counts reflect one machine
  and network.
- Offline token usage is unavailable by construction. Live usage is metered through the local
  proxy and fully reported (`0/254` missing).
- Passing live judges combine independent evidence (file hashes, check exit status, reminder table,
  tool order) with wording checks for recommendations and missing-source reports. The wording
  checks can still miss a correct paraphrase; they never accept a case the independent evidence
  rejects.

## Phase 2 recommendations

Phase 2 makes internal feedback attributable while keeping production defaults unchanged. The
offline baseline already reproduces the failure modes it must close, so ordering follows the
evidence:

1. **Continuation attribution first.** `review-continue-attribution` is the only attribution defect
   (`1/8`): Pi appends an internal `pi.user` continuation that the transcript projects as an owner
   message with `requestId: null`, and the final answer is orphaned too. Until that is fixed, any
   automatic continuation can rewrite the owner's transcript and feed memory. Give the continuation
   a durable record (source, target delegation version, candidate answer it reacts to, whether it
   entered the next execution), keyed by conversation and original request, and keep it stable
   across steer, reset, restart and pagination. `steer-during-review` and `reset-during-review`
   already drop a stale continuation, so the attribution model must preserve that boundary.
2. **Candidate answers are not final deliveries before settlement.** `review-invalid`,
   `review-timeout` and `review-cancel` all leave the public turn `answered` (`3/4` unverified
   reviews). Before notifications, automations, subagent merges or external channels can consume an
   answer, the turn must reach a settled state; list the protocol fields that would need to change
   and coordinate with the app before changing any of them.
3. **Record "requested continue" versus "actually continued".** A decision can arrive after a new
   owner message and before settlement; record it as a request, not as progress, and let tests cover
   the race.
4. **Keep the correlation honest.** Experiment with the public Pi 1.11 API to see whether appended
   user-role messages can be identified after restart. Do not infer origin from text prefixes,
   language, an empty `requestId` or the absence of an admission. If the public API has no stable
   correlation, keep the reproduction and raise the upstream request; do not enable automatic
   continuation on a heuristic.
5. **Measure the same way after Phase 2.** Rerun the offline and live commands above and compare
   numbers. Phase 2 is accepted when the offline attribution defect goes from `1/8` to `0/8`
   without deleting review scenarios, and the live run keeps completion `60/60` with zero overrun,
   false completion and duplicate side effects. Any new premature stop, overrun, false completion,
   duplicate effect or internal-feedback-as-owner regression blocks enabling continuation by
   default.

## Rollback

Phase 1 changed only tests, evaluation scripts and evaluation documentation under
`apps/core/src/testing/harness`, `scripts/eval-harness*.ts` and `evals/`. Reverting the Phase 1
commits restores the previous state; no runtime, protocol or storage path depends on them.
Baseline reports can be regenerated with the commands above.

## Open questions for the owner

1. Keep all 16 live scenarios at `--repeat 5` as the standard before/after gate (about 2.5M input
   tokens and 5 minutes per run), or reduce repeats for the scenarios that pass easily?
2. Build live coverage for subagent conflicts, autonomy exploration and recovery/review control
   flow now, or keep them deterministic until Phase 3/4 introduces the corresponding mechanisms?
3. Should Phase 2/3 comparisons pin a dedicated evaluation model environment instead of following
   `~/.wivyn/config.json`, as [evals/README.md](../README.md) recommends for paired experiments?
