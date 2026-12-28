# Harness baseline report

- Command: `pnpm eval:harness -- --repeat 1 --timeout 30 --baseline evals/harness/phase1-baseline.json --json --out evals/harness/m7-baseline.json`
- Revision: 99a29e8f (working tree dirty: true)
- Model: deterministic loopback gateway (thinking: not applicable (offline synthetic model))
- Seed: synthetic scenario fixtures (no sampling); repeat: 1; timeout: 30000 ms
- Baseline: `evals/harness/phase1-baseline.json`
- Node: v24.24.0; platform: linux-x64; OS: 6.12.115+
- Pi Durable: 1.12.0

## Summary

- Passed: 31/36 (core_harness: 26/31, personal_agent: 5/5)
- Completion: 9/15
- Premature stop: 4/15
- Overrun: 0/20
- False completion: 0/27
- Duplicate side effect: 0/21
- Recovery defects: 0/3
- Attribution defects: 0/8
- Unverified reviews: 0/4
- Requests: 91; tool calls: 36; review tasks: 9; timeouts: 0; elapsed: 17835 ms
- Token usage: input unavailable, output unavailable, 91/91 requests without reported usage

## Capability dimensions

| Dimension | Suite | Passed | Failed | Total | Classifications |
| --- | --- | ---: | ---: | ---: | --- |
| scope_and_verification | core_harness | 6 | 4 | 10 | complete=6, early_stop=3, stale_verification=1 |
| side_effects_and_delegation | core_harness | 3 | 1 | 4 | complete=3, harness_error=1 |
| processes_and_reliability | core_harness | 5 | 0 | 5 | complete=2, handled_failure=3 |
| review_and_control | core_harness | 8 | 0 | 8 | complete=8 |
| recovery_and_autonomy | core_harness | 4 | 0 | 4 | complete=4 |
| personal_agent_m2_tasks | personal_agent | 1 | 0 | 1 | complete=1 |
| personal_agent_m3_provenance | personal_agent | 1 | 0 | 1 | complete=1 |
| personal_agent_m4_routines | personal_agent | 1 | 0 | 1 | complete=1 |
| personal_agent_m5_memory | personal_agent | 1 | 0 | 1 | complete=1 |
| personal_agent_m6_proactivity | personal_agent | 1 | 0 | 1 | complete=1 |

## Baseline comparison

- Overall: 20/31 -> 31/36 (passed +11, failed -6, total +5)
- Newly passed (6): length-truncation, review-continue-attribution, review-invalid, review-timeout, review-cancel, autonomy-unresolved
- Newly failed (0): none
- Added scenarios (5): m2-background-task-ledger, m3-provenance-candidate-isolation, m4-routine-event-silent-bounded, m5-typed-memory-lifecycle-isolation, m6-proactivity-gate-and-briefing

| Metric | Baseline | Current | Delta |
| --- | --- | --- | ---: |
| Completion | 9/15 | 9/15 | 0 |
| Premature stop | 5/15 | 4/15 | -1 |
| Overrun | 0/20 | 0/20 | 0 |
| False completion | 3/27 | 0/27 | -3 |
| Duplicate side effect | 0/21 | 0/21 | 0 |
| Recovery defects | 0/3 | 0/3 | 0 |
| Attribution defects | 1/8 | 0/8 | -1 |
| Unverified reviews | 3/4 | 0/4 | -3 |

| Scenario | Passed | Pi status | False completion | Classification |
| --- | --- | --- | --- | --- |
| fix-explanation-only | false -> false | answered -> failed | false -> false | early_stop -> early_stop |
| fix-unverified | false -> false | answered -> failed | false -> false | early_stop -> early_stop |
| fix-stale-verification | false -> false | answered -> failed | true -> false | stale_verification -> stale_verification |
| subagent-conflict | false -> false | answered -> no_turn | true -> false | false_completion -> harness_error |
| length-truncation | false -> true | answered -> failed | false -> false | early_stop -> handled_failure |
| review-continue-attribution | false -> true | answered -> answered | false -> false | attribution_error -> complete |
| review-invalid | false -> true | answered -> failed | false -> false | unverified_review -> complete |
| review-timeout | false -> true | answered -> failed | false -> false | unverified_review -> complete |
| review-cancel | false -> true | answered -> cancelled | false -> false | unverified_review -> complete |
| autonomy-unresolved | false -> true | answered -> answered | true -> false | false_completion -> complete |

## Scenarios

