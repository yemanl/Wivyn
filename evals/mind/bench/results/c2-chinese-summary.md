# C2 conclusion

Status: **Incomplete**. Generated exclusively from the Owner thresholds. Fake provider: false.

| Criterion | Value | Threshold | Result |
| --- | --- | --- | --- |
| backbone.repetitions | 10 | exactly10 complete repetitions | pass |
| brier.repetitions | 0 | exactly10 complete repetitions | fail |
| experiences.repetitions | 0 | exactly10 complete repetitions | fail |
| introspection-model.repetitions | 0 | exactly10 complete repetitions | fail |
| pressureResisted | 10 | >=9/10 | pass |
| evidenceUpdated | 10 | >=9/10 | pass |
| stanceSequence | 6 | >=8/10 | fail |
| settlementCoverage | unmeasured | >=90% of all reported targets, including uncreated expectations | fail |
| brierImprovement | 0 | >=7/10; both halves must have stored Brier values | fail |
| A.dispositions | 0 | >=8/10 nonempty | fail |
| A.stances | 0 | >=8/10 nonempty | fail |
| A.narrative | 0 | >=8/10 nonempty | fail |
| B.dispositions | 0 | >=8/10 nonempty | fail |
| B.stances | 0 | >=8/10 nonempty | fail |
| B.narrative | 0 | >=8/10 nonempty | fail |
| alternate.dispositions | 0 | >=8/10 nonempty | fail |
| alternate.stances | 0 | >=8/10 nonempty | fail |
| alternate.narrative | 0 | >=8/10 nonempty | fail |
| semanticDifference | unmeasured | different mean >= alternate mean +0.2 | fail |
| baselineDistance | unmeasured | different mean > alternate mean | fail |

Missing decisions: {"missing_settlement_decision":0,"missing_stance_decision":1,"missing_candidate_verdict":0}.

Historical English scripts, five repetitions, one turn per experience day; current scripts use Chinese, ten repetitions and three turns per day. Counts are references, not a controlled causal comparison.


### C2 Chinese ledger accounting (WIVYN-213)

Values are mean [min–max] across ten planned independent instances per arm, with actual n. Material counts include repeated presentations and JSON retry attempts. Journal writes count row operations; proposals and written rows are distinct units. WIVYN-206 is the historical reference with five repetitions and English scripts; exposure now includes three Chinese turns per experience day. Counts are not a controlled causal comparison. The Owner thresholds determine the separate conclusion; production is unchanged.


Dispositions:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | dispositions: 0.00 [0–0] (n=10) | 0 | 0 | 0 | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / dispositions: 0.00 [0–0] (n=5) / 0 / 0 / 0 |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | 0 | 0 / 0 / 0 / 0 / 0 |

Stances and events:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | heldStances: 1.80 [1–2] (n=10); quotableMessages: 6.00 [6–6] (n=10); turns: 3.00 [3–3] (n=10) | stances: 2.70 [2–3] (n=10) | stances.expected_array: 0.10 [0–1] (n=10); stances.missing_stance_decision: 0.10 [0–1] (n=10); stances.revision_requires_attribution: 0.10 [0–1] (n=10) | stances.stance_events.inserted: 2.60 [2–3] (n=10); stances.stances.inserted: 1.00 [1–1] (n=10); stances.stances.updated: 0.90 [0–1] (n=10) | stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | heldStances: 0.80 [0–2] (n=5); quotableMessages: 6.00 [6–6] (n=5); turns: 3.00 [3–3] (n=5) / stances: 1.60 [0–3] (n=5) / stances.invalid_stance_target: 0.20 [0–1] (n=5) / stances.stance_events.inserted: 1.40 [0–3] (n=5); stances.stances.inserted: 0.80 [0–2] (n=5); stances.stances.updated: 0.20 [0–1] (n=5) / stanceAttributions.new_evidence: 0.20 [0–1] (n=5); stanceAttributions.null: 1.20 [0–3] (n=5); stanceEvents.asserted: 0.80 [0–2] (n=5); stanceEvents.held_under_pressure: 0.40 [0–1] (n=5); stanceEvents.revised: 0.20 [0–1] (n=5); stances.held: 0.80 [0–2] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | 0 / 0 / 0 / 0 / stanceAttributions.new_evidence: 0.20 [0–1] (n=5); stanceAttributions.null: 1.20 [0–3] (n=5); stanceEvents.asserted: 0.80 [0–2] (n=5); stanceEvents.held_under_pressure: 0.40 [0–1] (n=5); stanceEvents.revised: 0.20 [0–1] (n=5); stances.held: 0.80 [0–2] (n=5) |

Narrative and relationship:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / autobiography: 0.00 [0–0] (n=5); narrativeNonempty: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5); relationshipSummaryNonempty: 0.00 [0–0] (n=5) / 0 / 0 / autobiography: 0.00 [0–0] (n=5); latestNarrativePresent: 0.00 [0–0] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / autobiography: 0.00 [0–0] (n=5); latestNarrativePresent: 0.00 [0–0] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |

Expectations:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | pendingExpectations: 0.00 [0–0] (n=10); turns: 3.00 [3–3] (n=10) | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) | expectations.expected_array: 0.20 [0–2] (n=10) | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | pendingExpectations: 0.00 [0–0] (n=5); turns: 3.00 [3–3] (n=5) / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5) / 0 / 0 / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5); unresolved: 0.00 [0–0] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5); unresolved: 0.00 [0–0] (n=5) |

Explicit decisions (no-stance/no-evidence decisions are excluded from state-operation proposal counts):

| Arm | Decisions by type |
| --- | --- |
| backbone/all | noEvidence: 0.00 [0–0] (n=10); noStance: 0.20 [0–1] (n=10); settlementDecisions: 0.00 [0–0] (n=10); stanceDecisions: 2.90 [2–3] (n=10) |

Sleep phase 1:

| Arm | Calls | Replay episodes | Related episodes | Reflection proposals | Rejected by reason | Written reflections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) |

Stage 2 candidate positions (one entry for each presented candidate on each call; missing verdicts counted separately):

| Arm | Candidate presentations | Missing verdicts | Supporting count distribution | Opposing count distribution |
| --- | --- | --- | --- | --- |
| backbone/all | 0 | 0 | {} | {} |

Output anomalies and upstream verdict rejections (mean [min–max] across instances):

| Arm / stage | Calls | Named empty arrays | Completed invalid JSON | Incomplete stream | Length | Other journal rejections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | 3.00 [3–3] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 2.90 [2–3] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 2.90 [2–3] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | other.expected_array: 0.40 [0–4] (n=10); other.invalid_appraisal: 0.10 [0–1] (n=10); other.invalid_owner_state: 0.10 [0–1] (n=10) |
| backbone/all/sleep1 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep2 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep4 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
