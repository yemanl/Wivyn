# Batch 15 delivery and measurement record

Work covers WIVYN-214 through WIVYN-219 on `main`. Production `apps/core/src` froze at tree `25827b526716bb3ebb1369398f3b1d59ed94a770` after WIVYN-214, WIVYN-216 and WIVYN-217 landed. No `@wivyn/protocol`, native macOS UI, dependency, release, WIVYN-176 or WIVYN-177 changes were made. Stable home (`~/.wivyn`) was untouched; Nightly configuration (`~/.wivyn-nightly/config.json`) was read-only. All trials used synthetic data and isolated temporary SQLite stores.

| Issue | Delivery / measurement | State |
| --- | --- | --- |
| WIVYN-214 | Stream-wide wall-clock deadline (`CompletionTimeoutError`) and >1,000 trailing-whitespace early abort (`CompletionWhitespaceError`) in `models.complete` via `streamSimple`, leaving task `signal` un-aborted so queue backoff applies while caller cancellation remains pending; real calls 0 | Done |
| WIVYN-215 | 30 synthetic cases added (8 attribution zh/en × 4, 10 verbatim Brier missed settlements, 12 verbatim backbone rounds; 74 total × 2 models × 5 = 740 attempts) plus canonical/wire anomaly input retention; Luna 367/370 (3 whitespace aborts), Terra 370/370; attribution 42.26% Luna, 75.21% Terra; 1,185 calls | In Progress: 3 Luna whitespace aborts (737/740 outputs) |
| WIVYN-216 | Shared English attribution contract across all 5 mind prompts + `remember`/`revise`, full validator-to-prompt audit (`docs/MIND-PROMPT-VALIDATION.md`); post-alignment 740 attempts: Luna 359/370 (11 whitespace aborts), attribution 191/192 = 99.48%, initial `stance-assert` 19/20 vs 8/20 before; Terra 127/370 before 243 Codex 429s, attribution 75/75 = 100.00% on completed outputs; 970 calls | In Progress: Terra 429 left 243/370 unmeasured |
| WIVYN-217 | `<inner>` 400-token priority reordered to memories/tips → due concerns → owner state → mood → elapsed → recent short window lines; differential metadata moved to nullable `injections.window_versions` (ADR-0024 replay-safe); WIVYN-201 query plan and 500-sample pre-turn benchmark (<15 ms) pass; real calls 0 | Done |
| WIVYN-218 | Paired zh/en × 5 memory runner updated for Luna foreground + Terra mind/judge + matched-node attribution + per-model rate-limit/retry pacing; live run attempted all 10 instances on `aa14d87`, 0/5 zh and 0/5 en completed after 40/40 foreground HTTP 429 responses; 40 calls | In Progress: upstream Codex 429 quota exhaustion |
| WIVYN-219 | C2 certification harness updated for Luna foreground + Terra primary mind/judge + Luna alternate mind, ≤20 interleaved attribution sampling, bounded >1 MB series splitting (`c2-terra-*-series-N.json`) and WIVYN-213 reference tables; 4-item fake flow verified; live run halted before start under continuous >33-minute gateway 429; real calls 0 | In Progress: live run blocked by upstream Codex 429 |

## Upstream rate-limit stop

During the second half of WIVYN-216 (`2026-11-17T21:54:37-05:00`), Nightly's loopback Codex gateway (`127.0.0.1:3425`) began returning `"Codex: The usage limit has been reached (429: you can retry your request)"` / HTTP 429 on 243 consecutive Terra calls. Thirty-three minutes later (`22:27:15`–`22:27:45`), WIVYN-218 attempted 10 foreground turns on Luna (`40` HTTP requests including Pi Durable retries) and received 40/40 HTTP 429 responses (`283` consecutive 429s across >33 minutes across both configured models). Per batch rules, real-model execution stopped cleanly before WIVYN-219 without switching providers, altering Nightly configuration or replacing failed samples.

## Shared real-model usage

| Issue | Model | Metered attempts | Known input | Known output | Known reasoning (in output) | Unknown calls | Retained reserve |
| --- | --- | --- | --- | --- | --- | --- | --- |
| WIVYN-215 | `codex/gpt-6-luna` | 370 | 2,580,819 | 120,041 | 20,120 | 3 | 1,022,695 |
| WIVYN-215 | `codex/gpt-6.1-terra` | 815 | 5,113,424 | 131,010 | 8,408 | 0 | 0 |
| WIVYN-216 | `codex/gpt-6-luna` | 370 | 2,615,805 | 113,844 | 19,178 | 11 | 3,790,851 |
| WIVYN-216 | `codex/gpt-6.1-terra` | 600 | 2,196,184 | 34,903 | 1,624 | 243 | 82,660,292 |
| WIVYN-218 | `codex/gpt-6-luna` | 40 | 0 | 0 | 0 | 40 | 13,728,300 |
| WIVYN-218 | `codex/gpt-6.1-terra` | 0 | 0 | 0 | 0 | 0 | 0 |
| Total | `codex/gpt-6-luna` | 780 | 5,196,624 | 233,885 | 39,298 | 54 | 18,541,846 |
| Total | `codex/gpt-6.1-terra` | 1,415 | 7,309,608 | 165,913 | 10,032 | 243 | 82,660,292 |
| Batch 15 total | Both | 2,195 | 12,506,232 | 399,798 | 49,330 | 297 | 101,202,138 |

Known input + output is `12,906,030`; unknown-usage reservations remain `101,202,138`; conservative shared-fuse accounting is `114,108,168 / 300,000,000`. Exact totals remain `null` because aborted/429 requests carry no upstream `usage`; reasoning tokens are already included in `outputTokens` and are never added twice. WIVYN-214, WIVYN-217 and WIVYN-219 made zero real-model requests. Full machine-readable breakdown is in [batch15.json](batch15.json).
