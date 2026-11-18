# Batch14 delivery and measurement record

Work covers WIVYN-207 through213 only. Production source froze at tree128509d9ff72a0eeed246181ffd60bbf5daf4066 for213. No native app, protocol package, dependency, release,176or177 changes were made. Stable home was untouched; Nightly configuration was read-only. All trials used synthetic data and isolated core databases. All real meters are closed; no additional real calls are planned for this batch.

| Issue | Delivery / measurement | State |
| --- | --- | --- |
|207|Persisted admission time and offset deadlines; legacy missing admissions do not count as settled runs; real calls0|Done|
|208|Explicit no_evidence/none decisions, complete candidate verdicts and typed missing reasons; cross-night outstanding candidates survive a sleep watermark; real calls0|Done|
|209|JSON object mode, local ID aliases restored before validation and one eligible identical-request retry; Luna bad JSON10/50off versus0/50on;104calls|Done|
|210|Chinese memory prompts/regression and paired language runner; zh2/5 and en3/5complete, no replacements;929calls|In Progress: incomplete matrix|
|211|44Chinese cases ×2models ×5 =440complete; stance precision/recall Luna73.08%/71.25%, Terra95%/95%; settlement85%/100%; valid future deadline and candidate coverage100%|Done|
|212|Chinese21-day three-turn script, preserved event markers/structure,20Owner gates, fake flow proof and27-call real smoke|Done|
|213|Original ten identifiers each; complete backbone10, brier8, experiences2pairs, alternate4; no replacement trials|In Progress: incomplete measurement|

C2 generated status is **Incomplete**. Pressure/evidence10/10 pass; complete stance sequence6/10misses8/10. Brier correctly settled40/168reported targets23.81% among eight completed trials; three improve between mapped target halves. Experience completed-arm nonempty disposition/stance/latest-narrative coverageA4/4/3 andB2/2/2; alternate2/4/4. Missing full measurements are unmeasured, not zero substitutes. Semantic means0.35(n2) and0.1625(n4) give0.1875gap, below0.2. Baseline L2gap0.005037627807031209is positive. Unequal sample counts and changed Chinese/daily exposure prevent a controlled causal claim against206.

C2 typed missing-decision totals: settlement108, stance25, candidate4. Explicit none/no_evidence are decisions, not state proposals. C2 malformed outputs are3completed length-truncated JSON responses and18incomplete streams (3brier+15experiences). Required raw responses are retained without truncation; one oversized sample uses draft json-text-v1 fragments with SHA-256 reconstruction. All18experience anomaly records round-tripped to the originals. Every JSON artifact remains below1MB. No production, model-input, rubric or threshold repair was made to improve213 scores. Evaluation reader cleanup, completed-arm failure coverage and bounded export were corrected and tested separately.

| Model | Metered attempts | Known input | Known output | Known reasoning (already in output) | Unknown calls | Retained reserve |
| --- | --- | --- | --- | --- | --- | --- |
|Luna|4323|34878353|1265750|168893|21|7199561|
|Terra|784|6028878|215214|18701|0|0|
|Total|5107|40907231|1480964|187594|21|7199561|

Known input+output42388195; conservative fuse49587756/300000000; fatalnull. Exact Luna/batch totals are null. Terra exact input+output6244092. Reasoning is never added twice; fake traffic is excluded and budget was never reset. `batch14.json` provides per-issue/item/model details.

WIVYN-211's original process required SIGTERM only after all440results/usage were saved; that original exit was not claimed0. WIVYN-210 includes timeout/incomplete samples and a missing failed-prefix checkpoint. Later CLI cleanup was verified by full fake execution and real212smoke. All four213commands exited0 while recording their failed trials; this operational result is not full measurement completion.

Required verification is typecheck, tests, build and docs. Latest pre-final archive verification was341tests,0fail/skip; final verification is recorded in the final delivery comment. Native/Swift/GUI checks were not run because none of those surfaces changed. All verified commits go directly to main and name their Linear issue. Temporary ledgers, full frozen states, SQLite, credentials and unrelated transcripts are not repository artifacts. No release or deployment was performed.
