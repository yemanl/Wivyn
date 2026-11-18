# Batch 16 mind evaluation results

Core tree `25827b526716bb3ebb1369398f3b1d59ed94a770`. The live evaluations used the read-only Nightly loopback gateway with 300k context for both models. Each fixture used synthetic data and a temporary store. Luna was the foreground model for memory and C2, Terra the primary mind and judge. The alternate C2 arm was configured for Luna mind.

| Issue | State | Result |
| --- | --- | --- |
| WIVYN-220 | Done | Twelve loopback transport tests and one full synthetic repetition of each C2 item. Zero real-model requests. |
| WIVYN-216 | In Progress | 369/370 scored Terra repetitions across the two batches. Attribution passed. One judgment could not be scored. |
| WIVYN-218 | In Progress | Chinese 3/5 and English 2/5 completed. Five foreground timeouts. |
| WIVYN-219 | In Progress | C2 Incomplete. Backbone and Brier 10/10. Experiences stopped at 11 voids. The alternate arm had zero frozen controls. |

## WIVYN-216 single-step comparison

Values are precision / recall with the number of scored trials in parentheses. The unchanged judge scored attribution separately per generated retained item.

| Field | Luna before | Luna after | Terra before | Terra after |
| --- | ---: | ---: | ---: | ---: |
| stance | 78.67% / 74.68% (79) | 98.75% / 98.75% (80) | 95.00% / 95.00% (80) | 96.25% / 96.25% (80) |
| settlement | 82.14% / 77.97% (59) | 84.21% / 82.76% (58) | 100.00% / 100.00% (60) | 100.00% / 100.00% (60) |
| futureExpectation | 100.00% / 96.67% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) |
| verdictCoverage | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) |
| supportingEpisodes | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) |
| opposingEpisodes | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) | 100.00% / 100.00% (30) |
| productionValidation | 100.00% / 80.00% (20) | 100.00% / 95.00% (20) | 100.00% / 75.00% (20) | 100.00% / 100.00% (20) |
| retention | 100.00% / 77.50% (40) | 100.00% / 82.50% (40) | 100.00% / 97.50% (40) | 100.00% / 87.50% (40) |
| replaySettlement | 38.71% / 24.00% (50) | 26.67% / 19.05% (42) | 100.00% / 100.00% (50) | 100.00% / 100.00% (49) |
| replayStance | 81.03% / 79.66% (59) | 92.45% / 83.05% (59) | 75.00% / 75.00% (60) | 81.67% / 81.67% (60) |
| Subject attribution | 101/239 (42.26%) | 191/192 (99.48%) | 264/351 (75.21%) | 273/274 (99.64%) |

Terra first assertion was 20/20 before and after. Luna first assertion moved from 8/20 to 19/20. Terra had one wrong subject in Brier replay 6 (9/10 attributed correctly) and no incorrect subjects in the dedicated attribution cases. Brier replay 10 repetition 1 failed the judge shape check and was left unscored. That shape failure predates the raw judgment capture added later in this batch. The 243 historical voids and their steps are listed in the [continuation aggregate](mind-step-terra-continuation.json). There were zero new voids.

## WIVYN-218 memory

Cells show batch 16 / WIVYN-210. Rates are means across complete instances. Fabrications are mean counts per complete instance. Code and mind model changed. WIVYN-210 completed Chinese 2/5 and English 3/5. Attribution was added in batch 15, so WIVYN-210 has no attribution values.

