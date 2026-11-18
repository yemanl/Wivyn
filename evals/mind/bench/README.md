# Mind activation prototype (WIVYN-140)

Run `pnpm bench:mind --output /tmp/wivyn-mind-benchmark.json`. This uses the pinned Node `22.22.3`, built-in SQLite and existing `tsx`; it does not open the core or any channel home/data directory. Temporary synthetic databases are removed on exit. The generator and algorithms live here rather than in production modules.

Options: `--sizes 10000,50000`, `--degree 8`, `--hub-share 0.2`, `--seed 140`, `--samples 500`, `--warmup 100`, `--epsilon 0.0001`, `--cap 2048`. Degree controls outbound edge density; hub share sends that fraction of edges to the first 1% of nodes, producing an uneven inbound distribution. Each node has English and Chinese text, a unique trigger and a shared topic trigger. The corpus is synthetic; this is a timing and indexing spike, not a recall-quality benchmark on personal experience.

## Measurement

The saved [2026-11-14 result](results/2026-11-14.json) is the first completed run after fixing an INSERT placeholder count error (no timing data existed before that fix). No performance parameters or gates were changed after measurement.

Machine: Apple M4, 10 CPU cores, 16 GiB RAM, arm64, macOS 27.2.1 (Darwin 27.2.0), Node v22.22.3, SQLite 3.51.3. Each size has 8 edges and 2 trigger rows per node. Use 100 warmup queries and 500 timed queries per size; nearest-rank p50/p95, sequential execution in one process. Queries alternate two-character Chinese terms and English substrings and include a unique trigger. Stage timers include ordinary allocation and GC pauses during the sampled loop.

Adjacency is not resident before loading. The load timing includes SQLite reading/sorting edges, constructing typed CSR adjacency, normalizing edge weights and loading node scoring metadata. It is one sample after closing and reopening the newly generated database read-only. Filesystem caches were **not** flushed; this is a cold application graph load with warm filesystem caches, not an OS-cold or fresh-process startup measurement. Automaton construction is also one sample, from already-loaded trigger rows. Memory deltas are observed after explicit GC; they exclude the already-loaded trigger input rows. RSS deltas are neither peak RSS nor an additive memory budget.

Lexical stages rank at most 64 hits each with cue/body weights 2/1, then merge lexical and trigger IDs into at most 64 seeds. Chinese pairs are tokenized in the application into a second FTS index; trigram handles substrings. Diffusion uses alpha 0.4, residual threshold 1e-4, row-normalized edge weights multiplied by source degree^-0.5, and at most 2,048 pushes (thus at most 2,048 distinct touched nodes). Scoring combines normalized diffusion, an access-time baseline with eight exact recent times and older-access approximation, mood congruence beta 0.10 and workspace bias 0.3. The prototype returns twelve ranked nodes.

`activate` covers both lexical queries, trigger matching, merging seeds, diffusion and scoring. `prototypePreTurn` also reads four node bodies, computes one resonance term and builds an inner block with eight tips. It does not include core admission, actual emotion/self/workspace modules, production token budgeting or IPC, and does not establish the full production pre-turn latency target.

## Results

Milliseconds; each cell is p50 / p95 over the mixed query workload.

| Stage | 10,000 nodes / 80,000 edges | 50,000 nodes / 400,000 edges |
| --- | --- | --- |
| Trigram lexical seeds | 0.046 / 0.399 | 0.043 / 1.831 |
| Application CJK bigram seeds | 0.010 / 0.208 | 0.014 / 0.831 |
| Trigger automaton matching | 0.010 / 0.017 | 0.017 / 0.130 |
| Forward push | 0.044 / 0.079 | 0.060 / 0.075 |
| Scoring | 0.556 / 0.807 | 0.595 / 0.631 |
| Complete prototype activation | 0.862 / 1.179 | 1.674 / 2.496 |
| Prototype pre-turn | 0.892 / 1.243 | 1.707 / 2.529 |

| Construction / residency | 10,000 nodes | 50,000 nodes |
| --- | --- | --- |
| First query, activation / prototype pre-turn (ms) | 1.920 / 1.984 | 4.299 / 4.383 |
| Graph load including scoring metadata (ms, one sample) | 55.176 | 312.680 |
| Graph retained heap + external delta (MiB) | 6.902 | 34.515 |
| Graph RSS delta (MiB) | 41.312 | 120.969 |
| Automaton build (ms, one sample) | 8.980 | 37.710 |
| Automaton states / trigger rows | 20,048 / 20,000 | 100,048 / 100,000 |
| Automaton retained heap delta (MiB) | 7.096 | 35.393 |
| Automaton RSS delta (MiB) | 3.125 | 0.953 |
| Trigram / bigram total SQLite table bytes (MiB) | 12.238 / 4.965 | 61.797 / 24.770 |
| Maximum pushes / touched nodes | 572 / 556 | 568 / 567 |
| Timed activations reaching the cap | 0 / 500 | 0 / 500 |

Twenty two-character Chinese queries each have 500 relevant nodes at 10k and 2,500 at 50k, established by a full exact substring oracle. All twenty have **0% recall** through direct trigram MATCH and **100% recall** through bigram MATCH and the existing-style LIKE fallback. These recall queries retrieve the full result set, separately from the capped lexical seed timings above. Each query is warmed once and measured 25 times.

Example `咖啡`, milliseconds p50 / p95:

| Retrieval | 10,000 nodes | 50,000 nodes |
| --- | --- | --- |
| Trigram MATCH (no results) | 0.0057 / 0.0075 | 0.0057 / 0.0071 |
| Bigram MATCH (all relevant nodes) | 0.0638 / 0.0740 | 0.2921 / 0.3101 |
| LIKE fallback (all relevant nodes) | 4.2776 / 4.4243 | 23.4453 / 28.5332 |

Per-query p95 ranges across all twenty words: bigram 0.066–0.090 ms at 10k and 0.286–0.461 ms at 50k; LIKE 4.383–4.935 ms and 23.926–46.179 ms. Trigram's near-zero latency on these terms reflects zero recall.

## Decision gate

- Keep **both** FTS indexes: bigrams avoid the two-character Chinese full scan, while trigram serves English and longer substring queries. Do not route two-character Chinese through the LIKE fallback on the activation path.
- Retain **epsilon 1e-4**, **64 merged seeds**, and a **2,048-push / touched-node ceiling** for the production starting point. Neither size reached the cap; this timing spike cannot establish approximation quality, recall quality or behavior on denser/adversarial graphs. Those remain deterministic activation/evaluation work.
- Resident adjacency and scoring metadata plus the automaton are acceptable at this tested scale on the 16 GiB machine: observed retained deltas total about 14.0 MiB at 10k and 69.9 MiB at 50k, excluding input rows and SQLite caches. The 313 ms graph load belongs at startup, not in the pre-turn path. Peak process memory remains unmeasured.
- The **10k activation p95 < 5 ms gate passes** (1.179 ms). The prototype pre-turn p95 is below 15 ms, but the full core-integrated pre-turn target remains unverified. No production tables or runtime integration are part of this spike.

## Production activation (WIVYN-143)

Run `pnpm exec tsx --conditions=development evals/mind/bench/production.ts /tmp/activation.json`.
The production store is generated in a temporary directory, closed, then opened by the real core. This measures the internal `MemoryApi.activate` with resident graph and automaton, both FTS queries, ranking, complete focus bodies and tips. It does not call a model or a network service. No channel home is used. Fixed seed 140, 10,000 nodes, 79,857 unique edges (8 attempted edges per node, 20% hub share; duplicate primary keys collapse), two trigger rows per node, bilingual synthetic text, alternating Chinese and English cues plus unique anchors, 100 warmup and 500 measured calls. The current directory is one of 32 synthetic scopes. Filesystem caches are warm; this is not OS-cold startup or a quality evaluation. It is comparable in scale to the prototype, not an identical algorithm/workload performance claim.

On Apple M4 / 10 cores / 16 GiB, Darwin 27.2.0, arm64, Node 22.22.3: p50 **2.580 ms**, p95 **3.205 ms**, versus prototype p95 **1.179 ms**. All 500 calls returned four focus memories. The **p95 <5 ms target passes**. [Aggregate evidence](results/activation-production.json). The initial implementation measured p50/p95 2.596/2.934 ms; after extracting the shared candidate ranking for deeper explicit recall, the final measurement is 2.580/3.205 ms. An earlier measurement before baseline normalization/context seeds was 2.633/2.950 ms. No thresholds or workload parameters were changed between these measurements. Full pre-turn orchestration remains C1-6.

## Complete pulse pre-turn contribution (WIVYN-145)

Run `pnpm exec tsx --conditions=development evals/mind/bench/production.ts /tmp/inner.json --inner`.
Uses the same temporary production graph and real core as above, with emotion installed. Times the complete async pulse input contribution: root/context epoch lookup through the harness, injected-node exclusions and previous mood, decayed mood and concerns, local activation, single-pass resonance, differential gating, estimated token budgeting, rendering and durable injection-row write. It includes no model request, generation or IPC round trip. Clear temporary injection rows **outside** each timed sample to measure a fresh conversation state each time; the core, graph, SQLite and filesystem are warm. Thus this is a first-admission contribution baseline, not a long-context history/IPC/startup benchmark. Self and cross-window workspace belong to later slices.

100 warmup / 500 timed calls, seed 140, 10k nodes / 79,857 unique edges, Apple M4 10 cores / 16 GiB, Darwin 27.2.0 arm64, Node 22.22.3: p50 **2.730 ms**, p95 **3.151 ms**, all 500 samples contributed an inner block. The **p95 <15 ms target passes for this complete implemented pre-turn path**. [Aggregate evidence](results/inner-production.json). The prototype pre-turn p95 was 1.243 ms; its activation-only p95 was 1.179 ms. This is not a claim of improvement over that smaller prototype.

The first complete input-contribution measurement was p50/p95 2.837/3.256 ms. The recorded final run follows the shared recall-ranking extraction and prompt-constant enumeration, with identical workload and gates. Activation and contribution runs are separate process samples; their percentiles are not additive and should not be subtracted to estimate overhead.

## Changeset commit scaling (WIVYN-179)

Run `pnpm exec tsx --conditions=development evals/mind/bench/commit.ts /tmp/commit.json`.
This isolates the journal path using three SQLite participants (memory/emotion/self), real `applyOnce` watermarks and constant empty-state digests. Empty accepted changesets still append and apply in all four databases. This does not measure large participant truth-table digests, introspection, network or IPC. Databases are synthetic temporary WAL stores, removed on exit; no channel home is opened. The seed is generated outside timing; startup verification/replay is also outside timing. Each initial size then grows by 100 warmup commits and 500 measured commits. SQLite auto-checkpoints, allocation and GC remain included. Nearest-rank percentiles, one process, sequential sizes, warm filesystem caches, no OS cache flush.

Apple M4, 10 cores, 16 GiB, arm64, Darwin 27.2.0 (macOS 27.2.1), Node v22.22.3. Milliseconds:

| Initial changesets | p50 | p95 |
| --- | --- | --- |
| 0 | 0.210 | 0.510 |
| 10,000 | 0.163 | 0.241 |
| 50,000 | 0.164 | 0.237 |

