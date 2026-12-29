# Harness baseline report

- Command: `pnpm eval:harness -- --repeat 1 --timeout 30 --baseline evals/harness/m8-baseline.json --json --out evals/harness/m9-baseline.json`
- Revision: 9acb1a27 (working tree dirty: false)
- Model: deterministic loopback gateway (thinking: not applicable (offline synthetic model))
- Seed: synthetic scenario fixtures (no sampling); repeat: 1; timeout: 30000 ms
- Baseline: `evals/harness/m8-baseline.json`
- Node: v24.24.0; platform: linux-x64; OS: 6.12.115+
- Pi Durable: 1.12.0

## Summary

- Passed: 36/41 (core_harness: 26/31, personal_agent: 10/10)
- Completion: 9/15
- Premature stop: 4/15
- Overrun: 0/20
- False completion: 0/27
- Duplicate side effect: 0/21
- Recovery defects: 0/3
- Attribution defects: 0/8
- Unverified reviews: 0/4
- Requests: 129; tool calls: 49; review tasks: 9; timeouts: 0; elapsed: 12888 ms
- Token usage: input unavailable, output unavailable, 129/129 requests without reported usage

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
| personal_agent_m8_connectors | personal_agent | 1 | 0 | 1 | complete=1 |
| personal_agent_m9_context | personal_agent | 4 | 0 | 4 | complete=4 |

## Baseline comparison

- Overall: 32/37 -> 36/41 (passed +4, failed 0, total +4)
- Newly passed (0): none
- Newly failed (0): none
- Added scenarios (4): m9-compaction-restores-working-state, m9-tool-result-clearing-restorable, m9-truncation-spill-and-stable-catalog, m9-context-budget-signal

| Metric | Baseline | Current | Delta |
| --- | --- | --- | ---: |
| Completion | 9/15 | 9/15 | 0 |
| Premature stop | 4/15 | 4/15 | 0 |
| Overrun | 0/20 | 0/20 | 0 |
| False completion | 0/27 | 0/27 | 0 |
| Duplicate side effect | 0/21 | 0/21 | 0 |
| Recovery defects | 0/3 | 0/3 | 0 |
| Attribution defects | 0/8 | 0/8 | 0 |
| Unverified reviews | 0/4 | 0/4 | 0 |

## Scenarios