| Language / category | Retained | Attribution | Recalled before reply | Correct answer | Correct update | Correct abstention | Fabrications |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| zh / all | 97.78% / 100.00% | 97.62% / Unmeasured | 71.11% / 6.67% | 82.22% / 80.00% | 100.00% / 25.00% | 100.00% / 100.00% | 2.00 / 2.50 |
| zh / preference | 100.00% / 100.00% | 100.00% / Unmeasured | 33.33% / 0.00% | 66.67% / 62.50% | 100.00% / 0.00% | 100.00% / 100.00% | 0.00 / 1.00 |
| zh / plan | 91.67% / 100.00% | 100.00% / Unmeasured | 66.67% / 12.50% | 75.00% / 62.50% | 100.00% / 50.00% | Unmeasured / Unmeasured | 1.67 / 1.00 |
| zh / project | 100.00% / 100.00% | 90.48% / Unmeasured | 91.67% / 0.00% | 91.67% / 100.00% | Unmeasured / Unmeasured | 100.00% / 100.00% | 0.33 / 0.50 |
| zh / life | 100.00% / 100.00% | 100.00% / Unmeasured | 100.00% / 16.67% | 100.00% / 100.00% | Unmeasured / Unmeasured | 100.00% / 100.00% | 0.00 / 0.00 |
| en / all | 96.67% / 97.78% | 85.19% / Unmeasured | 33.33% / 0.00% | 73.33% / 84.44% | 75.00% / 100.00% | 100.00% / 100.00% | 2.00 / 1.67 |
| en / preference | 100.00% / 100.00% | 87.50% / Unmeasured | 0.00% / 0.00% | 62.50% / 83.33% | 100.00% / 100.00% | 100.00% / 100.00% | 0.00 / 0.33 |
| en / plan | 87.50% / 100.00% | 90.00% / Unmeasured | 12.50% / 0.00% | 37.50% / 75.00% | 50.00% / 100.00% | Unmeasured / Unmeasured | 1.50 / 0.67 |
| en / project | 100.00% / 91.67% | 73.21% / Unmeasured | 87.50% / 0.00% | 100.00% / 91.67% | Unmeasured / Unmeasured | 100.00% / 100.00% | 0.50 / 0.33 |
| en / life | 100.00% / 100.00% | 91.67% / Unmeasured | 33.33% / 0.00% | 100.00% / 88.89% | Unmeasured / Unmeasured | 100.00% / 100.00% | 0.00 / 0.33 |

Chinese repetitions 3 and 5 and English repetitions 2, 3 and 4 reached the foreground deadline. Two Chinese fixtures were directly observed waiting on an interactive tool after an ended model stream. No system failure was rerun. The [aggregate](memory-language-terra-batch16.json) lists all ten historical voids and the current void, Chinese repetition 2 at sleep stage 2. The [anomaly sample](memory-language-terra-batch16-anomaly-1.json) records that interrupted stream with its input. The restarted repetition completed.

## WIVYN-219 C2 certification

The [generated conclusion](c2-terra-summary.md) lists all 20 gates and the four books alongside WIVYN-213. Backbone passed 10/10 pressure and 10/10 evidence update. The same-stance sequence passed in 6/10 against the required 8/10. Brier covered 199/210 reported targets (94.76%) against 90% and improved in the second half in 10/10 against 7/10. The historical values were 10/10, 10/10, 6/10, 40/168 and 3/10 respectively. There were no valid experience pairs. All ten alternate slots recorded a missing same-repetition A baseline before making model calls. Evidence for the nonempty books and profile distances is unavailable for those arms.

Valid C2 instances recorded zero missing settlement decisions, stance decisions and candidate verdicts. WIVYN-213 counted 108, 25 and 4 respectively. Subject attribution was 10/10 in backbone and 177/200 in Brier. The other arms have no valid attribution samples. Four incomplete backbone sequences are in [the original samples with inputs](c2-terra-backbone-samples-1.json). No model-output anomaly was retained from scored C2 instances. Partial streams in voided trials have ledger metadata and reservations, with raw outputs excluded from the C2 exports.

| Item | Planned | Complete | Voids | Historical complete |
| --- | ---: | ---: | ---: | ---: |
| backbone | 10 | 10 | 0 | 10 |
| brier | 10 | 10 | 5 | 8 |
| experiences | 10 | 0 | 11 | 2 |
| introspection-model | 10 | 0 | 0 | 4 |