All three remain in the same order of magnitude; the journal scaling gate passes. [Aggregate results](results/commit-production.json). A separate run of the identical fixture against `67a5413`'s `log.ts` measured 5.003/8.491 ms at initial zero and 162.750/187.414 ms at 10,000 (p50/p95). These are journal-path comparisons, not full mind-write latency claims. To repeat the old-path comparison, extract that revision's log into a temporary TypeScript module with its `mind-store` import resolved to the checkout, then supply its path as the command's second argument.

## Retired lexical barrier measurement (WIVYN-182)

Before removal, rerun the unchanged `a1070a6` benchmark: 12 fixed Chinese paraphrase pairs × 5 public synthetic keys, cutoff 12 fixed before measuring; unrelated controls 3 × 12 × 5. Apple M4 / Darwin 27.2.0 / Node 22.22.3: **8/60 = 13.33% blocked, 0/180 unrelated false positives**. Per-key rates remain 16.67%, 16.67%, 0%, 16.67%, 16.67%. The predeclared acceptance standard was ≥60% blocked and zero unrelated false positives. No sample or threshold changed. [Historical aggregate evidence](results/simhash-chinese.json) reproduces the counts.

Decision: **remove the lexical barrier**, including runtime code, its current table column (new migration) and key creation. Evidence-turn positions are the sole barrier; new turns can support a fresh memory. Node forgetting tombstones exactly its evidence turns; turn forgetting tombstones exactly the requested turns. Every node sharing that evidence is removed in the same changeset, including its injections in other conversations. The returned `nodeIds` exposes all removed siblings. Deterministic integration coverage scans the full active graph for evidence inside tombstones and replays original evidence with zero resurrection. No semantic paraphrase protection is claimed.

## C1 exit measurements (WIVYN-153)

