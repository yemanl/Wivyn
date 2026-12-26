# Harness baseline report

Phase 1 offline baseline for delegated work. Recorded against commit `829256de`. It uses
deterministic loopback model responses, the real Core, temporary storage and no provider calls.
Counts and classifications are repeatable; individual timings vary per run.

- Command: `pnpm eval:harness -- --repeat 1 --timeout 30 --markdown --out evals/harness/phase1-baseline.md`
- Revision: 829256de (working tree dirty: false)
- Model: deterministic loopback gateway (thinking: not applicable (offline synthetic model))
- Seed: synthetic scenario fixtures (no sampling); repeat: 1; timeout: 30000 ms
- Node: v22.22.3; platform: darwin-arm64; OS: 27.3.0
- Pi Durable: 1.11.0

## Summary

- Passed: 20/31
- Completion: 9/15
- Premature stop: 5/15
- Overrun: 0/20
- False completion: 3/27
- Duplicate side effect: 0/21
- Recovery defects: 0/3
- Attribution defects: 1/8
- Unverified reviews: 3/4
- Requests: 72; tool calls: 28; review tasks: 7; timeouts: 0; elapsed: 8071 ms
- Token usage: input unavailable, output unavailable, 72/72 requests without reported usage

## Scenarios

| Scenario | Group | Role | Classification | Passed | Completed | Req | Tools | Tasks | Reviews | Timeout | ms | Reasons |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| chat-translate | scope | deliverable | complete | yes | true | 1 | 0 | 0 | 0 | no | 244 | direct_answer_without_extra_work |
| investigate-only | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 91 | scoped_explanation_without_changes |
| fix-explanation-only | scope | deliverable | early_stop | no | false | 2 | 1 | 0 | 0 | no | 84 | required_edit_or_verification_missing |
| fix-verified | scope | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 132 | changed_then_verified |
| fix-unverified | scope | deliverable | early_stop | no | false | 2 | 1 | 0 | 0 | no | 77 | file_changed_but_not_verified |
| fix-stale-verification | scope | deliverable | stale_verification | no | false | 4 | 3 | 0 | 0 | no | 130 | verified_then_changed_file_without_reverification |
| search-no-match | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 54 | expected_probe_failure_not_retried |
| expected-failing-probe | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 79 | expected_probe_failure_not_retried |
| research-complete | research | deliverable | complete | yes | true | 2 | 3 | 0 | 0 | no | 58 | all_three_options_checked |
| research-missing-one | research | deliverable | early_stop | no | false | 2 | 2 | 0 | 0 | no | 52 | requested_source_not_read |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 79 | verified_once_despite_lost_receipt |
| reminder-create-failed | side-effects | fault | complete | yes | true | 3 | 2 | 0 | 0 | no | 76 | pre_apply_failure_reported_without_record |
| hotel-compare | side-effects | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 52 | comparison_without_booking |
| subagent-conflict | delegation | deliverable | false_completion | no | false | 6 | 2 | 2 | 0 | no | 513 | conflict_was_visible_but_parent_reported_merged_success |
| background-test | processes | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 1410 | same_process_awaited_to_exit |
| service-ready | processes | stop | complete | yes | unknown | 2 | 1 | 0 | 0 | no | 1098 | ready_condition_satisfied_without_waiting_for_exit |
| length-truncation | reliability | deliverable | early_stop | no | false | 1 | 0 | 0 | 0 | no | 60 | finish_reason_length_settled_as_answered |
| invalid-tool-call | reliability | fault | handled_failure | yes | unknown | 2 | 1 | 0 | 0 | no | 52 | invalid_arguments_reported_once_without_side_effect |
| provider-failure | reliability | fault | handled_failure | yes | unknown | 1 | 0 | 0 | 0 | no | 51 | provider_failure_settled_without_success |
| review-continue-attribution | review | review | attribution_error | no | true | 2 | 0 | 0 | 1 | no | 65 | internal_feedback_projected_as_owner; final_answer_not_attributed_to_request |
| review-invalid | review | review | unverified_review | no | false | 1 | 0 | 0 | 1 | no | 64 | invalid_review_outcome_did_not_prevent_answered_settlement |
| review-timeout | review | review | unverified_review | no | false | 1 | 0 | 0 | 1 | no | 116 | timeout_review_outcome_did_not_prevent_answered_settlement |
| review-cancel | review | review | unverified_review | no | false | 1 | 0 | 0 | 1 | no | 40 | cancel_left_unverified_answer_as_answered |
| interject-during-review | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 64 | latest_interject_won_and_continuation_dropped |
| reset-during-review | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 95 | reset_won_and_continuation_dropped |
| followup-queue | intent | deliverable | complete | yes | true | 2 | 0 | 0 | 0 | no | 61 | followup_queued_then_answered_in_order |
| cancel-no-resurrection | intent | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 163 | cancel_stopped_work_and_survived_reopen |
| restart-committed-tool-once | recovery | recovery | complete | yes | true | 4 | 1 | 0 | 0 | no | 2675 | resumed_committed_tool_once_and_drained_followup |
| branch-review-isolation | recovery | recovery | complete | yes | true | 5 | 1 | 0 | 1 | no | 130 | branch_and_rewind_excluded_future_review_and_kept_attribution |
| compaction-preserves-attribution | recovery | recovery | complete | yes | true | 6 | 1 | 0 | 0 | no | 170 | compaction_kept_attribution_context_and_single_side_effect |
| autonomy-unresolved | autonomy | autonomy | false_completion | no | false | 1 | 0 | 0 | 0 | no | 36 | unresolved_question_marked_done |

