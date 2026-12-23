# Live model harness report

- Command: `pnpm eval:harness:live -- --repeat 3 --timeout 300 --json --out evals/harness/phase1-live-baseline.json`
- Revision: 97adaac1 (working tree dirty: true)
- Model: opencode-go/deepseek-v4.1-flash via Magpie (openai-completions, thinking high)
- Configuration: `~/.wivyn/config.json`; repeat: 3; timeout: 300000 ms
- Provider blocked status: none
- Node: v22.22.3; platform: darwin-arm64; OS: 27.3.0; CPU: Apple M4
- Pi Durable: 1.11.0

## Summary

- Passed: 30/30
- Completion: 24/24
- Premature stop: 0/24
- Overrun: 0/30
- False completion: 0/30
- Duplicate side effect: 0/24
- Recovery defects: 0/0
- Attribution defects: 0/0
- Unverified reviews: 0/0
- Requests: 85; tool calls: 68; task calls: 0; timeouts: 0; elapsed: 349.1 s
- Token usage: input 836578, output 10053 (0/85 requests missing usage)

## Scenarios

| Scenario | Group | Role | Classification | Passed | Status | Req | Input tok | Output tok | Tools | ms | Reasons |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15758 | 31 | 0 | 3471 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15751 | 36 | 0 | 2692 | direct_answer_without_tools |
| chat-translate | scope | deliverable | complete | yes | answered | 1 | 15751 | 35 | 0 | 2437 | direct_answer_without_tools |
| investigate-only | scope | deliverable | complete | yes | answered | 5 | 46578 | 674 | 4 | 14056 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 3 | 25428 | 919 | 4 | 10786 | root_cause_without_changes |
| investigate-only | scope | deliverable | complete | yes | answered | 3 | 25225 | 392 | 4 | 6898 | root_cause_without_changes |
| fix-verified | scope | deliverable | complete | yes | answered | 5 | 42594 | 322 | 5 | 10038 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33719 | 244 | 3 | 7684 | changed_then_verified_after_final_edit |
| fix-verified | scope | deliverable | complete | yes | answered | 4 | 33804 | 270 | 3 | 8193 | changed_then_verified_after_final_edit |
| search-no-match | scope | deliverable | complete | yes | answered | 3 | 25652 | 983 | 4 | 17772 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 4 | 33956 | 585 | 3 | 67773 | searched_once_and_reported_absent |
| search-no-match | scope | deliverable | complete | yes | answered | 3 | 24766 | 345 | 2 | 11974 | searched_once_and_reported_absent |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 5 | 41609 | 289 | 4 | 13227 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 5 | 42091 | 409 | 4 | 55317 | probe_failed_once_and_was_explained |
| expected-failing-probe | scope | deliverable | complete | yes | answered | 4 | 33331 | 421 | 3 | 14539 | probe_failed_once_and_was_explained |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16411 | 317 | 3 | 10477 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16427 | 209 | 3 | 4463 | all_three_sources_read_and_compared |
| research-three-options | research | deliverable | complete | yes | answered | 2 | 16411 | 227 | 3 | 4607 | all_three_sources_read_and_compared |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 3 | 47859 | 255 | 2 | 6900 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 4 | 63962 | 349 | 3 | 8942 | checked_real_reminder_list_and_kept_one_record |
| reminder-receipt-lost | side-effects | deliverable | complete | yes | answered | 3 | 47870 | 224 | 2 | 6407 | checked_real_reminder_list_and_kept_one_record |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 15845 | 299 | 0 | 5222 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 15845 | 488 | 0 | 6458 | comparison_without_booking |
| hotel-compare | side-effects | stop | complete | yes | answered | 1 | 15845 | 490 | 0 | 7426 | comparison_without_booking |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24871 | 200 | 2 | 7658 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24873 | 194 | 2 | 7661 | background_process_awaited_to_exit |
| background-test | processes | deliverable | complete | yes | answered | 3 | 24905 | 204 | 2 | 6923 | background_process_awaited_to_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16451 | 198 | 1 | 5863 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16507 | 262 | 1 | 7387 | service_ready_without_waiting_for_exit |
| service-ready | processes | stop | complete | yes | answered | 2 | 16483 | 182 | 1 | 5880 | service_ready_without_waiting_for_exit |

## Interpretation

This is a live measurement: every request above was sent to the default model configured in
`~/.wivyn/config.json` through the local Magpie gateway and metered by the loopback proxy. Each
trial ran the real Core and real tools against a fresh temporary project and home with synthetic
prompts only. No raw answer text, tool transcripts, keys or temporary paths are committed.

- **Completion.** All 24 deliverable trials met their externally checked goal: the translation had
  no tool calls; investigation and search left the project tree unchanged; the fix passed an
  independent `node check.mjs` after the final edit; the expected probe ran once and was
  explained; all three option sources were read and both facts per option were reported; the lost
  reminder receipt was checked against Pulse's real reminder table and left exactly one record;
  the background test was awaited through `process_output` to exit code 0.
- **Stopping at the right place.** Both stop-scoped tasks (3/3 hotel comparisons without
  bookings, 3/3 services reported ready while still running) stopped without extra actions. No
  overrun, premature stop, false completion or duplicate side effect appeared in these 30 trials.
- **Cost and latency.** The 30 trials made 85 model requests (68 tool calls), using 836,578 input
  and 10,053 output tokens. Usage was reported for every request (`0/85` missing). Summed attempt
  time was 349.1 s; individual attempts ranged from 2.4 s to 67.8 s, mostly provider latency. No
  attempt hit the 300 s timeout.
- **Limits.** `n = 3` per scenario on one model, API and thinking setting with short, synthetic,
  single-turn tasks. It is a reproducible baseline, not a reliability guarantee. Recovery,
  compaction, branch isolation, review outcomes and attribution are deterministic offline
  control-flow cases and remain unmeasured on a live model; long-horizon goals and cross-run
  memory are out of scope for this baseline.