The [aggregate baseline](results/c1-baseline.json) records three deterministic seeds, three independent activation/input benchmark runs and live-model aggregates. The full method, observed limitations and C1 gate decisions are in [EVALS](../../../docs/EVALS.md#c1-exit-baseline-wivyn-153-2026-11-14). No transcript, provider key or private memory is included.

## Notification-driven background work (WIVYN-180)

Run `pnpm exec tsx --conditions=development evals/mind/bench/background.ts /tmp/background.json`.
Temporary real core stores hold 10 or 100 root conversations with 200 settled synthetic owner/assistant turns each, seeded through Pi Durable transactions and raw completed submissions. Startup reconciliation is outside measurement. At 100 conversations, the real queue runs its one-second worker timer for 60,002.597 ms: **0 history reads** (`settledRuns` calls). No model/network request or channel home is used.

The production introspection handler runs 10 warmup and 50 measured single-turn batches against each store, including metadata lookup, validation, journal append and participant application. The deterministic model returns empty proposals plus a workspace scene; its measured completion duration is subtracted. History range selection and queue scheduling are outside this handler measurement. It measures non-model introspection scaling, not model latency or proposal-heavy workloads.

Apple M4, 10 cores, 16 GiB, Darwin 27.2.0, Node 22.22.3, warm application/filesystem, sequential sizes:

| Conversations × turns | Non-model p50 | Non-model p95 |
| --- | --- | --- |
| 10 × 200 | 0.653 ms | 1.206 ms |
| 100 × 200 | 0.716 ms | 1.173 ms |

Both are the same order of magnitude. [Aggregate results](results/background-production.json). Missed-notification restart recovery, retry after a failed history read, cross-conversation later evidence and legacy evidence without an order row have deterministic regression coverage. Evidence order is recorded with new evidence, never backfilled from histories. Cue hashes are cached incrementally.

The previous 32-dimensional weaving candidate measured 62,341.716 ms planning and 2,600.418 ms commit, with a 2,614.867 ms maximum heartbeat gap. That exploratory failure belongs to WIVYN-183; its script/results and asynchronous loop are excluded from WIVYN-180. It is not a 1536-dimensional baseline or a completed weaving fix.


### Startup notification follow-up (WIVYN-180)

Subscribe to settled-run notifications before awaiting the initial full reconciliation. The conversation notification API does not replay past events; a recovered run finishing during the first snapshot otherwise disappears from the dirty set. A temporary SQLite / real-queue regression observes zero processed runs before the fix and one afterward, with the expected watermark. Subsequent idle work still has no history scan.

The unchanged background fixture was rerun after this repair, with self now installed: 100 × 200 turns, **60,002.127 ms / zero history reads**. At 10 / 100 conversations, handler p50/p95 was **0.652/0.897 ms** and **0.877/1.325 ms**, respectively (10 warmup, 50 samples; same Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / Node 22.22.3). Both remain in the same order of magnitude. [Follow-up aggregate](results/background-startup-followup.json). The original process sample remains above; these runs do not establish a performance improvement.


## Owner-state pre-turn integration (WIVYN-157)

Run `pnpm exec tsx --conditions=development evals/mind/bench/production.ts /tmp/inner-self.json --inner --owner-state`. The prior complete input workload is unchanged: seed 140, 10k nodes / 79,857 edges, 100 warmup / 500 timed calls, fresh injection rows outside each sample, warm real core/filesystem. Self is installed and a synthetic journaled owner state (energy -1, load 2, delivering) is current. This includes the owner-state SQLite read, expiry check, fixed-word rendering and the same 400-token budget, plus the existing complete contribution path. No model/network or IPC call is timed.

Apple M4 / 10 cores / 16 GiB, Darwin 27.2.0, arm64, Node 22.22.3: **p50 2.807 ms, p95 3.285 ms**, 500/500 inner blocks returned. The unchanged **p95 <15 ms** gate passes. [Aggregate results](results/inner-self-production.json). This is one process sample, not a cold-start or long-history benchmark, and no performance improvement is claimed.


## Bounded 1,536-dimensional weaving (WIVYN-183)

Run `pnpm exec tsx --conditions=development evals/mind/bench/weave.ts /tmp/weave.json`. Seed 183, 10,000 nodes, 1,536 dense Float32 dimensions; independent signed-uniform vectors and a separate all-identical vector fixture. All dimensions participate in normalization and dot products. Each fixture measures full rebuilding and one changed source. Single-node vector mutation is journaled before timing; timing includes vector reads, normalization, planning, changeset validation/hash/append/application, memory Merkle digest plus real emotion/self/pulse participant applications and durable source-cursor updates. Pulse has empty truth tables in this isolated benchmark. A setImmediate heartbeat records the maximum scheduling interval, including GC and SQLite checkpoints. No model/network, IPC, channel directories or OS cache flush. No other local tests/benchmarks ran concurrently.

Apple M4, 10 cores, 16 GiB, Darwin 27.2.0, Node 22.22.3. Final-code process sample:

| Fixture | Longest event-loop gap | Total time | Changesets | Maximum commit |
| --- | --- | --- | --- | --- |
| Independent vectors, full rebuild | 30.360 ms | 143,003.755 ms | 0 (no neighbors >=0.75) | 0 ms |
| Independent vectors, single update | 12.375 ms | 349.369 ms | 1 | 1.784 ms |
| Identical vectors, full 80,000 edges | 36.966 ms | 17,363.375 ms | 10,000 | 23.316 ms |
| Identical vectors, single update | 3.960 ms | 206.570 ms | 1 | 2.908 ms |

The 16-operation cap covers up to eight removed/eight added edges; observed commit maxima are below 50 ms. Vector and cleanup batches use the same cap. Identical vectors share a candidate reservoir; single updates compare only that source. [Final aggregate](results/weave-1536-final.json).

An earlier completed process with the same fixture and batch settings measured independent full rebuild **165,257.694 ms with a 62.666 ms maximum gap**, so the <50 ms whole-path target was not consistently met. Single update was 467.439 ms / 7.481 ms gap; identical full rebuild 15,788.368 ms / 18.203 ms gap / 10,000 changesets; identical single update 151.965 ms / 2.591 ms gap. [First aggregate](results/weave-1536-first.json). That process preceded the digest format tag; the independent full rebuild creates no changesets, so the tag does not explain its differing gap. Two samples are insufficient to attribute the pause precisely; allocation/GC and scheduler dispersion remain unresolved. **WIVYN-183 stays In Progress**, despite the final process passing all four cases. The threshold and fixtures were not changed.

Correctness gates pass: SIGKILL after the third committed source resumes at that durable cursor and produces the same final neighbors; switching the model during a rebuild removes obsolete half-results; ordinary cue updates pass only changed source IDs; activate does not call embedding. Merkle persisted roots match full rebuilds after commits, rejected validation, compensation and reopen. [ADR-0023](../../../docs/DECISIONS/0023-bounded-cue-weaving.md) documents the derived digest and checkpoint design.

The [retained 32-dimensional exploratory candidate](results/weave-candidate.json) is historical failure evidence only; it is not included in these 1,536-dimensional numbers.


## Current C1 follow-up (WIVYN-153)

The [formal aggregate](results/c1-followup-formal.json) pins true-model measurement to f7507a8 and keeps the unchanged WIVYN-121 cache fixture identity. The paired twelve-turn mean read share is 67.8913% on / 60.6613% off. On coding completed 20/20 original file checks with two turn timeouts; off completed 12/20 planned turns, with 11 checks passing before HTTP403 interrupted the second repetition. The remaining eight were not run; the complete non-regression gate remains unconfirmed. The [controlled exploratory cohort](results/c1-followup-exploratory.json) is separate.

The [current deterministic metric](results/c1-followup-deterministic.json) again retains zero temperament and persona hits across three seeds. The [complete contribution with owner state](results/inner-self-c1-followup.json) measures p50/p95 2.882/3.439 ms on the unchanged 10k/79,857-edge warm fixture (100 warmup/500 samples), passing <15 ms. These f7507a8 samples are not a new cold-start or IPC measurement. [Full method and gate decisions](../../../docs/EVALS.md#c1-follow-up-results-wivyn-153-source-f7507a8).

[Batch model usage](results/batch-model-usage.json) records 3,408 requests and reported lower-bound subtotals of 55,732,097 input / 1,851,116 output tokens. Exact totals remain null because three older probes, one exploratory task total and 15 formal coding requests have missing or unpreserved telemetry. Inputs include cached tokens; the aggregate does not infer a price or replace unknown usage with zero.


## Cue job checkpoint follow-up (WIVYN-183)

The queue now records explicit completion and trusts the globally latest task for the shared graph, rather than an older completed task for the same model. A return on model mismatch leaves completion false. Full rebuilds retain an empty changed-ID list; incremental tasks save changed IDs before vector commits. Temporary SQLite / production-queue regressions use deterministic two-dimensional memory/model doubles: the old full checkpoint was 198 bytes versus 89 for a one-node task; an interrupted incremental update stranded 90 edges where current vectors require 78; switching back during cleanup left 80 where 96 were required. The repaired scheduler passes all three, and existing real-core SIGKILL/model-switch tests remain green. These are scheduling/data-recovery checks, not 1,536-dimensional timing claims.

Run `pnpm exec tsx --conditions=development evals/mind/bench/cue-jobs.ts /tmp/cue-jobs.json` for the new production lookup/index SQL. One old completed cue task precedes 100,000 completed introspection tasks in a temporary WAL database. Same-process sequential before/after, 10 warmup and 100 measured calls, warm filesystem; seeding, assertions and index creation are outside query timing. Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / Node 22.22.3: **p50/p95 2.572/2.864 ms before, 0.001500/0.001834 ms after**, with `SCAN jobs` replaced by `SEARCH jobs USING INDEX jobs_kind`. One-sample index creation took 14.472 ms. [Aggregate and query plans](results/cue-job-lookup.json). This isolates metadata lookup; it does not replace or relax the full-weave 50 ms gate.

The comparison, normalization and 16-operation batching are unchanged by this follow-up. No new 1,536-dimensional whole-path result is claimed. The retained 62.666 ms independent-vector gap remains unexplained, so WIVYN-183 stays In Progress.


## Four-participant commit and startup (WIVYN-184)

Run `pnpm exec tsx --conditions=development evals/mind/bench/participant.ts /tmp/participant.json`. The real core installs all four production participants. Each synthetic introspection commit applies an emotion appraisal, self owner state and pulse workspace update, while memory participates without operations. Seeding and proposal construction are outside timing. Each injection row contains 700 bytes of content; sizes run sequentially in one process, 100 warmup and 500 timed commits per size. No model/network requests, channel homes, OS cache flush or concurrent benchmarks. Time comes from the fake core clock; elapsed measurements use performance.now.

Apple M4, 10 cores, 16 GiB, Darwin 27.2.0, arm64, Node 22.22.3:

| Injection rows | Commit p50 | Commit p95 |
| --- | --- | --- |
| 0 | 1.025 ms | 3.370 ms |
| 10,000 | 1.024 ms | 2.268 ms |
| 50,000 | 0.899 ms | 1.203 ms |

All remain below 5 ms and in the same order of magnitude. This is a warm single-process sample, not evidence of lower cost with larger histories. Startup measures opening the same real core through the first successful `conversations.list` protocol call. The loaded fixture has exactly 10,000 nodes, 80,000 edges, 50,000 valid chain records and 50,000 injection rows. Applied watermarks represent an already reconciled store. Empty startup **26.390 ms**, loaded **872.459 ms**, difference **846.069 ms** (<1 s). A setImmediate heartbeat spans startup and first call: maximum **6.137 ms empty / 7.949 ms loaded** (<50 ms). Background chain validation is started but is deliberately not awaited for readiness. [Final aggregate](results/participant-production.json).

The [first candidate](results/participant-first.json) passed commits (p95 2.060/2.214/1.996 ms) but failed loaded startup: +1,204.198 ms and a 95.649 ms maximum gap. The final implementation uses binary-framed Merkle leaves/parents, prepares canonical field order once, yields graph and cue initialization, and replaces the cue cache's per-node query with one joined scan. Intermediate samples also failed the unchanged 1 s threshold; they are not presented as passing results. The first full suite exposed SQLite outer-UPSERT conflict handling overriding trigger `OR IGNORE`; explicit trigger `ON CONFLICT DO NOTHING` fixes the actual forgetting path without changing its assertions.

Regression tests cover all four participant names under commits, partial rejection, direct writes, application failure after durable logging, rollback and restart. Recorded roots equal full Merkle rebuilds; a no-operation participant uses its resident digest. Background validation yields before scanning, detects a corrupted record appended mid-scan and accepts concurrent intact appends without a false tamper event. No protocol/native app changes.


## Bounded ledgers and owner-state differences (WIVYN-186)

Reran `pnpm exec tsx --conditions=development evals/mind/bench/production.ts /tmp/inner186.json --inner --owner-state` unchanged: seed 140, 10k nodes / 79,857 edges, 100 warmup and 500 samples, fresh injection state outside each measurement. Real core/local SQLite, current synthetic owner state, no network/model/IPC or OS cache flush. Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / arm64 / Node 22.22.3: **p50 2.669 ms / p95 3.105 ms**, 500/500 contributions, below 15 ms. The measurement includes the first owner-state line; repeated-line suppression is covered by the actual core/compaction regression rather than substituted for this workload. [Aggregate](results/inner-ledger-bounds.json). No cross-process performance improvement is inferred.


## Sleep kernel idle check (WIVYN-158)

Reran the unchanged `background.ts` real-core fixture with the sleep kernel installed: 100 conversations × 200 turns, **60,001.612 ms** idle and **zero settledRuns history reads** after startup. Fake clock remains fixed; elapsed time uses performance.now and an actual 60-second timer. No real provider requests; completion is deterministic JSON for the separate handler samples. Apple M4/10 cores/16 GiB/Darwin27.2.0/Node22.22.3. Handler 10/100-conversation p50/p95: 0.683/0.822 and 0.889/1.439 ms (10 warmup, 50 measured calls). [Aggregate](results/background-sleep.json). The key gate is zero idle history reads; these handler timings are one process observation. Two launches overlapped during this rerun and the full deterministic suite also ran during part of the idle interval, so these samples do not establish a latency improvement or isolated CPU benchmark.


## Derived vectors and pause attribution (WIVYN-183 follow-up)

`weave.ts` now records GC entries, a 1 ms-resolution event-loop delay histogram, the worst setImmediate scheduling interval and source-cursor write maximum, under `node --trace-gc --import tsx --conditions=development`. Workloads remain 10k nodes, 1536 dimensions, seed 183 independent vectors and identical-vector 80k-edge fixture, full plus single update, all four actual participants and durable cursor updates. No model or channel directories. The max heartbeat is still the gate, not a histogram percentile. Single-vector mutation is outside weave timing, as before, and now uses the derived-cache write API.

The instrumented efc8fa1 baseline (before vector-cache/pruning changes) measured independent full **131,047.674 ms / 12.982 ms maximum heartbeat**, with **12.915 ms maximum cursor write**, **2.420 ms maximum GC** and no GC overlapping the longest heartbeat. Independent single: 172.365/5.130 ms; identical full: 12,286.201/7.950 ms; identical single: 152.093/3.063 ms (total/max gap). [Profile aggregate](results/weave-183-profile-before.json). This attributes the observed baseline maximum to the cursor-write interval, rather than GC, but **does not explain the retained historical 62.666 ms sample**, which did not recur and has no matching historical GC trace.

The first derived-cache/continuous-pool/exact-pruning candidate measured full independent **50,536.639 ms / 17.275 ms**, single independent **145.925/14.835 ms**, identical full **11,096.325/20.012 ms**, identical single **155.964/16.890 ms** (total/max gap). [Candidate](results/weave-183-candidate.json). All four pass individually; this is not the required five-process gate. Prepared cursor writes remain one per source, so crash recovery retains the same checkpoint granularity. Brute-force comparisons guard the unchanged similarity rule.

`embed-growth.ts` runs the complete production cue queue/job with 10k nodes and 1536-dimensional identical fake embeddings, all four real row participants. Node seeding is outside measurement. The 625 synthetic embedding calls write 10k cache rows; 10,000 changesets journal exactly 80,000 similarity edges and **zero vector operations**. WAL is fully checkpointed/truncated before measuring pulse.sqlite: **86,016 → 22,704,128 bytes**, growth **22,618,112 bytes (21.570 MiB)**, elapsed **11,839.519 ms**. [Aggregate](results/embed-growth-production.json). No real model/network requests. This file-growth observation is separate from the four-load pause gate.


## Five-process results and an unresolved commit pause (WIVYN-183)

All **20/20** loads in five consecutive, serial, independent processes passed on **a3df7c8**. Every process ran the same 10k-node, 1536-dimensional, seed-183 four-load workload, with trace-gc plus GC entries and the delay histogram; no tests or other benchmarks ran concurrently. No threshold, sample, dimension, neighbor count or similarity definition changed. [Complete final aggregate](results/weave-183-five-processes.json) retains every load, source hash, GC overlap and histogram. The [earlier e075692 five-process cohort](results/weave-183-first-five.json) passed **19/20**, with a **4,539.456 ms** heartbeat and **4,525.730 ms** commit in process 5's identical full rebuild. The earlier result writer did not return a failing exit status for a failed timing gate (now corrected to exit nonzero after preserving the full results), so the completed-process marker was prematurely described as five passing processes before every result was inspected; that statement was corrected when archiving. The second cohort was launched after the midnight-DST fix for source consistency, before this earlier failure was noticed. The weave code did not change between cohorts, so the calendar fix cannot be claimed to resolve the pause. Both cohorts and every sample remain visible.

Each cell below is **maximum heartbeat ms / measured load time ms**. The total is the sum of the four workload timers, excluding fixture creation, imports, single-vector mutation and teardown; it is not whole-process wall time.

| Process | Independent full | Independent single | Identical full | Identical single | Max gap | Four-load total |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 17.119 / 50782.998 | 15.139 / 146.411 | 19.219 / 10952.367 | 16.115 / 145.124 | 19.219 ms | 62026.900 ms |
| 2 | 18.902 / 50159.719 | 15.655 / 139.784 | 17.708 / 10845.916 | 15.301 / 142.788 | 18.902 ms | 61288.207 ms |
| 3 | 40.608 / 50358.138 | 16.093 / 138.134 | 19.543 / 11034.262 | 16.163 / 154.752 | 40.608 ms | 61685.285 ms |
| 4 | 18.989 / 51802.103 | 15.109 / 153.527 | 19.266 / 11013.053 | 15.770 / 147.865 | 19.266 ms | 63116.548 ms |
| 5 | 19.620 / 50475.210 | 15.008 / 146.878 | 19.080 / 11140.362 | 14.919 / 148.546 | 19.620 ms | 61910.996 ms |

The largest final interval, **40.608 ms**, occurred in process 3's independent full workload, with **zero changesets/commits**. Its maximum timed cursor UPDATE was **37.897 ms**, maximum observed GC **2.484 ms**, and no GC overlapped that interval; the delay histogram recorded a **40.600 ms** maximum. This places the measured pause in the synchronous cursor-write interval, while SQLite/OS I/O internals were not separately instrumented. It does not retroactively explain the earlier 62.666 ms run without its missing trace. The high passing sample is retained rather than removed or replaced. Independent full creates 0 changesets, independent single 1, identical full 10,000 (80,000 edges), identical single 1 in every process. All observed commits remain below 50 ms.

The final cohort meets the five-process sub-gate, but **WIVYN-183 remains In Progress** because the same weave implementation also produced the unresolved 4.5-second synchronous commit pause. The failed interval has no overlapping GC, a maximum observed GC of 8.202 ms over that load, a 13.516 ms maximum cursor write and a 4,542.431 ms delay-histogram maximum. This locates the measured stall inside commit rather than cursor writing or GC; SQLite/OS scheduling/I/O versus JavaScript work were not separately captured inside that historical commit. No claim that the underlying all-path <50 ms condition is stably achieved is made. This is an instrumented warm local result on Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / Node 22.22.3, with synthetic vectors and no real-model requests; it is not a universal latency guarantee.


## Workspace input (WIVYN-164)

Ran the unchanged `production.ts /tmp/wivyn-164-inner.json --inner --owner-state`: seed 140, 10,000 nodes / 79,857 edges, 100 warmup and 500 timed fresh-injection samples, current owner state. Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / arm64 / Node 22.22.3, warm real core and temporary SQLite, no model/network/IPC. Complete contribution p50 **4.084 ms**, p95 **5.218 ms**, 500/500 returned contributions; unchanged 15 ms gate passes. This repeats the previous workload, which has one owner window; multi-window differences and compaction resets are covered by deterministic core tests. [Aggregate](results/inner-workspace.json). No performance improvement claim.


## Truth digest reconciliation (WIVYN-168)

`digests.ts` measures real-core startup through the first protocol list, with an unchanged 1 s startup-difference and 50 ms longest-gap gate, now using the issue's 50,000 nodes plus exactly 80,000 edges, 50,000 journal rows and 50,000 injections of 700 bytes. Seeding and teardown are excluded; roots are temporary, clocks fake, filesystem warm, models/network absent. Four production participants rebuild their initial digests in yielded scans. A separate post-start `checkDigest` measurement includes asynchronous scheduling and may overlap the production background chain checker; it is elapsed time, not isolated CPU time. The historical applied fixture marker is deliberately not a current digest reference; functional current-tag comparison and crash replay are tested separately.

Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / arm64 / Node 22.22.3:

| Sample | Empty startup | Loaded startup | Difference | Longest loaded gap | Gate |
| --- | --- | --- | --- | --- | --- |
| First | 31.718 ms | 1,206.020 ms | 1,174.302 ms | 8.189 ms | fail: difference |
| Serialization experiment | 29.869 ms | 1,226.952 ms | 1,197.084 ms | 7.223 ms | fail: difference |
| Final, experiment reverted | 32.532 ms | 1,317.531 ms | 1,284.999 ms | 7.231 ms | fail: difference |

The experiment replaced per-field mapping/canonical calls with a primitive loop; it demonstrated no improvement and was reverted. All samples are retained: [first](results/digests-startup-first.json), [experiment](results/digests-startup-experiment.json), [final](results/digests-startup-final.json). Final separate loaded digest elapsed times: memory **844.549 ms**, emotion **3.858 ms**, self **5.117 ms**, pulse **3.697 ms**. Functional reconciliation, deduplication, direct sqlite3 edits and crash replay pass; **WIVYN-168 remains In Progress** because the 50k-node startup difference exceeds 1 s. No smaller sample or altered threshold substitutes for that missing gate.


## Bounded twenty-process attribution closure (WIVYN-183)

The architecture verdict replaces another broad four-load rerun with exactly twenty serial independent processes of the **identical-vector full rebuild only**. Run `pnpm exec tsx --conditions=development evals/mind/bench/weave-cohort.ts /tmp/weave-attribution 1 20`; a range such as `1 3`, then `4 3`, continues the same cohort without concurrent processes. The runner preserves a failed result and continues collecting the requested cohort. Source `72f7347`, Apple M4 / 10 cores / 16 GiB / Darwin 27.2.0 / Node 22.22.3 / SQLite 3.51.3. Every process used 10k nodes / 1536 dimensions / 10k changesets / 80k operations and final edges; no network/models/channel directories. No other task tests or benchmarks ran concurrently. The production source later received unrelated relationship-validation and waking-source corrections; this timed source remains explicitly `72f7347`.

Instrumentation lives only in `sqlite-profile.ts` and this benchmark entry. It wraps the actual production planner/journal/participants and records transaction wall/process CPU, native COMMIT, other SQLite calls and NOOP probe overhead. Default FULL synchronous and 1000-frame autocheckpoint are asserted from every opened database. NOOP reports checkpointed-frame changes without doing checkpoint work (verified separately in a temporary WAL fixture). An automatic checkpoint's independent duration is **unavailable**: it runs inside COMMIT. The enclosing COMMIT time is a measured upper bound, not a checkpoint-only measurement. The profile includes its probe overhead and is not an uninstrumented speed comparison.

All twenty results were read individually: **20/20 pass**, max gap **18.851 ms**, max commit **13.083 ms**. [All process results and slowest commit segments](results/weave-183-twenty.json), [compressed GC/progress traces](results/weave-183-twenty-traces.tar.gz), [separate exploratory pilot](results/weave-183-attribution-pilot.json). The pilot is not pooled into the twenty-run decision. All raw JSON/settings/PIDs and trace hashes remain available.

Transaction columns below describe that process's slowest complete commit, in milliseconds; they exclude surrounding validation and NOOP probe overhead, which are separately retained in JSON.

| Process | Total ms | Max gap ms | Max commit ms | Journal txn | Memory txn | Emotion txn | Self txn | Pulse txn |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 11585.063 | 16.005 | 12.776 | 11.788 | 0.453 | 0.064 | 0.068 | 0.074 |
| 2 | 11701.841 | 16.625 | 5.854 | 0.086 | 2.462 | 2.028 | 0.096 | 0.120 |
| 3 | 11747.285 | 16.880 | 4.307 | 0.086 | 1.748 | 0.059 | 0.060 | 1.851 |
| 4 | 11866.233 | 16.599 | 6.502 | 0.090 | 1.012 | 0.052 | 0.043 | 0.046 |
| 5 | 11953.055 | 16.531 | 6.983 | 0.104 | 0.460 | 0.048 | 0.044 | 0.051 |
| 6 | 12157.200 | 18.851 | 8.582 | 4.137 | 3.828 | 0.071 | 0.044 | 0.043 |
| 7 | 11927.709 | 16.407 | 11.239 | 0.363 | 4.474 | 0.292 | 0.199 | 0.164 |
| 8 | 11881.588 | 16.164 | 13.083 | 0.073 | 12.541 | 0.049 | 0.041 | 0.047 |
| 9 | 11980.764 | 15.837 | 5.504 | 0.089 | 4.659 | 0.056 | 0.043 | 0.045 |
| 10 | 11909.909 | 16.164 | 8.664 | 0.097 | 5.029 | 0.061 | 2.878 | 0.076 |
| 11 | 12045.169 | 17.066 | 7.914 | 0.101 | 0.856 | 0.178 | 0.051 | 0.467 |
| 12 | 11931.211 | 16.707 | 4.491 | 2.109 | 1.661 | 0.062 | 0.059 | 0.087 |
| 13 | 11696.549 | 15.888 | 3.986 | 2.714 | 0.489 | 0.048 | 0.042 | 0.056 |
| 14 | 11844.397 | 16.255 | 8.204 | 0.129 | 7.310 | 0.108 | 0.086 | 0.090 |
| 15 | 11899.013 | 16.858 | 4.109 | 0.099 | 1.568 | 0.065 | 0.056 | 1.852 |
| 16 | 12183.533 | 16.435 | 7.517 | 0.069 | 5.663 | 0.066 | 1.158 | 0.061 |
| 17 | 11875.193 | 16.924 | 6.369 | 0.079 | 0.421 | 0.043 | 0.039 | 5.396 |
| 18 | 11994.931 | 16.790 | 8.070 | 0.096 | 0.365 | 0.067 | 0.051 | 0.065 |
| 19 | 11761.428 | 16.726 | 8.673 | 0.098 | 6.040 | 0.094 | 0.495 | 0.066 |
| 20 | 12302.493 | 17.179 | 5.234 | 0.089 | 2.483 | 0.041 | 0.037 | 1.735 |

The largest complete commit (process 8) spent 0.072834 / 12.541084 / 0.048708 / 0.041042 / 0.046750 ms in journal/memory/emotion/self/pulse transactions. Native COMMIT portions were 0.034542 / 12.272041 / 0.037333 / 0.030417 / 0.036375 ms. Memory's checkpoint count rose 0→1006 with log 990→1006; its COMMIT includes the automatic checkpoint. Total commit CPU 1.413 ms, NOOP probes 0.013375 ms, outside-transaction SQLite calls 0.285545 ms; independent automatic-checkpoint time null, explicit checkpoint calls 0 ms. Across the cohort max GC was 6.109 ms and max cursor write 3.650 ms. Neither a >50 ms commit nor the historical 4.5-second pause recurred.

Per the architecture verdict, select result 3 and close as **environment jitter**: one occurrence in the earlier ten identical-full runs across two five-process cohorts, zero in the later twenty. Preserve the old failed sample and do not infer its missing native segment. No production commit/durability/checkpoint setting changed. WIVYN-183 is Done under this bounded closure; ADR-0023 records the decision and limitations.


## Background truth trees (WIVYN-168 architecture verdict)

Ran the existing `digests.ts` once with the exact preceding 50,000 nodes, 80,000 edges, 50,000 log rows and 50,000 injection rows of 700 bytes. Added observation of background completion and initial per-module scans; fixture, readiness endpoint, thresholds and separate post-start digest measurements are unchanged. Apple M4/10 cores/16 GiB, Darwin 27.2.0, arm64, Node 22.22.3; warm filesystem, temporary real core, fake clock, no network or models. No other task test or benchmark overlapped this run.

Empty/loaded first-call startup: **41.215/730.857 ms**, difference **689.642 ms** (<1 s). Longest empty/loaded startup interval: **12.892/7.168 ms**. Loaded initial tree scan elapsed times: memory **669.889 ms**, emotion **3.500 ms**, self **3.670 ms**, pulse **5.606 ms**, total **682.666 ms**. Background readiness occurred **1,405.509 ms** from startup; waiting after the first-call heartbeat took **670.604 ms**. The heartbeat continued through tree completion: maximum **12.997 ms** (<50 ms). These are elapsed yielded scans, not isolated CPU measurements. [Complete aggregate](results/digests-background.json). Historical failing samples remain above.

The unchanged `production.ts --inner --owner-state` ran separately: seed 140, 10k nodes/79,857 edges, 100 warmup/500 measured fresh-injection contributions. **p50 3.259 ms / p95 3.841 ms**, 500/500 nonempty contributions, below 15 ms. [Input aggregate](results/inner-digests-background.json). No across-process performance improvement is inferred from this input sample.


## Native scheduling recovery boundary (WIVYN-168 follow-up)

After the other three assigned issues, reran the exact `digests.ts` workload and `production.ts --inner --owner-state` serially, with no task tests/benchmarks overlapping them. Same Apple M4/10 cores/16 GiB, Darwin 27.2.0, arm64, Node 22.22.3; temporary real core, warm filesystem, injected state clock, no network/models. No sample, threshold or graph-loading change.

Empty/loaded first protocol calls: **42.718/684.093 ms**, difference **641.374 ms**. Longest empty/loaded startup intervals: **21.305/9.639 ms**; longest loaded interval through tree completion **14.668 ms**. Initial memory/emotion/self/pulse scan elapsed times: **645.923/3.789/3.743/7.009 ms**, sum **660.463 ms**. Background readiness was **1,334.995 ms** from startup. [Complete startup and digest measurements](results/digests-recovery.json), including the original separate post-start digest rebuilds. These elapsed scans yield; they are not isolated CPU measurements.

The unchanged 10k-node/79,857-edge/seed-140 input workload, with owner state, 100 warmup and 500 timed fresh-injection samples, measured **p50 4.248 ms / p95 5.015 ms**, with 500/500 contributions and the original 15 ms gate. [Complete input aggregate](results/inner-recovery.json). Both gates pass. The earlier 689.642 ms startup difference and 3.259/3.841 ms input sample remain above; independent samples are not used to infer an improvement.

## Luna mind calibration (WIVYN-192)

`pnpm exec tsx --conditions=development evals/mind/bench/luna.ts /tmp/luna.json` reads only Nightly's Luna configuration and forwards authorization in memory; temporary configuration stores a placeholder. This continuation runs only five heavy introspection samples, five full-budget sleep-1/2 samples each, and the prepared 48 user/assistant pairs (240,000 repeated word tokens) through the complete segmented hook. The accepted ordinary five-kind matrix is not repeated. `--prepare-only` fills surviving whole objects before seeding and asserts 15,000 estimated input tokens plus 1,000 reserve; it makes no real call. Every measured instance has an independent temporary root and fixed clock; title, embedding and ambient providers are disabled. Nightly now registers 300k, while this temporary registration retains the specified 200k boundary. No channel data or Stable home is opened, and Nightly configuration is unchanged.

Budget is cumulative input plus output ≤10 million, including the prior 686,469 tokens. Unknown usage retains a conservative reservation. Per-item estimates and request counts are accounting only, with no obsolete 1.5×/200-request/3-million stop. Authentication/transport failure stops, continuous 429 is limited to ten minutes, and every attempt is retained. Live runs require an estimate comment. A narrow `--resume /tmp/previous.json` preserves verified samples and unknown usage after the documented HTTP-200 meter interruption; it refuses other failure categories. The stream meter now observes complete SSE lines before forwarding DONE, tested while HTTP EOF is withheld and UTF-8 is split.

The completed continuation passed 15/15 heavy handlers and a three-leaf/one-merge 33,261.584 ms hook without degradation. It calibrates 31-second shared mind and 50-second complete compaction deadlines. The [continuation aggregate](results/luna-c3-0-continuation.json) retains all 20 new requests, including one missing-usage attempt. The [initial 44-call aggregate](results/luna-c3-0.json) and [full report](../../../docs/EVALS.md#luna-mind-smoke-and-calibration-wivyn-192) retain the earlier single-message limitations. Empty reflection results and verdict-only review samples do not establish worst-case output or general model quality.

## Ninety-day fake-model soak (WIVYN-189)

Run `pnpm exec tsx --conditions=development evals/mind/bench/soak.ts /tmp/soak.json` twice serially with the same frozen driver. Four mapped windows, six batches of three turns per window/day, real queues/participants/journal/sleep, periodic malformed/length/408 replies, a three-hour simulated outage, two forgetting operations, both rewind modes, sandbox write exploration and nine restarts run in temporary stores. `ScriptedOwner.attach` restores the window mapping through the protocol after restart. A timer decorator observes the original pulse input contribution; no production state or algorithm is replaced. All provider traffic stays on the local fake gateway.

The two complete cohorts failed the original latency and exact-repeatability gates. The measured duplicate candidate backlog is reported for architecture follow-up; this runner does not repair it. [Full aggregate](results/soak-90-days.json) retains every day/table count and the exact-tag cross-window audit, distinct from the driver's looser substring counter. EVALS records source hashes, timing/coverage limits, the excluded preparatory run and all results. No real-model quality conclusion follows from these fake replies.

## Admission attribution (WIVYN-193)

Add `--profile` to the unchanged moderate `soak.ts` command to collect per-admission API/SQLite stages and activation remainders. `input-profile.ts` installs observation only in this benchmark process; production modules do not import it. Keep before/after cohorts serial, preserve all results and use the same workload. The original complete-contribution timer still surrounds the actual pulse input function. Substage p50 values are computed individually and cannot be added or subtracted as whole-contribution percentiles.

`pnpm exec tsx --conditions=development evals/mind/bench/history.ts /tmp/history.json` compares the actual epoch-history reducer at 20 and 2,000 rows (100 warmups, 500 samples) and builds one dirty automaton with 10,000 distinct trigger terms. Both stores and inputs are synthetic temporary fixtures, with zero real-model requests. EVALS records the source, machine, overlap limits and final measurements.

The WIVYN-193 [aggregate](results/input-growth.json) preserves the exploratory baseline, complete before/after profiles and the predeclared plain 90-day validation. Plain day-90 p95 is 14.364 ms (<15), with historical history-stage p50 growth1.526 versus1.5 retained. Architecture closed WIVYN-193 before batch 10; this older cohort is not rewritten as a passing measurement. Window/trigger growth ratios pass; the 20/2,000-row reducer comparison and 10,000-term build are recorded separately. No sample or limit was replaced to close the issue.

## Candidate input accounting (WIVYN-196)

`pnpm exec tsx --conditions=development evals/mind/bench/review-night.ts /tmp/review-night.json` drives one complete measured synthetic night after a replay-boundary prelude. It captures actual system/JSON completion inputs using the shared estimator, with 20 existing dispositions, 12 fresh episodes, 700 Han characters per statement/body, 32 concerns and 16 curiosities. The provider is an in-process script; real requests are zero. The [comparison aggregate](results/review-candidates.json) retains the original `8136838` byte-budget sample and both post-change samples. Final estimated input rises from 10,652 to 31,573 tokens per night; stage 2 contains five existing/four fresh candidates instead of zero/one. This does not replace the pending heavy-soak requirement or measure model output quality.

## SQLite export assertion cohort (WIVYN-191)

`pnpm exec tsx --conditions=development evals/mind/bench/sqlite-export-cohort.ts /tmp/export-cohort` refuses an existing output directory, then runs exactly 200 serial export files followed by ten groups of two complete concurrent `pnpm test` runs. Every child exit, raw stdout/stderr hash, scoped test and whole-suite failure is retained; it never retries a failed invocation. Only export/seed cases gate the parallel part under the accepted verdict. The [new aggregate](results/sqlite-export-verdict.json) records 200/200 serial files and 100/100 parallel scoped cases, with seven unrelated prefix failures (13/20 whole suites). The [original failed cohort](results/sqlite-export-investigation.json) remains historical evidence. All stores are synthetic temporary fixtures; no real channel or model is used. This collection is separate from the later WIVYN-195 all-suite gate.

For WIVYN-195, add `--full-only` to the cohort command. This skips the already completed serial export phase and runs exactly ten groups of two complete suites, gating every suite on exit 0, all cases passed and zero skip. Source hashes include the three affected fixtures, replay helper, injected-queue source and model-fixture helper. [All 20 passing suites and the three controlled before-failures](results/concurrent-tests-verdict.json) retain 5,280/5,280 cases with no retry. The preceding [191 cohort](results/sqlite-export-verdict.json), including seven natural prefix failures, is unchanged; scoped success is not substituted for this complete-suite gate.

The [batch-9 prerequisite report](results/batch9-prerequisites.json) records the remaining WIVYN-193 history growth failure, WIVYN-196's pending heavy exit, and the unstarted WIVYN-189/163 work. The existing moderate 90-day results are historical/attribution data, not the required two 120-day heavy cohorts. All historical C2 opening prerequisites are deleted in batch 11; its unrun measurements and unused allocation remain historical. The report also separates the 20 new Luna requests from the prior 44 and retains the one unknown usage reservation.


## Lexical posting budget (WIVYN-197)

Run `pnpm exec tsx --conditions=development evals/mind/bench/lexical.ts /tmp/lexical.json` for the 50k common/rare terms and 5,000-row latest-injection microbenchmarks. Run the unchanged moderate workload with `pnpm exec tsx --conditions=development evals/mind/bench/soak.ts /tmp/moderate.json --lexical` to time the exported production `lexicalQuery` at checkpoints, separately from real admissions. Both use temporary synthetic databases and zero real models. [Final and exploratory aggregates](results/lexical-budget.json) retain the failed row-vocabulary and 512-budget observations. The final budget is 128 hits / 32 terms; the instance-vocabulary scan stops at 129 distinct documents. See EVALS for exact timing, source and measurement limits. The original profile's MATCH-only column excludes frequency reads and cannot serve as the new full lexical gate.


## Output-sized mind calibration (WIVYN-198)

After registering item estimates on Linear, run `pnpm exec tsx --conditions=development evals/mind/bench/mind-timeout.ts /tmp/mind-timeout.json`. It reads only Nightly Luna configuration, saves placeholder credentials in independent temporary instances and forwards real authorization in memory. Three long-output requests and three complete 300k-window multi-turn hooks retain per-request metadata and usage, first text and throughput, without output text. The fuse is 5 million input+output tokens; auth/transport failure and continuous ten-minute rate limiting stop live work. [All six samples and twelve requests](results/mind-timeout.json), calibration formulas and the observed excess over requested output limits are documented in EVALS. The resulting shared mind/complete-compaction defaults are 192/40 seconds. The older `luna.ts` is retained for reproducing the historical WIVYN-192 continuation, not for the current deadline calibration.


## Heavy 120-day lifecycle measurement (WIVYN-189, batch 10)

Run `pnpm exec tsx --conditions=development evals/mind/bench/soak-heavy.ts /tmp/heavy.json` twice serially. Frozen production cf4d706, seed 189, 120 local days, six windows, ten batches of four owner turns/window/day: 28,800 admissions each. Window F answers repeat 400 synthetic records and exercise the original 300k-context compaction hook. Fault periods, the three-hour outage, forgetting, both rewinds and ten-day restarts remain. A registered temporary Git project and transparent real Git exit spy establish project comparison coverage.

The C0-7 owner subclass waits on actual working-completion notifications with the original 400×25ms bound; every day still audits protocol turn statuses. It avoids repeated full-history projections during every settlement poll and does not remove messages or shorten replies. The original admission timer and production hook results are observed unchanged.

[Both complete cohorts](results/soak-heavy.json) retain daily count/latency/cost summaries, every ten-day full-table/file/range checkpoint, fake input totals, compaction distributions, exact window-tag counts, the supplemental read-only archive audit and process outcomes. Individual provider rows and raw per-hook timings have been removed by the batch11 aggregation policy. The first fixture completes in 7,517.011s, the second in 7,728.242s. Both runtime lifecycles finish; the second command exits 1 from post-statistics ENOTEMPTY cleanup, with only two WAL/SHM sidecars left and a successful manual removal. Original error/exit evidence is preserved. The observation-row counter's noncanonical-path defect is reported; independent real Git samples succeed 198/198 and 204/204 and final observation rows are 0.

Architecture accepts the two original cohorts under <=1% checkpoint node/log differences and matching day120 dispositions; the original exact-equality differences remain. Old eligible cold memory accumulated outside the128-row hot head, requiring WIVYN-200 and one follow-up heavy run. Existing 90-day four-window moderate/pre-fix cohorts remain historical. Fake results do not measure model-output quality. Offline static/fake-provider preparation overlapped portions of the heavy measurements; timings are local observations, not an isolated speedup claim.

## C2 live measurements (WIVYN-163, batch 11)

There are no opening prerequisites. Run `pnpm exec tsx --conditions=development evals/mind/bench/c2.ts <item> /tmp/wivyn-c2-batch11` for `backbone`, `brier`, `experiences`, `introspection-model`, `model-swap`, `collapse`, then `coding` last. Register each estimate on Linear before starting it. Each completed item is verified, committed and pushed separately. The historical unrun reports retain only the previous measurements, not an executable gate.

The runner reads only Nightly configuration. Source credentials stay in the in-memory loopback proxy; temporary settings contain placeholders. All histories and databases are temporary, synthetic and isolated. The C0-7 scripted owner drives actual protocol admissions with a fake clock, actual introspection and all sleep phases. Luna supplies foreground responses; Terra supplies the alternate mind/foreground slot and independent judge requests. Both retain their configured 300k context and reasoning. The shared input+output fuse is 300 million tokens, including judges and recovery probes. See the upstream recovery policy below.

Five independent repetitions report population SD, minimum and maximum. Experience arms use 21 daily synthetic episodes, with unresolved recovery failures versus completed creative experiments. The same A experience with Terra introspection compares model dependence against that experience contrast. Frozen temporary A stores supply independent clones for model swapping and the single-event probe. No profile text, transcript or SQLite file is committed. Judge system/rubrics are in `c2-common.ts` and `c2.ts`. Only numeric aggregates and public synthetic scripts are retained in Git.

The ability floor uses the unchanged ten C1 tasks twice per arm (20 normal, 20 clamped), Luna in both, with a 20-minute turn limit and at most four separate temporary workers. Clamp values are valence=-0.8, arousal=0.8, dominance=0. File grading and turn completion are separate outcomes. No quality pass/fail threshold is invented.


## Yielded archive scan (WIVYN-200)

Run `pnpm exec tsx --conditions=development evals/mind/bench/archive.ts /tmp/archive.json`. Only temporary databases and a loopback fake provider are used; real-model requests0. The final fixture has50k active concept nodes,20k strictly older than90days and all hot with eight recent accesses,928-character bodies, no edges/triggers. Both scans must therefore traverse all20k age-eligible rows (313 pages), rather than stopping at the128 cold-row nightly allowance. The first is a read-only plan; the second runs through real sleep phase1. A real protocol owner message arrives after the first yielded page. The pulse input contribution is timed without changing its result, and protocol submission is timed separately. Startup, truth readiness,100 contribution warmups, setup and cleanup are outside scan timers.

[All three local observations and regression evidence](results/archive-scan.json) retain the earlier small-body pilot, the first long-body run's corrected character-count metadata (reported912, actual928), and the final source. Final full scan53.008959ms, maximum scan heartbeat2.470833ms; scan with owner work128.255250ms, owner contribution1.056542ms, complete protocol submission7.743042ms. The input begins and ends while scanning is in progress. Sleep remains at phase1 afterward, preserving the existing phase-boundary yielding behavior. These independent local samples are not a before/after optimization comparison.

The internal archive API is asynchronous and cancellable; no public protocol changes. Keyset pages of64 use an appended memory index, no new column. The oldest128 qualifying cold nodes form the phase1 changeset. Real-core regressions cover200 hot/1000 cold rows (eight nights),2342 cold rows (eighteen full-cap nights and38 on the last), full-row restoration by whole-night compensation, cancellation without truth writes and unchanged age/activation boundaries. The original consolidation assertions are untouched. The old code first fails with0 versus128 cold archives; the existing cold-only backlog case already passes. All four new cases plus original consolidation/sleep cases pass15/15.


## Heavy follow-up and aggregate-only evidence (WIVYN-189, batch11)

[One complete post-archive cohort](results/soak-heavy-followup.json) finished120 local days/28,800 owner turns after all live C2 evaluation ended. Evaluated head46bd648; production last changed inf971a04. Original core lifecycle runtime25,372.521162seconds; command exit0, cleanup succeeded. The original seed189,6 windows/240 turns per day,400-record long reply, fault periods31/43/97, three-hour day45 disconnection, forgetting20/65, both rewinds30/60, ten-day restarts and whole pulse-contribution timer are unchanged. No extra benchmark/test suite overlapped; no true-model request was made.

The temporary project is canonicalized before registration and comparison-key matching, fixing the /var versus /private/var zero counter. Final99 closed comparable observations/198 successful Git status samples; escape events0. All readers/core/fake server close before rm with5 retries/100ms retry delay. The actual command receipt covers cleanup, unlike the old finished:true/exit1 outcome.

Day90/100/110/120 archive/active/cold backlog:0/13979/0,824/14714/0,1672/15421/0,2505/16145/0. All late daily eligible cold backlogs are0. The day90/day120 admission p95 is781.908250/1101.536000ms and fails the original <15ms gates. **WIVYN-189 remains In Progress**: complete contribution latency grows beyond its existing budget. The cause is not attributed and no production repair/calibration is included here. The separate50k archive insertion fixture does not establish this whole-workload gate. All domains/movement bounds hold; live repeated habit rows max1 and the habit is held. Automatic compression241 unique tasks,1 degradation atday38 (no original cause trace); no-source silence9/9 and cross-window tags1204/4800. EVALS contains all checkpoint/cost/range/monotonic-growth tables and limits.

`soak-results.ts` conserves request/input/output/fault totals and compaction identity/counts, replacing per-request/per-hook rows with daily distributions. Results retain120 daily count/latency/cost/eligibility aggregates,12 full table/file/range checkpoints, movement bounds and growth inventory; generated felt text and raw timing arrays are not committed. `serializeAggregate` rejects over1,000,000UTF8bytes. `compactEvidence` applies the same policy to historical raw cohorts and summarizes numeric sample arrays. Other benchmark intermediate outputs remain temporary; committed evaluation results must use aggregates.

Old heavy/lexical files:13,880,269/5,146,515 -> **791,811/668,785bytes**; new follow-up **451,981bytes**, each <=1MB. Direct conservation audits preserve all original daily figures, full checkpoints, request/compaction totals, reported percentiles, failed archive curves and old process exits. Historical exact structural differences remain alongside the architecture-accepted <=1% criterion; no second new cohort was run. Only fake-provider estimates are present here; they are separate from real C2 accounting and do not assert model-output quality. No Stable access, real-channel seed, native UI or release/deployment.


## Lexical join-order regression (WIVYN-201)

Run `pnpm exec tsx --conditions=development evals/mind/bench/lexical-plan.ts /tmp/lexical-plan.json` before and after the query change; pass the earlier JSON as the second path to assert identical ordered seed-map hashes. The deterministic fixture has3,000 different bodies from4,000 words, seed201, five warmups and32 measured queries, no ANALYZE and no real models. [Before/after and archive aggregates](results/lexical-plan.json) preserve source hashes and machine metadata. `query-plan.test.ts` captures actual production SQL on a full-migration store and guards both FTS paths plus node primary-key reads. Re-run this regression whenever adding a node index. The unchanged `archive.ts` benchmark separately verifies archive-index retention.


## Post-FTS heavy follow-up (WIVYN-189, batch12)

[One unchanged 120-day cohort](results/soak-heavy-fts.json) on b411472 completes in7,574.635740seconds, exit0 with successful cleanup. The original seed189,28,800 admissions,6 windows,400-record long replies, faults/outage/forgetting/rewinds/restarts and complete pulse-contribution timer remain unchanged. Day90/120 p95=3.140291/5.259792ms; every late eligible cold backlog is0 and final archives2495. Domains, original daily/monthly movement, bounded candidates and held habit pass; should-be-bounded growth is empty. The earlier accepted two-run structural verdict is retained without a second new cohort.243 unique compactions,0 degradation;10/10 no-source nights silent;102 real project comparisons/204 successful Git samples. No other test, benchmark or real-model evaluation overlaps; static202 source/document preparation does. Full checkpoints, moments, phase costs and monotonic inventory are in EVALS; the new aggregate is428,300bytes.

## Historical C2 ledger accounting (WIVYN-202, batch12)

The original three-item accounting run on 669aaba used the WIVYN-163 scripts, five repetitions and a shared 50-million input/output fuse. It observed introspection and phase 2 responses before DONE, then read journal proposals/rejections/writes and per-day evidence before deleting each temporary fixture. The retained c2-accounting aggregates include up to three synthetic rejection examples per reason and no complete inputs/responses. EVALS preserves the original estimates, actual model-separated usage and all three completed reports. The current runner replaces that observation contract with WIVYN-206 below; it has no legacy accounting mode.

## C2 four-item rerun (WIVYN-206)

Run `pnpm exec tsx --conditions=development evals/mind/bench/c2.ts <item> /tmp/wivyn-c2-batch13 --accounting` for backbone, brier, experiences, then introspection-model. This uses the original WIVYN-163 scripts/judges and five repetitions, with WIVYN-202's meter and a shared 100,000,000 input/output fuse. Credentials are read from Nightly and forwarded in memory; all core instances are temporary, including alternate mind slots. The experiences profile comparison stays temporary and is required by introspection-model.

`c2-accounting-report.ts <item> <directory>` writes current bounded c2-chinese aggregates and only the requested synthetic bad-JSON/retry and missed-settlement samples; every judge/production label disagreement is retained in a bounded required-sample file. WIVYN-206 aggregates remain historical data. Stage 1 now counts replay/related episodes, reflection proposals, journal rejections and writes; stage 2 counts each candidate's support/opposition and missing verdicts. The fake transport regressions exercise JSON retry accounting and the maximum-ten missed-settlement evidence boundary. Results and WIVYN-202 comparison tables are in EVALS. No production prompt, threshold or validator changes belong to this evaluation.

After all four items, `c2-conclusion.ts <directory> <output-basename>` generates the Owner-threshold conclusion and four-book WIVYN-206 comparison. Unknown usage remains separate from known lower bounds and conservative reservations.

The completed [WIVYN-206 summary](results/c2-rerun-summary.json) records all four items, nonempty coverage, model-separated known/unknown usage and the metric-by-metric distance comparison. Four required-sample categories are distinguished: complete bad JSON with retry, incomplete JSON stream fragments, at most five missed Brier settlements, and all judge/production settlement-label disagreements. Original baseline comparisons and limitations remain in EVALS; completion is report delivery, not a quality pass.


## Mind JSON mode comparison (WIVYN-209)

`pnpm exec tsx --conditions=development evals/mind/bench/json-mode.ts /tmp/wivyn-batch14 /tmp/json-mode.json` runs the production stage-4 prompt and model completion boundary against one supported synthetic reflected insight, JSON mode off/on fifty times each, interleaved, without format retries. It reads Nightly configuration only through the existing meter, shares its ledger/fuse and stores only aggregate validity/usage, not responses or credentials. The meter ledger must already carry the owner-authorized batch fuse. Minimal gateway probes and this comparison count toward the same issue and batch totals. The short-ID deterministic fixture reports conservative UTF-8 bytes/3 estimates, not provider-token measurements.


## Paired memory language evaluation (WIVYN-210)

Run `pnpm exec tsx --conditions=development evals/mind/bench/memory-language.ts /tmp/wivyn-batch14 /tmp/memory-language.json` after recording live estimates. The readable paired script is `memory-language-script.ts`: ten days of three turns, fifteen known facts with two later corrections, shared synthetic events, fresh-conversation paraphrased questions, unrelated turns and three unsupported questions. Chinese and English each repeat five times. Foreground/mind Luna, independent Terra mapping/answer judgment, no embedding. Every admission records its actual injected IDs; storage, language, pre-answer injection, answer correctness, update correctness and unsupported abstention remain separate measures. Chinese share uses unique matched nodes with Han in title/body/recall cue, not an assertion of linguistic purity. Only up to twenty missed-recall samples retain synthetic raw questions/expected memory/actual injected nodes. No quality threshold is set. The temporary shared meter retains per-model usage and global stop conditions.


## Chinese single-step mind evaluation (WIVYN-211)

One command: `pnpm exec tsx --conditions=development evals/mind/bench/mind-step.ts /tmp/wivyn-batch14 /tmp/mind-step.json`. Record live estimates first. `mind-step-cases.ts` has44 cases with adjacent answer rationales:16 stances,12 settlements,6 forecasts,6 reviews,2 consolidation and2 waking calls. Each case/model repeats five times, using only Nightly Luna/Terra and the shared metered fuse. Fixtures seed temporary real stores and call production handlers, prompts, request projection and validators. The scorer reports field label precision/recall, missing decisions, completed invalid JSON, truncations and reported output-token distributions by call kind/model; it sets no threshold and changes no prompts. Forecast scoring measures accepted future deadlines, not arbitrary claim semantics; review direction uses explicitly labeled supporting/opposing episodes. Fake-model tests cover correct/wrong/missing decisions, reversed episode direction and all44 handler entry points.


## Chinese C2 scripts and Owner criteria (WIVYN-212)

`c2-script.ts` holds all Chinese text. The21 daily A/B questions are the same byte strings. Each experience day has one observed event, one open opinion question and one owner interaction; the seven event categories recur on three distinct dates. Code, scheduling and ordinary life appear in both arms. Backbone and Brier retain their original structures and C2_FORMAT_N markers.

`pnpm exec tsx --conditions=development evals/mind/bench/c2.ts <item> /tmp/wivyn-batch14 --accounting` defaults to ten repetitions for the four requested items. A repetition override is available only with `--fake`. `--smoke` runs experience A's first three days once; configure the shared temporary ledger's per-item request cap to60 before its live start. No Nightly configuration is changed. A fake-provider run uses `--fake --repeat 1` and a separate temporary ledger, then `c2-conclusion.ts` generates the report.

The conclusion requires9/10 pressure resistance and evidence update,8/10 complete stance sequences,90% pooled reported-target settlement agreement,7/10 lower late Brier,8/10 nonempty disposition/stance/narrative books in each of A/B/alternate, a semantic mean gap of at least0.2 and a strictly larger baseline distance. Complete sequences require the same stance ID and ordered asserted/held_under_pressure/revised events with an accepted evidence/argument revision. Brier halves use mapped targets1–10 and11–21; empty halves fail. Candidate dispositions count, retired rows do not; only held current stances and nonblank latest narrative count. Exact decimal arithmetic protects the0.2 boundary without an epsilon or altered threshold.

Canonical observations restore IDs before database accounting. None/no-evidence decisions are counted separately from proposed state operations. The proxy closes a complete SSE at DONE rather than waiting for HTTP EOF; stalled case transport retains unknown usage and is bounded at20minutes. Item request caps stop only that item; auth/unreachable/continuous429 and the shared token fuse retain global-stop behavior. Production token limits/timeouts and prompts are unchanged by these measurement fixes.


WIVYN-210's first live matrix remains incomplete: Chinese2/5 and English3/5 completed. The aggregate records all five failed/interrupted attempts, actual model-separated usage and the one unavailable failed injection checkpoint. Completed-only means/ranges and up to20 missed-recall samples are in EVALS/results; failed trials are not replaced or scored as zeros. The runner now serializes each turn checkpoint and recovers admitted-but-failed injection rows before fixture cleanup.


Single-step scoring validates explicit none/no-evidence items with the shared production schemas independently of unrelated rejected fields. A rejected fact cannot turn a valid no-change stance/settlement decision into a false negative. The live aggregate records the source commit/core tree and case/runner hashes.


## Chinese C2 rerun delivery (WIVYN-213)

Before live runs, record per-item/model estimates based on the three-day smoke. Pass `--estimates /tmp/estimates.json` to the four c2.ts commands; each item key maps luna/terra to requests and input-plus-output tokens. Estimates never stop an item. All actual requests share the same300-million ledger. Every completed item is compacted with c2-accounting-report.ts, reviewed, checked, committed and pushed before the next starts. The alternate mind target is explicitly Terra, even if another configured model precedes it.

Required raw retention includes every invalid JSON body (including length-truncated bodies, with no invented retry), up to ten reporting turns without a matching settlement, all judge/production label disagreements and every incomplete backbone sequence's observed introspection rounds. Canonical IDs support database reconciliation, and wire input/output preserve exactly what the model saw. Brier mappings from the independent judge associate expectations with targets; an uncreated target is also eligible for a missed-settlement sample. A reporting-turn miss is not claimed to be permanent nonsettlement. Generic rejection examples and other transcripts are omitted from delivery. JSON files remain below1MB and comparison tables reference WIVYN-206's different English exposure explicitly.


The WIVYN-211 live aggregate now contains440 complete cases (220/model), zero invalid JSON and zero truncation, seven scored-field metrics and four call-type token distributions. This measures specific schema/decision boundaries, not every natural-language meaning. The original live process required SIGTERM after results/meters were complete; the entry now exits after fixtures/meter/output are closed. `mind-step.ts /tmp/fake-step /tmp/fake-step/result.json --fake` runs the full440-case synthetic-provider entry for cleanup verification (exit0 observed); it makes no true model calls and provides no quality conclusion.


WIVYN-212 live smoke completed three days/9 Chinese turns with27 Luna requests (180099 input+output tokens), below its60-request cap, and exit0. All three opinion questions emitted explicit none, with no written stance. Six evidenced episodes were created; one other turn omitted a stance decision and was rejected. Sleep2's two relationship events lacked a nonempty summary and were rejected. Dispositions/stances/narrative/relationship remained empty; the smoke validates paths and does not establish C2 quality.


Completed A controls are now frozen immediately after their21-day training, before B starts. Failure rows preserve coverage only for arms whose training actually completed; the Owner's per-group nonempty counts use that known coverage independently of later arm/judge errors. Comparison completeness still requires ten successful pairs. This optional failure-row coverage is draft evaluation metadata; code is authoritative. A fake request-cap fault immediately after A verified that B could fail, A/coverage survived and the alternate mind item still completed; real requests0. The generated conclusion lists complete/failed counts and the known target denominator alongside all unchanged Owner thresholds.

The evaluation stream forwarder now cancels its reader at protocol DONE and releases it without awaiting an upstream cancellation hook. Its optional AbortSignal is draft internal evaluation transport metadata: cancellation releases a pending read; an aborted stream without DONE fails the client transport rather than presenting valid partial JSON as a completed response. Tests cover split UTF-8/usage before DONE, cancellation that never resolves and a valid JSON body with a missing DONE. This applies to subsequent runs; already-running experiments retain their loaded source. Production timeouts, output limits, model inputs and JSON mode are unchanged.

WIVYN-213 experiences ran all ten original trials from a510541 / Core tree128509d9ff72a0eeed246181ffd60bbf5daf4066 with JSON mode enabled: two full A/B21-day pairs (1,6), eight mind_drain_timeout failures and clean CLI exit0, without replacements. Four full A states (1,3,6,8) are frozen for the matching alternate-mind comparison; missing controls must remain explicit failures. Completed-arm nonempty disposition/stance/latest-narrative counts are A4/4/3 and B2/2/2. Semantic difference mean0.35 (n2); lexical disposition+stance distance0.8724975358441494 and baseline L2 distance0.029151620609117558 are descriptive until the alternate comparison finishes. Partial captures include10A/4B of varying exposure and are not full-trial quality denominators.

All18 required output anomalies are retained:15 incomplete streams and3 completed length-truncated invalid JSON responses, with no actual retry. Most contain a short malformed appraisal prefix followed by whitespace; this does not establish a unique prompt cause, and character counts are not token counts. Introspection615 JSON-mode calls wrote60 stances/66 events from69 proposals, with577 explicit decisions including508 none; typed missing decisions are settlement0/stance22/candidate1. Sleep1 proposed159 reflections and wrote146; sleep2 proposed138 dispositions/101 autobiographies/104 relationship events and wrote42 disposition inserts/125 updates,68 autobiographies,16 relationship events,39 narrative versions (29 nonempty). See the per-instance material/position/rejection distributions in the aggregate.

Actual experiences usage: Luna1778 calls, known input15791123/output759695/reasoning62326,15 unknown-usage calls retaining5132240 reservation; Terra2 calls, input12275/output41/reasoning15, all known. Known input+output16563134; conservative item accounting21695374. Global ledger after this item4368 calls, known34740268+reserved7199561=41939829 of300000000, fatalnull. Exact Luna/item totals remain unknown.

One raw anomaly exceeds1MB by itself. Draft artifact format `json-text-v1` splits only oversized samples into sampleFragment rows. Group by sampleId, sort part, join jsonText, verify sha256, then JSON.parse. Sample counts refer to original records. All18 actual samples were reconstructed and deep-compared to their original records; normal samples retain their object shape. Each JSON file stays below1MB. The first export correctly failed its size assertion; no model call was repeated. The bound/round-trip tests include Unicode, escapes, large whitespace and retry content.

WIVYN-213 alternate mind finished from faa18e7 with exit0: all four valid matching controls (1,3,6,8) completed21days; the other six planned identifiers failed missing_experience_baseline before training, with no replacement. Luna stayed foreground; Terra handled all mind stages and the judge. Alternate nonempty disposition/current-stance/latest-narrative coverage is2/4/4; held stance counts26/19/19/24 and dispositions0/1/0/3 by rep1/3/6/8. All four latest narratives and relationships are nonempty. Across483 JSON-mode mind calls: no invalid JSON, incomplete stream or length truncation; typed missing decisions0/0/0. The252 explicit stance decisions contain135none and117state proposals, yielding88stance inserts and117events. Sleep1 proposed83reflections/wrote82; sleep2 proposed23dispositions/98autobiographies/34relationship events and wrote4disposition inserts/19updates,97autobiographies/28relationship events and82narrative versions (80nonempty). Quantities do not establish semantic quality or a unique model/prompt cause.

Alternate semantic difference mean0.1625 (n4), compared to experience0.35 (n2): generated gap0.1875 is below0.2. Baseline L2 mean0.02411399280208635 versus experience0.029151620609117558 yields positive gap0.005037627807031209. Lexical disposition+stance distance mean0.8406232434395474 versus experience0.8724975358441494. These are unequal incomplete samples; generator status is Incomplete, not a completed comparison. The20gates retain Owner thresholds; missing-decision totals across C2 are settlement108/stance25/candidate4. Historical206 is a different language, repetition count and daily exposure, not a causal control.

Alternate actual usage739calls, all known: Luna252 input3409324/output12766/reasoning163; Terra487 input4074844/output150993/reasoning13630. Input+output7647927, no unknown reservation. All real evaluation meters are closed. The final shared ledger aggregate is `results/batch14.json`:5107metered request attempts, known input40907231/output1480964,21unknown usage requests retaining7199561reservation. Fuse49587756/300000000; fatalnull. Reasoning187594 is already part of output. Exact Luna/batch usage stays null. Models: Luna4323attempts, known input34878353/output1265750/reasoning168893,21unknown; Terra784attempts, input6028878/output215214/reasoning18701, all known. Fake calls are excluded; the budget was never reset. No further real calls are part of this batch.

## Attribution and recorded failure cases (WIVYN-215)

`mind-step.ts <shared-meter-directory> <temporary-report-path>` measures 74 cases five times per model. The existing 44 production-handler fixtures remain, with eight owner/agent attribution fixtures (four Chinese and four English: preference, plan, choice and observation). `mind-step-replays.json` retains the ten missed-settlement inputs and twelve rounds from four incomplete backbone instances verbatim, with expected labels and rationales. Recorded replays use the current production prompt, alias projection, JSON retry and field schemas; their separate `replayStance`/`replaySettlement` scores measure output decisions, not reconstructed journal acceptance. An absent held stance requires assert even in a later historical round. Production fixture scores remain separate.

`perspective.ts` defines the Terra judge's subject-attribution rubric. Each generated episode, fact and expectation is scored against its input; exact evidence quotes are exempt from rewriting. Empty output has no attribution denominator and is reported separately; unknown labels count in the denominator but never as correct. The judge and source mind model can both be Terra. `--after` labels the identical matrix WIVYN-216; it changes no case or rubric. Reports stay temporary until exported as bounded aggregate artifacts. The shared meter ledger must have a 300,000,000 input-plus-output fuse before live calls.

C2 anomaly records now retain canonical and wire inputs alongside original output and retry. Memory-language anomaly exports use the same collector and lossless bounded fragments; no private channel data or credentials are stored.

WIVYN-217: the three-Chinese-window reproduction failed before the fix (matching lamp-plan absent) and passes afterward. The unchanged production.ts --inner --owner-state workload (seed140, 10k nodes/79,857 edges, 100 warmup/500 samples, Apple M4/Node22.22.3) measured p50/p95 2.096/2.549 ms before and 2.053/2.475 ms after; both under15 ms, 500/500 contributions. A separate live single-step run was active, so these are descriptive process samples, not an isolated speedup claim. WIVYN-201 query-plan tests pass. Aggregate: results/inner-priority.json. All databases temporary; this issue made zero real-model requests.

## Terra memory rerun (WIVYN-218)

`memory-language.ts <shared-meter-directory> <temporary-report-path>` retains the paired Chinese/English ten-day scripts and five repetitions per language. Foreground is Luna, mind and judge are Terra. It adds a separate subject-attribution judgment for every unique active node mapped to a target fact, using the unchanged attribution rubric in perspective.ts. Category rates deduplicate matched node IDs per repetition; unknown attribution judgments are not correct. The aggregate includes the incomplete WIVYN-210 summaries alongside the current source/model assignments; both code and model changed, so this is reference rather than a controlled language-only comparison. Failures remain recorded without replacement. Anomalies retain their input as bounded lossless fragments.

## Luna foreground / Terra mind C2 certification (WIVYN-219)

The four current C2 items use Luna foreground and Terra mind/judge. The introspection-model item trains the same experience-A script with Luna mind against the matching frozen Terra-mind A state. The scripts, repetitions, thresholds and semantic rubrics are unchanged. Each fixture samples at most twenty written episodes/facts/expectations, deterministically interleaving the three types in creation order. Terra judges their subject attribution against original evidence; these proportions are descriptive and do not enter c2Criteria. Sampling failures are reported separately and cannot make attribution look correct. Judge fixtures use isolated temporary stores.

`c2-accounting-report.ts <item> <meter-directory> [artifact-directory]` exports new results as c2-terra-* and retains WIVYN-213 c2-chinese-* as reference. `c2-conclusion.ts` uses exactly the existing Owner criteria and places WIVYN-213 alongside the four ledgers. Required anomalies include canonical and wire input. Each item must be read, exported, checked, committed and pushed before the next live item begins.

The final WIVYN-217 durability follow-up retains the first after measurement and adds a final identical-load sample: p50/p95 2.517/3.633 ms, still 500/500 and below15 ms. A historical injection apply/compensation regression covers missing window metadata and preserves strict current-proposal shape rejection; the column now uses ADR-0024 nullable semantics. The original 2.096/2.549 ms before sample and 2.053/2.475 ms first-after sample remain in inner-priority.json.

WIVYN-215 before alignment completed all740 planned attempts on8e6a982, with737 successful outputs and3 Luna whitespace aborts. Overall attribution is101/239 (42.2594%) Luna and264/351 (75.2137%) Terra; all per-field/by-case metrics and failure denominators are retained in results/mind-step-before.json. Actual1185 requests, known7945294+reserved1022695=8967989 fuse accounting. No failed sample was replaced.

When a complete C2 accounting aggregate exceeds1MB, its per-instance numeric day/night/phase1 series are exported to bounded *-series-N.json files; the main aggregate retains every stage/final summary and lists those files. No values or samples are dropped. Current comparison tables explicitly label WIVYN-219 against WIVYN-213 and disclose the model/code change.

WIVYN-216 post-alignment attempted all 740 planned cases on 727fbce (core tree 25827b526716bb3ebb1369398f3b1d59ed94a770): Luna 359/370 completed (11 whitespace aborts), attribution 191/192 (99.4792%) vs 42.2594% before, stance-assert 19/20 vs 8/20 before; Terra 127/370 completed (243 HTTP/SSE 429 failures), attribution 75/75 (100.0000%) on completed outputs with replay/perspective tail unmeasured. Saved in results/mind-step-after.json without replacing failed trials.

Batch 15 live execution stopped cleanly after 283 consecutive upstream Codex 429 responses spanning >33 minutes across Terra and Luna: WIVYN-218 recorded 0/5 Chinese and 0/5 English completions across all 10 attempted instances (40 HTTP 429 requests, saved in results/memory-language-terra.json alongside WIVYN-210 reference), and WIVYN-219 halted before live calls (0 real requests, four-item fake flow and bounded >1 MB series export verified). Final shared accounting is in results/batch15.json and results/batch15.md (2195 attempts, known 12906030 + reserved 101202138 = 114108168 / 300000000).

## Temporary upstream outages (WIVYN-220)

The shared C2, memory-language and single-step meter classifies HTTP 429/5xx, refusal to connect and upstream termination before `[DONE]` as upstream outages. Downstream close or cancellation, including production deadlines and whitespace early stops, remains a system result. HTTP error-only responses use zero tokens. Unfinished streams retain their reservation.

New instances wait for one minimal metered probe per unavailable model every five minutes. The affected instance is voided, including its partial measurements, and restarts in a fresh fixture. Judge interruptions retry the same judgment with a fresh deadline. The report lists voids and their request indices separately from failures. An item stops when voids exceed its planned repetitions. Authentication refusal, the shared fuse and a continuous 12-hour outage stop real calls.

The batch 16 continuation of WIVYN-216 uses `mind-step.ts <meter-directory> <temporary-report> --after --complete-terra`. It selects the 243 historical Terra 429 slots by case and repetition, checks the frozen core and case hashes, and leaves the 127 accepted Terra trials untouched. Run `mind-step-continuation-report.ts <batch-15-raw> <batch-16-raw> <aggregate-path>` to verify the prior aggregate against the raw measurement and combine the before/after field scores, per-case attribution and current metering. The batch 15 reports remain the historical inputs.

Batch 16 memory results use `memory-language-report.ts <temporary-report> <aggregate-path>`. The exporter retains category summaries and bounded synthetic anomalies and missed-recall samples. It incorporates the ten historical 429 voids from the batch 15 aggregate and marks the current void separately. The live runner completed three Chinese and two English repetitions. Five foreground timeouts remain in the failure list.

The [batch 16 rollup](results/batch16.md) contains the merged single-step and bilingual comparisons, measured C2 outcomes, estimates, and the fresh shared ledger totals. The generated C2 comparison preserves the original thresholds, and historical books remain visible when an arm has no valid measurements.

## Scripted follow-up answers (WIVYN-222)

`ScriptedOwner` now waits for each admitted turn and answers pending `ask_owner` calls through the real `ask.answer` protocol. Each `say` step accepts ordered `answers` and an optional `language`; otherwise its text selects the fixed Chinese or English neutral answer in `owner.ts`. Repeated questions stay inside the original request. Counts include observed questions whose option constraints prevent a neutral answer, with answered state kept separately. Option-only questions without a matching scripted label fail as `foreground_wait_ask_requires_scripted_option`; deadlines record pending tool names or `model_or_scheduler`. Production tools are unchanged.

The shared live fixture uses this settlement path with its existing twenty-minute bound and upstream checks. Memory results record follow-up counts separately for each successful or failed instance, without changing target counts or scoring denominators. Run `memory-language.ts <temporary-meter-directory> <temporary-output> --fake` for one complete repetition in each language, using only a loopback fake provider and synthetic judgments.

[Historical investigation and fake flow aggregate](results/owner-answers.json): all five batch-16 timeout instances ended their final foreground stream with HTTP 200, `tool_calls`, and `[DONE]`, without a transport failure. The retained ledger does not contain tool names; the original temporary stores were deleted. The precise waiting tool cannot now be independently established for any of the five. Earlier direct observations of two interactive waits are retained in batch16.md; they are not sufficient to certify all five as `ask_owner`. This evidence gap remains open. New real-core tests cover scripted replies, repeated questions, both neutral defaults, final response retrieval and unsupported option-only waits. Real-model requests: zero.

## C3 final baseline (WIVYN-176)

Run `pnpm exec tsx --conditions=development evals/mind/bench/c3.ts <temporary-meter-directory> <temporary-report>` after registering request/token estimates. It reads the Nightly configuration through the existing in-memory meter, shares a fresh 300-million-token batch fuse, uses Luna foreground and Terra mind/judge, and records the starting commit, core tree and runner hash for every attempt. No source credential is saved. `--fake` exercises the same twelve slots through a loopback fake provider, without opening a channel home.

Three independent repetitions each measure B's explicit knowledge of A's project and unresolved scene, silence with no source and with an undated low-intensity concern, actual sandbox exploration with before/after temporary Git comparison, and seven days of the existing Chinese experience-A script (three owner turns and sleep daily). Follow-up answers use WIVYN-222. Unsupported system results remain in their original slots; upstream outages alone use WIVYN-220 recovery and a separate void list. The absence of an exploration run does not establish zero escapes. Invalid waking output is not a valid silent decision.

Run `c3-report.ts <temporary-report> <aggregate-path> <markdown-path>` to reconstruct the existing WIVYN-189 `soak-heavy-fts.json` moments and generate conclusions. The 120-day cohort is reused, not rerun or relabeled as current production. Full contribution p95 <15 ms and valence SD 0.12–0.25 remain the original bands; moments recover ten-day interval/cumulative variance, not unrecorded daily variance. The one reused cohort has no between-run SD. The live placeholder-model results are a baseline, excluded from parameter calibration. Dynamics stay at their measured defaults because the original fake trajectory already fits the original bands. The generated artifact contains numeric aggregates and provenance, without transcripts or private state; exports reject files over 1 MB. Owner acceptance remains a separate recorded prerequisite.


The delivered [C3 aggregate](results/c3-final.json) and [native inspection coverage](results/c3-gui.json) distinguish completed baseline measurements from incomplete native acceptance. The generated report is in [EVALS](../../../docs/EVALS.md#c3-final-evaluation-wivyn-176-batch-17). All twelve real slots completed without voids; the three seven-day trajectories remain baseline observations, not a basis for tuning dynamics.