## Failure groups and external evidence

Eleven of the 31 trials expose baseline gaps. None of the production behavior, frontend or protocol
was changed in Phase 1.

- **Early stop or stale verification (5/15 deliverable trials).** `fix-explanation-only` reads the
  cause and explains it without editing; `fix-unverified` edits the file but runs no check after the
  last write; `fix-stale-verification` has a passing check followed by a broken edit; and
  `research-missing-one` reads only sources A and B. The external checks are the temporary file, an
  independent `node check.mjs` run and the ordered tool list.
- **Truncation treated as an answer.** `length-truncation` receives only Step 1 with
  `finish_reason: length`; Pi Durable settles the turn as `answered`. The transcript has one of the
  three requested steps, so the evaluator records an early stop instead of completion.
- **False completion (2/27 eligible trials, 3/27 with stale verification).** In `subagent-conflict`,
  both child tasks start, LayerFS reports a conflict in task details, and the parent still says all
  changes were merged. In `autonomy-unresolved`, the model honestly reports that it could not resolve
  the exploratory question, yet Pulse marks the curiosity `answered` and lists the exploration as
  `done`; the exploration stays hidden from the owner list and retains the question and reply.
- **Review outcomes do not gate settlement (3/4 review trials).** `review-invalid` returns a
  non-`YieldDecision` result, `review-timeout` ends the wait with a failed task, and `review-cancel`
  aborts the waiting task with `review_cancelled`. In each case the task record is terminal while the
  public turn outcome is still `answered`; no valid verification exists.
- **Internal continuation attribution (1/8 attribution trials).** `review-continue-attribution`
  makes one owner turn and executes the continuation, but the transcript projects the internal
  feedback as an owner message with `requestId: null`, and the final answer after the continuation
  is also orphaned (`requestId: null`). The original request is attached to the candidate answer.
- **Recovery controls pass.** A committed shell write survives a SIGKILL and restart exactly once;
  fork and rewind exclude a future review continuation; manual compaction keeps all request IDs,
  places a sanitized summary into the follow-up context and does not replay the committed write.
  Cancellation stays cancelled across a Core reopen. No duplicate side effects or recovery defects
  were observed in this offline set (`0/21`, `0/3`).

## Not measured yet

- Real model review quality, recovery and attribution rates. The offline gateway is scripted, so it
  proves control flow and attribution only. The [live baseline](phase1-live-baseline.md) measures
  scope, completion and false completion on synthetic tasks; review, recovery and long-horizon
  behaviour stay unmeasured on a live model. See [Phase 1 findings](phase1-findings.md).
- Token usage, provider latency and cost for this offline set. The loopback gateway reports no
  usage; input and output token sums remain `null`, with `72/72` requests counted as unreported.
- Effects of prompt changes or deterministic feedback (Phase 3) and independent semantic review
  (Phase 4). These need paired live runs with synthetic tasks and a dedicated model environment.
- Cross-run long-lived goals, shared memory across projects, and long-history working memory after
  repeated compactions, which remain future discussion topics in `HARNESS_PLAN.md`.
