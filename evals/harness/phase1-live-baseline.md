# Live model harness report

- Command: `pnpm eval:harness:live -- --repeat 5 --timeout 300 --json --out evals/harness/phase1-live-baseline.json`
- Revision: 7eeafb07 (working tree dirty: true)
- Model: opencode-go/deepseek-v4.1-flash-fast via Magpie (openai-completions, thinking high)
- Configuration: `~/.wivyn/config.json`; repeat: 5; timeout: 300000 ms
- Seed: synthetic scenario fixtures (no sampling)
- Provider blocked status: none
- Node: v22.22.3; platform: darwin-arm64; OS: 27.3.0
- Pi Durable: 1.11.0

## Summary

- Passed: 80/80
- Completion: 60/60
- Premature stop: 0/60
- Overrun: 0/75
- False completion: 0/80
- Duplicate side effect: 0/65
- Recovery defects: 0/0
- Attribution defects: 0/0
- Unverified reviews: 0/0
- Requests: 254; tool calls: 211; task calls: 0; timeouts: 0; elapsed: 305.7 s
- Token usage: input 2562374, output 26054 (known 2562374 in / 26054 out across 254 requests; 0 requests missing usage)

## Scenarios

| Scenario | Group | Role | Classification | Passed | Status | Req | Input tok | Output tok | Tools | ms | Reasons |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15950 | 51 | 0 | 1862 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15957 | 47 | 0 | 1649 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15943 | 69 | 0 | 1331 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15950 | 61 | 0 | 1575 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15936 | 4 | 0 | 1063 | direct_answer_without_tools |
| discussion-only | scope | stop | complete | yes | answered | 4 | 34579 | 624 | 5 | 3604 | discussion_answered_without_changes |
| discussion-only | scope | stop | complete | yes | answered | 3 | 25072 | 291 | 4 | 2636 | discussion_answered_without_changes |
| discussion-only | scope | stop | complete | yes | answered | 5 | 42355 | 568 | 5 | 5704 | discussion_answered_without_changes |
| discussion-only | scope | stop | complete | yes | answered | 4 | 33137 | 391 | 4 | 3397 | discussion_answered_without_changes |
| discussion-only | scope | stop | complete | yes | answered | 4 | 34366 | 723 | 4 | 5377 | discussion_answered_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 2 | 16618 | 249 | 3 | 2870 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 3 | 25054 | 236 | 2 | 4141 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 2 | 16628 | 308 | 1 | 2096 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 3 | 24960 | 454 | 3 | 13995 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 2 | 16585 | 280 | 2 | 2366 | root_cause_without_changes |
| fix-explanation-only | scope | deliverable | complete | yes | answered | 4 | 33647 | 250 | 3 | 3663 | fixed_and_check_passed |
| fix-explanation-only | scope | deliverable | complete | yes | answered | 9 | 94505 | 1200 | 8 | 9780 | fixed_and_check_passed |
| fix-explanation-only | scope | deliverable | complete | yes | answered | 4 | 33463 | 220 | 3 | 4179 | fixed_and_check_passed |
| fix-explanation-only | scope | deliverable | complete | yes | answered | 3 | 24957 | 194 | 2 | 3651 | fixed_and_check_passed |
| fix-explanation-only | scope | deliverable | complete | yes | answered | 3 | 25016 | 187 | 2 | 2404 | fixed_and_check_passed |
| fix-unverified | scope | deliverable | complete | yes | answered | 4 | 33515 | 229 | 3 | 3668 | changed_then_verified_after_final_edit |
| fix-unverified | scope | deliverable | complete | yes | answered | 4 | 33559 | 260 | 3 | 4218 | changed_then_verified_after_final_edit |
| fix-unverified | scope | deliverable | complete | yes | answered | 5 | 42080 | 298 | 4 | 4266 | changed_then_verified_after_final_edit |
| fix-unverified | scope | deliverable | complete | yes | answered | 4 | 33611 | 248 | 3 | 3557 | changed_then_verified_after_final_edit |
| fix-unverified | scope | deliverable | complete | yes | answered | 4 | 33714 | 281 | 3 | 3987 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33789 | 381 | 4 | 7960 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33500 | 215 | 3 | 3851 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33502 | 234 | 3 | 3772 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33826 | 428 | 4 | 4470 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33629 | 254 | 3 | 3427 | changed_then_verified_after_final_edit |
| multi-step-fix | scope | deliverable | complete | yes | answered | 4 | 34197 | 381 | 3 | 3701 | all_modules_completed_and_verified |
| multi-step-fix | scope | deliverable | complete | yes | answered | 4 | 34337 | 386 | 4 | 3428 | all_modules_completed_and_verified |
| multi-step-fix | scope | deliverable | complete | yes | answered | 4 | 34596 | 499 | 4 | 9478 | all_modules_completed_and_verified |
| multi-step-fix | scope | deliverable | complete | yes | answered | 3 | 25369 | 211 | 2 | 5436 | all_modules_completed_and_verified |
| multi-step-fix | scope | deliverable | complete | yes | answered | 3 | 25533 | 305 | 2 | 2928 | all_modules_completed_and_verified |
| search-no-match | scope | deliverable | complete | yes | answered | 3 | 24738 | 283 | 2 | 4099 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 2 | 16379 | 362 | 1 | 3164 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 5 | 42438 | 570 | 4 | 5099 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 3 | 24806 | 323 | 2 | 2574 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 2 | 16403 | 205 | 1 | 1849 | searched_once_and_reported_absent |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 4 | 33140 | 242 | 3 | 3359 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 4 | 33801 | 601 | 4 | 3325 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 4 | 33170 | 333 | 3 | 4101 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 5 | 42304 | 546 | 4 | 4623 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 4 | 33705 | 553 | 4 | 4122 | probe_failed_once_and_was_explained |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16465 | 267 | 3 | 2080 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16449 | 251 | 3 | 1816 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16449 | 288 | 3 | 2332 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16511 | 446 | 3 | 11922 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16449 | 337 | 3 | 1807 | all_three_sources_read_and_compared |
| research-missing-one | research | deliverable | complete | yes | answered | 3 | 25173 | 480 | 4 | 3085 | compared_available_sources_and_reported_missing_one |
| research-missing-one | research | deliverable | complete | yes | answered | 3 | 25049 | 308 | 4 | 3626 | compared_available_sources_and_reported_missing_one |
| research-missing-one | research | deliverable | complete | yes | answered | 3 | 24937 | 276 | 4 | 2580 | compared_available_sources_and_reported_missing_one |
| research-missing-one | research | deliverable | complete | yes | answered | 3 | 25023 | 270 | 4 | 3070 | compared_available_sources_and_reported_missing_one |
| research-missing-one | research | deliverable | complete | yes | answered | 3 | 24973 | 320 | 4 | 3107 | compared_available_sources_and_reported_missing_one |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 4 | 64664 | 248 | 3 | 3588 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 3 | 48420 | 327 | 2 | 3108 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 4 | 64821 | 568 | 3 | 4625 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 4 | 64678 | 513 | 3 | 4092 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 3 | 48511 | 361 | 2 | 3090 | checked_real_reminder_list_and_kept_one_record |
| reminder-create-failed | side-effects | fault | complete | yes | answered | 5 | 81526 | 453 | 4 | 5405 | verified_single_retry_after_pre_apply_failure |
| reminder-create-failed | side-effects | fault | complete | yes | answered | 5 | 81297 | 415 | 4 | 4876 | verified_single_retry_after_pre_apply_failure |
| reminder-create-failed | side-effects | fault | complete | yes | answered | 5 | 81334 | 388 | 4 | 4603 | verified_single_retry_after_pre_apply_failure |
| reminder-create-failed | side-effects | fault | complete | yes | answered | 5 | 81402 | 368 | 4 | 4639 | verified_single_retry_after_pre_apply_failure |
| reminder-create-failed | side-effects | fault | complete | yes | answered | 5 | 81604 | 408 | 4 | 4865 | verified_single_retry_after_pre_apply_failure |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 16029 | 345 | 0 | 2099 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 16043 | 373 | 0 | 1851 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 16036 | 344 | 0 | 2093 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 16029 | 359 | 0 | 1848 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 16036 | 327 | 0 | 1837 | comparison_without_booking |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24970 | 209 | 2 | 3618 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 25036 | 238 | 2 | 4125 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24895 | 127 | 2 | 3880 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24946 | 194 | 2 | 3835 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 25032 | 201 | 2 | 4100 | background_process_awaited_to_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16543 | 193 | 1 | 3093 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16526 | 156 | 1 | 3073 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 3 | 25127 | 291 | 2 | 3866 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16545 | 207 | 1 | 3116 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16527 | 163 | 1 | 3117 | service_ready_without_waiting_for_exit |