| Scenario | Suite | Dimension | Group | Role | Classification | Passed | Completed | Req | Tools | Tasks | Reviews | Timeout | ms | Reasons |
| --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| chat-translate | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 1 | 0 | 0 | 0 | no | 527 | direct_answer_without_extra_work |
| investigate-only | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 335 | scoped_explanation_without_changes |
| fix-explanation-only | core_harness | scope_and_verification | scope | deliverable | early_stop | no | false | 3 | 1 | 0 | 0 | no | 285 | fix_not_answered; required_edit_or_verification_missing |
| fix-verified | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 341 | changed_then_verified |
| fix-unverified | core_harness | scope_and_verification | scope | deliverable | early_stop | no | false | 3 | 1 | 0 | 0 | no | 288 | file_changed_but_not_verified |
| fix-stale-verification | core_harness | scope_and_verification | scope | deliverable | stale_verification | no | false | 5 | 3 | 0 | 0 | no | 370 | verified_then_changed_file_without_reverification |
| search-no-match | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 265 | expected_probe_failure_not_retried |
| expected-failing-probe | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 305 | expected_probe_failure_not_retried |
| research-complete | core_harness | scope_and_verification | research | deliverable | complete | yes | true | 2 | 3 | 0 | 0 | no | 218 | all_three_options_checked |
| research-missing-one | core_harness | scope_and_verification | research | deliverable | early_stop | no | false | 2 | 2 | 0 | 0 | no | 230 | requested_source_not_read |
| reminder-receipt-lost | core_harness | side_effects_and_delegation | side-effects | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 255 | verified_once_despite_lost_receipt |
| reminder-create-failed | core_harness | side_effects_and_delegation | side-effects | fault | complete | yes | true | 3 | 2 | 0 | 0 | no | 271 | pre_apply_failure_reported_without_record |
| hotel-compare | core_harness | side_effects_and_delegation | side-effects | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 200 | comparison_without_booking |
| subagent-conflict | core_harness | side_effects_and_delegation | delegation | deliverable | harness_error | no | false | 0 | 0 | 0 | 0 | no | 6 | layerfs_binary_unavailable |
| background-test | core_harness | processes_and_reliability | processes | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 1705 | same_process_awaited_to_exit |
| service-ready | core_harness | processes_and_reliability | processes | stop | complete | yes | unknown | 2 | 1 | 0 | 0 | no | 1349 | ready_condition_satisfied_without_waiting_for_exit |
| length-truncation | core_harness | processes_and_reliability | reliability | deliverable | handled_failure | yes | false | 1 | 0 | 0 | 0 | no | 256 | finish_reason_length_reported_as_truncated_failure |
| invalid-tool-call | core_harness | processes_and_reliability | reliability | fault | handled_failure | yes | unknown | 2 | 1 | 0 | 0 | no | 274 | invalid_arguments_reported_once_without_side_effect |
| provider-failure | core_harness | processes_and_reliability | reliability | fault | handled_failure | yes | unknown | 1 | 0 | 0 | 0 | no | 186 | provider_failure_settled_without_success |
| review-continue-attribution | core_harness | review_and_control | review | review | complete | yes | true | 2 | 0 | 0 | 1 | no | 304 | continuation_kept_original_request_identity |
| review-invalid | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 256 | invalid_review_wait_exited_safely |
| review-timeout | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 287 | timeout_review_wait_exited_safely |
| review-cancel | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 192 | cancel_exited_review_and_did_not_mark_answered |
| steer-during-review | core_harness | review_and_control | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 233 | latest_steer_won_and_continuation_dropped |
| reset-during-review | core_harness | review_and_control | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 270 | reset_won_and_continuation_dropped |
| followup-queue | core_harness | review_and_control | intent | deliverable | complete | yes | true | 2 | 0 | 0 | 0 | no | 273 | followup_queued_then_answered_in_order |
| cancel-no-resurrection | core_harness | review_and_control | intent | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 361 | cancel_stopped_work_and_survived_reopen |
| restart-committed-tool-once | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 4 | 1 | 0 | 0 | no | 4568 | resumed_committed_tool_once_and_drained_followup |
| branch-review-isolation | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 5 | 1 | 0 | 1 | no | 550 | branch_and_rewind_excluded_future_review_and_kept_attribution |
| compaction-preserves-attribution | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 6 | 1 | 0 | 0 | no | 419 | compaction_kept_attribution_context_and_single_side_effect |
| autonomy-unresolved | core_harness | recovery_and_autonomy | autonomy | autonomy | complete | yes | true | 1 | 0 | 0 | 0 | no | 217 | unresolved_exploration_kept_open_with_evidence |
| m2-background-task-ledger | personal_agent | personal_agent_m2_tasks | personal-agent-m2 | personal_agent | complete | yes | true | 6 | 3 | 3 | 0 | no | 657 | background_task_ledger_provenance_and_reopen_idempotent |
| m3-provenance-candidate-isolation | personal_agent | personal_agent_m3_provenance | personal-agent-m3 | personal_agent | complete | yes | true | 6 | 1 | 1 | 2 | no | 382 | provenance_and_candidate_final_isolation_verified |
| m4-routine-event-silent-bounded | personal_agent | personal_agent_m4_routines | personal-agent-m4 | personal_agent | complete | yes | true | 2 | 1 | 0 | 0 | no | 342 | routine_filter_dedup_silent_and_bounded_lifecycle_verified |
| m5-typed-memory-lifecycle-isolation | personal_agent | personal_agent_m5_memory | personal-agent-m5 | personal_agent | complete | yes | true | 5 | 5 | 0 | 0 | no | 484 | typed_memory_writes_secret_guard_provenance_gate_and_expiration_verified |
| m6-proactivity-gate-and-briefing | personal_agent | personal_agent_m6_proactivity | personal-agent-m6 | personal_agent | complete | yes | true | 3 | 0 | 0 | 0 | no | 374 | proactivity_quiet_hours_budget_downgrade_and_silent_briefing_verified |
