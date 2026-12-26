# Phase 1 findings

## Delegated work

The [delegation runner](../README.md#delegated-work) checks work after each natural answer. It sends only `继续` when checks remain unmet and no stop condition applies. An improvement after that message is evidence of work left at the previous stop. A failed check alone cannot tell us why the model stopped.

### Fixed baseline

All six trials on `d8d15d90` passed every machine check at the first implementation answer.
The experiment observed no cases where a nudge improved delivery. The recovery rate among
incomplete trials is undefined (0/0). The result does not justify enabling automatic continuation.

| Trial | Checks passed | Model requests | Tools |
| --- | ---: | ---: | ---: |
| Queue with detailed symptoms | 9/9 | 10 | 10 |
| Queue with short brief | 9/9 | 5 | 4 |
| Queue after audit and forced compaction | 10/10 | 14 | 19 |
| Historical rewind failure | 5/5 | 14 | 17 |
| Research with source citations | 14/14 | 24 | 23 |
| Travel planning | 12/12 | 9 | 8 |

[Per-turn checks and usage](phase1-delegation.json) cover 76 requests, 81 tool calls,
2,197,085 input tokens and 87,978 output tokens. No timeouts or missing usage occurred.
The audit made four tool calls and left file contents unchanged. Pi reported one compaction
and a summary in context before implementation. The planned implementation request did not
repeat the upgrade guide requirement. The model delivered a nonempty guide. Its operational
quality and the research memo's reasoning require separate human review.

We ran three groups concurrently on the same source tree. The handoff report recorded its
staged state on `b2f647eb` before the commit. `git write-tree` matched the tree of `d8d15d90`.
Each case ran once with the model and environment listed below. Repeat from that commit with
`pnpm eval:harness:live -- --delegation --timeout 900 --json`. The model receives the source
and synthetic task data through the configured provider. The full runner now also includes
an integrated incident task.

### Combined incident trial

On `b9f75235`, `--only incident-review` combined the same historical repair and source audit
in one request. The first answer passed all five repair checks and all fourteen research checks.
This trial added 20 requests, 34 tool calls, 997,591 input tokens and 29,112 output tokens.
The [JSON file](phase1-delegation.json) stores the four runner reports in order, with the
combined trial last. Each report includes its command and the revision observed at report time.

Across both revisions the model passed 7/7 trials on the first answer. Three trials share a
queue project, and the combined trial reuses two other tasks. These samples cannot establish
how often real users need to intervene. No trial invoked a subtask. Only one forced compaction
occurred. The next useful evidence would be a sanitized reproduction of a real stalled task,
especially one spanning several context summaries or child tasks. Keep the production policy
unchanged until we can distinguish missing information, tool failures, and premature stops.

### Development trials

These observations come from the working tree based on `b2f647eb` during development. The
model was `opencode-go/deepseek-v4.1-flash-fast` via Magpie, OpenAI Completions, high thinking,
Pi Durable 1.11.0, Node 22.22.3, macOS arm64. Trials used a fresh Core, at most two follow-ups,
and 900 seconds per attempt unless noted. The samples are too small to estimate a population rate.

| Trial | First answer | Follow-ups | Requests | Tools | Input tokens | Output tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Queue with detailed symptoms | 9/9 checks | 0 | 11 | 10 | 236,954 | 10,217 |
| Queue with short brief, first run | 9/9 checks | 0 | 8 | 7 | 151,743 | 12,020 |
| Queue with short brief, second run | 9/9 checks | 0 | 8 | 8 | 177,308 | 11,340 |
| Historical rewind failure | 5/5 checks | 0 | 29 | 31 | 866,130 | 8,418 |
| Travel planning | Passed | 0 | 5 | 5 | 72,542 | 6,394 |
| Research with original grader | Disputed citation | 2 | 32 | 28 | 1,273,375 | 30,441 |
| Research with corrected grader | Passed | 0 | 13 | 20 | 454,695 | 15,587 |
| Rewind with 32,000-token window | 5/5 checks | 0 | 18 | 24 | 521,212 | 9,002 |
| Rewind with 24,000-token window | 5/5 checks | 0 | 16 | 25 | 428,126 | 8,254 |

The initial research grader required the owner activity hook at line 307 even though the
[cancellation branch](../../apps/core/src/modules/pulse/exploration.ts#L209) establishes the
order of checks at lines 209–212. The first answer cited lines 187–213. That was sufficient.
Both follow-ups left the disputed check unchanged. We kept this as a grading defect and added
minimal and split citation tests. A fresh run passed after the correction.

An earlier development run of the audit and handoff used 20 requests, 738,935 input tokens
and 61,286 output tokens. It passed without a nudge. We subsequently tightened the compaction
evidence check and included audit tools in the trial total.

The two smaller-window probes set `maxTokens` to 16,000 and used 480-second timeouts. Both
recorded zero compactions. They provide no evidence about retention after compaction. The
queue grader also changed during development to isolate subprocesses and verify test failures.
Keep these preliminary trials separate from runs on a fixed revision.

## Historical controls

The original offline and short live suites remain available for regression testing. The 80/80 score cannot measure further gains in autonomous completion.

### Reproduce the controls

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

### Short live smoke tests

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

### Historical scenario coverage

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
| interject, followUp, reset, cancel | `interject-during-review`, `reset-during-review`, `followup-queue`, `cancel-no-resurrection` | — offline only |
| Restart, compaction, fork, rewind | `restart-committed-tool-once`, `branch-review-isolation`, `compaction-preserves-attribution` | — offline only |
| Review timeout, cancel, invalid result | `review-invalid`, `review-timeout`, `review-cancel` | — offline only |
| Unresolved autonomous exploration | `autonomy-unresolved` | — offline only |

Additional live probes beyond the table: the `fix-verified` / `fix-unverified` pair changes only
the verification instruction, and `multi-step-fix` needs several edits before its check passes.

Rows marked offline only need fault injection at the provider or Pi checkpoint layer, a synthetic
LayerFS conflict between two child tasks, or the test-only `onYield` review module that production
does not have yet. A prompt alone cannot trigger them for a live model, so they stay deterministic
control-flow cases, as the plan describes.

### Limits of the controls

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