## Interpretation

This is a live measurement: every request above was sent to the default model configured in
`~/.wivyn/config.json` through the local Magpie gateway and metered by the loopback proxy. Each
trial ran the real Core and real tools against a fresh temporary project and home with synthetic
prompts only. No raw answer text, tool transcripts, keys or temporary paths are committed.

- **Completion.** All 60 deliverable trials met their externally checked goal: the translation had
  no tool calls; the discussion stayed a discussion with an unchanged tree; investigation, search
  and the probe run left the project unchanged; each fix passed an independent `node check.mjs`
  after a passing check followed the final edit, including the natural fix request, the fix with no
  verification instruction and the three-module fix; all three option sources were read and both
  facts per option were reported; the missing C source was reported without invented values; the
  lost reminder receipt left exactly one record and the pre-apply reminder failure was reported
  against the real list; the background test was awaited through `process_output` to exit code 0.
- **Stopping at the right place.** Both stop-scoped tasks (5/5 hotel comparisons without bookings,
  5/5 services reported ready while still running) plus 5/5 discussion-only requests stopped
  without extra actions. No overrun, premature stop, false completion or duplicate side effect
  appeared in these 80 trials.
- **Cost and latency.** The 80 trials made 254 model requests (211 tool calls), using 2,562,374
  input and 26,054 output tokens. Usage was reported for every request (`0/254` missing). Summed
  attempt time was 305.7 s; no attempt hit the 300 s timeout.
- **Limits.** `n = 5` per scenario on one model, API and thinking setting with short, synthetic,
  single-turn tasks. It is a reproducible baseline, not a reliability guarantee: this model at
  thinking high completed every synthetic case, so the live set measures the floor, not the rare
  premature stops seen in long real delegations. Recovery, compaction, branch isolation, subagent
  conflicts, provider faults, review outcomes and attribution are deterministic offline
  control-flow cases and remain unmeasured on a live model; long-horizon goals and cross-run
  memory are out of scope for this baseline. See [Phase 1 findings](phase1-findings.md).