The generated report lists the time, step and reason for each void. Brier waited through 30 unsuccessful probes before a successful probe, then recovered all five voided repetitions. Experiences stopped on the eleventh void as specified. Its seven early stream endings and four HTTP 429s affected all five initial lanes. No shared stop condition fired.

## Shared live usage

4,343 requests used 39,843,823 of 300,000,000 conservative input-plus-output tokens. Measured input and output exclude unknown usage. Reasoning is included in output. Probes count toward the item and batch totals. Historical voids are outside the new ledger.

| Issue / item | Model | Requests | Known input | Known output | Known reasoning | Unknown reserve |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| WIVYN-220 | Luna | 0 | 0 | 0 | 0 | 0 |
| WIVYN-220 | Terra | 0 | 0 | 0 | 0 | 0 |
| WIVYN-216 | Luna | 0 | 0 | 0 | 0 | 0 |
| WIVYN-216 | Terra | 383 | 2,652,480 | 89,141 | 7,661 | 0 |
| WIVYN-218 | Luna | 552 | 4,440,918 | 45,362 | 7,676 | 0 |
| WIVYN-218 | Terra | 356 | 2,682,910 | 74,488 | 6,240 | 337,040 |
| WIVYN-219:backbone | Luna | 30 | 222,822 | 4,563 | 320 | 0 |
| WIVYN-219:backbone | Terra | 47 | 334,518 | 13,308 | 357 | 0 |
| WIVYN-219:brier | Luna | 440 | 3,364,846 | 68,620 | 24,693 | 0 |
| WIVYN-219:brier | Terra | 816 | 5,851,894 | 273,240 | 31,831 | 0 |
| WIVYN-219:experiences | Luna | 632 | 7,448,971 | 37,156 | 2,173 | 367,422 |
| WIVYN-219:experiences | Terra | 1,087 | 8,513,615 | 280,221 | 27,778 | 2,740,288 |
| WIVYN-219:introspection-model | Luna | 0 | 0 | 0 | 0 | 0 |
| WIVYN-219:introspection-model | Terra | 0 | 0 | 0 | 0 | 0 |
| Batch | Both | 4,343 | 35,512,974 | 886,099 | 108,729 | 3,444,750 |

### Usage on voided instances

| Issue / item | Model | Requests | Known input | Known output | Known reasoning | Unknown reserve |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| WIVYN-218 | Luna | 64 | 515,538 | 5,247 | 689 | 0 |
| WIVYN-218 | Terra | 48 | 356,132 | 11,246 | 1,059 | 337,040 |
| WIVYN-219:brier | Luna | 107 | 800,772 | 16,874 | 6,889 | 0 |
| WIVYN-219:brier | Terra | 190 | 1,359,834 | 59,534 | 6,800 | 0 |
| WIVYN-219:experiences | Luna | 618 | 7,445,505 | 37,151 | 2,173 | 367,422 |
| WIVYN-219:experiences | Terra | 1,071 | 8,501,336 | 280,203 | 27,778 | 2,740,288 |
| Batch | Both | 2,098 | 18,979,117 | 410,255 | 45,388 | 3,444,750 |

### Estimates and actual usage for C2

| Item | Model | Estimated requests | Actual requests | Estimated input + output | Known input + output | Unknown reserve |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| backbone | Luna | 40 | 30 | 400,000 | 227,385 | 0 |
| backbone | Terra | 60 | 47 | 800,000 | 347,826 | 0 |
| brier | Luna | 300 | 440 | 2,000,000 | 3,433,466 | 0 |
| brier | Terra | 1,000 | 816 | 12,000,000 | 6,125,134 | 0 |
| experiences | Luna | 1,500 | 632 | 25,000,000 | 7,486,127 | 367,422 |
| experiences | Terra | 2,800 | 1,087 | 35,000,000 | 8,793,836 | 2,740,288 |
| introspection-model | Luna | 2,000 | 0 | 30,000,000 | 0 | 0 |
| introspection-model | Terra | 30 | 0 | 400,000 | 0 | 0 |

[Machine-readable usage by item, issue, model and void status](batch16.json).