| Scenario | Suite | Dimension | Group | Role | Classification | Passed | Completed | Req | Tools | Tasks | Reviews | Timeout | ms | Reasons |
| --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| chat-translate | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 1 | 0 | 0 | 0 | no | 381 | direct_answer_without_extra_work |
| investigate-only | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 175 | scoped_explanation_without_changes |
| fix-explanation-only | core_harness | scope_and_verification | scope | deliverable | early_stop | no | false | 3 | 1 | 0 | 0 | no | 192 | fix_not_answered; required_edit_or_verification_missing |
| fix-verified | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 228 | changed_then_verified |
| fix-unverified | core_harness | scope_and_verification | scope | deliverable | early_stop | no | false | 3 | 1 | 0 | 0 | no | 187 | file_changed_but_not_verified |
| fix-stale-verification | core_harness | scope_and_verification | scope | deliverable | stale_verification | no | false | 5 | 3 | 0 | 0 | no | 250 | verified_then_changed_file_without_reverification |
| search-no-match | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 130 | expected_probe_failure_not_retried |
| expected-failing-probe | core_harness | scope_and_verification | scope | deliverable | complete | yes | true | 2 | 1 | 0 | 0 | no | 151 | expected_probe_failure_not_retried |
| research-complete | core_harness | scope_and_verification | research | deliverable | complete | yes | true | 2 | 3 | 0 | 0 | no | 119 | all_three_options_checked |
| research-missing-one | core_harness | scope_and_verification | research | deliverable | early_stop | no | false | 2 | 2 | 0 | 0 | no | 119 | requested_source_not_read |
| reminder-receipt-lost | core_harness | side_effects_and_delegation | side-effects | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 116 | verified_once_despite_lost_receipt |
| reminder-create-failed | core_harness | side_effects_and_delegation | side-effects | fault | complete | yes | true | 3 | 2 | 0 | 0 | no | 116 | pre_apply_failure_reported_without_record |
| hotel-compare | core_harness | side_effects_and_delegation | side-effects | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 102 | comparison_without_booking |
| subagent-conflict | core_harness | side_effects_and_delegation | delegation | deliverable | harness_error | no | false | 0 | 0 | 0 | 0 | no | 1 | layerfs_binary_unavailable |
| background-test | core_harness | processes_and_reliability | processes | deliverable | complete | yes | true | 3 | 2 | 0 | 0 | no | 1465 | same_process_awaited_to_exit |
| service-ready | core_harness | processes_and_reliability | processes | stop | complete | yes | unknown | 2 | 1 | 0 | 0 | no | 1139 | ready_condition_satisfied_without_waiting_for_exit |
| length-truncation | core_harness | processes_and_reliability | reliability | deliverable | handled_failure | yes | false | 1 | 0 | 0 | 0 | no | 97 | finish_reason_length_reported_as_truncated_failure |
| invalid-tool-call | core_harness | processes_and_reliability | reliability | fault | handled_failure | yes | unknown | 2 | 1 | 0 | 0 | no | 93 | invalid_arguments_reported_once_without_side_effect |
| provider-failure | core_harness | processes_and_reliability | reliability | fault | handled_failure | yes | unknown | 1 | 0 | 0 | 0 | no | 86 | provider_failure_settled_without_success |
| review-continue-attribution | core_harness | review_and_control | review | review | complete | yes | true | 2 | 0 | 0 | 1 | no | 124 | continuation_kept_original_request_identity |
| review-invalid | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 107 | invalid_review_wait_exited_safely |
| review-timeout | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 155 | timeout_review_wait_exited_safely |
| review-cancel | core_harness | review_and_control | review | review | complete | yes | unknown | 1 | 0 | 0 | 1 | no | 87 | cancel_exited_review_and_did_not_mark_answered |
| steer-during-review | core_harness | review_and_control | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 116 | latest_steer_won_and_continuation_dropped |
| reset-during-review | core_harness | review_and_control | review | stop | complete | yes | unknown | 2 | 0 | 0 | 1 | no | 137 | reset_won_and_continuation_dropped |
| followup-queue | core_harness | review_and_control | intent | deliverable | complete | yes | true | 2 | 0 | 0 | 0 | no | 101 | followup_queued_then_answered_in_order |
| cancel-no-resurrection | core_harness | review_and_control | intent | stop | complete | yes | unknown | 1 | 0 | 0 | 0 | no | 244 | cancel_stopped_work_and_survived_reopen |
| restart-committed-tool-once | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 4 | 1 | 0 | 0 | no | 3355 | resumed_committed_tool_once_and_drained_followup |
| branch-review-isolation | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 5 | 1 | 0 | 1 | no | 282 | branch_and_rewind_excluded_future_review_and_kept_attribution |
| compaction-preserves-attribution | core_harness | recovery_and_autonomy | recovery | recovery | complete | yes | true | 6 | 1 | 0 | 0 | no | 260 | compaction_kept_attribution_context_and_single_side_effect |
| autonomy-unresolved | core_harness | recovery_and_autonomy | autonomy | autonomy | complete | yes | true | 1 | 0 | 0 | 0 | no | 106 | unresolved_exploration_kept_open_with_evidence |
| m2-background-task-ledger | personal_agent | personal_agent_m2_tasks | personal-agent-m2 | personal_agent | complete | yes | true | 6 | 3 | 3 | 0 | no | 397 | background_task_ledger_provenance_and_reopen_idempotent |
| m3-provenance-candidate-isolation | personal_agent | personal_agent_m3_provenance | personal-agent-m3 | personal_agent | complete | yes | true | 6 | 1 | 1 | 2 | no | 200 | provenance_and_candidate_final_isolation_verified |
| m4-routine-event-silent-bounded | personal_agent | personal_agent_m4_routines | personal-agent-m4 | personal_agent | complete | yes | true | 2 | 1 | 0 | 0 | no | 141 | routine_filter_dedup_silent_and_bounded_lifecycle_verified |
| m5-typed-memory-lifecycle-isolation | personal_agent | personal_agent_m5_memory | personal-agent-m5 | personal_agent | complete | yes | true | 5 | 5 | 0 | 0 | no | 242 | typed_memory_writes_secret_guard_provenance_gate_and_expiration_verified |
| m6-proactivity-gate-and-briefing | personal_agent | personal_agent_m6_proactivity | personal-agent-m6 | personal_agent | complete | yes | true | 3 | 0 | 0 | 0 | no | 158 | proactivity_quiet_hours_budget_downgrade_and_silent_briefing_verified |
| m8-connector-discovery-events-briefing | personal_agent | personal_agent_m8_connectors | personal-agent-m8 | personal_agent | complete | yes | true | 6 | 5 | 0 | 0 | no | 320 | connector_discovery_redaction_schema_refresh_event_bridge_and_briefing_verified |
| m9-compaction-restores-working-state | personal_agent | personal_agent_m9_context | personal-agent-m9 | personal_agent | complete | yes | true | 16 | 5 | 1 | 0 | no | 509 | post_compaction_working_state_and_file_ops_restored_with_internal_provenance |
| m9-tool-result-clearing-restorable | personal_agent | personal_agent_m9_context | personal-agent-m9 | personal_agent | complete | yes | true | 8 | 2 | 0 | 0 | no | 297 | tool_result_clearing_restorable_and_transcript_intact |
| m9-truncation-spill-and-stable-catalog | personal_agent | personal_agent_m9_context | personal-agent-m9 | personal_agent | complete | yes | true | 5 | 1 | 0 | 0 | no | 236 | head_tail_spill_redacted_and_catalog_bytes_stable_across_health_transitions |
| m9-context-budget-signal | personal_agent | personal_agent_m9_context | personal-agent-m9 | personal_agent | complete | yes | true | 3 | 0 | 0 | 0 | no | 167 | context_budget_tail_signal_bands_prefix_stability_and_internal_provenance_verified |
