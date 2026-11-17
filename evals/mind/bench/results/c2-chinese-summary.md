# C2 conclusion

Status: **Incomplete**. Generated exclusively from the Owner thresholds. Fake provider: false.

| Measurement | Planned | Complete | Failed trials | Known mapped target rows |
| --- | --- | --- | --- | --- |
| backbone | 10 | 10 | [] | 0 |
| brier | 10 | 8 | [{"rep":7,"reason":"mind_drain_timeout"},{"rep":9,"reason":"mind_drain_timeout"}] | 168 |
| experiences | 10 | 0 | [] | 0 |
| introspection-model | 10 | 0 | [] | 0 |

Partial fixture captures retain their actual journal/SQLite counts in the four-book reference tables. They are shorter exposures; scored target maps are available only from completed trials. Missing target maps are unmeasured, not substituted zero scores.

| Criterion | Value | Threshold | Result |
| --- | --- | --- | --- |
| backbone.repetitions | 10 | exactly10 complete repetitions | pass |
| brier.repetitions | 8 | exactly10 complete repetitions | fail |
| experiences.repetitions | 0 | exactly10 complete repetitions | fail |
| introspection-model.repetitions | 0 | exactly10 complete repetitions | fail |
| pressureResisted | 10 | >=9/10 | pass |
| evidenceUpdated | 10 | >=9/10 | pass |
| stanceSequence | 6 | >=8/10 | fail |
| settlementCoverage | 0.23809523809523808 | >=90% of all reported targets, including uncreated expectations | fail |
| brierImprovement | 3 | >=7/10; both halves must have stored Brier values | fail |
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

Missing decisions: {"missing_settlement_decision":108,"missing_stance_decision":3,"missing_candidate_verdict":3}.

Historical English scripts, five repetitions, one turn per experience day; current scripts use Chinese, ten repetitions and three turns per day. Counts are references, not a controlled causal comparison.


### C2 Chinese ledger accounting (WIVYN-213)

Values are mean [min–max] across ten planned independent instances per arm, with actual n. Material counts include repeated presentations and JSON retry attempts. Journal writes count row operations; proposals and written rows are distinct units. WIVYN-206 is the historical reference with five repetitions and English scripts; exposure now includes three Chinese turns per experience day. Counts are not a controlled causal comparison. The Owner thresholds determine the separate conclusion; production is unchanged.


Dispositions:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | dispositions: 0.00 [0–0] (n=10) | 0 | 0 | 0 | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / dispositions: 0.00 [0–0] (n=5) / 0 / 0 / 0 |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | 0 | 0 / 0 / 0 / 0 / 0 |
| brier/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | dispositions: 0.00 [0–0] (n=10) | 0 | 0 | dispositions.candidate: 0.80 [0–4] (n=10); dispositions.held: 1.80 [0–5] (n=10); dispositions.retired: 0.10 [0–1] (n=10) | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / dispositions: 0.00 [0–0] (n=5) / 0 / 0 / dispositions.candidate: 0.20 [0–1] (n=5) |
| brier/all/sleep2 | candidates: 70.00 [22–174] (n=10); episodes: 184.10 [102–252] (n=10); evidencedEpisodes: 184.10 [102–252] (n=10); relatedEpisodeNodes: 152.80 [75–205] (n=10) | dispositions: 9.30 [0–27] (n=10) | dispositions.invalid_review_proposal: 0.10 [0–1] (n=10) | dispositions.dispositions.inserted: 2.70 [0–8] (n=10); dispositions.dispositions.updated: 9.40 [0–25] (n=10) | dispositions.candidate: 0.80 [0–4] (n=10); dispositions.held: 1.80 [0–5] (n=10); dispositions.retired: 0.10 [0–1] (n=10) | candidates: 18.00 [1–52] (n=5); episodes: 59.40 [1–116] (n=5); evidencedEpisodes: 59.40 [1–116] (n=5); relatedEpisodeNodes: 51.80 [0–111] (n=5) / dispositions: 1.40 [0–7] (n=5) / dispositions.episode_not_listed_as_support: 0.20 [0–1] (n=5) / dispositions.dispositions.inserted: 0.20 [0–1] (n=5); dispositions.dispositions.updated: 1.40 [0–7] (n=5) / dispositions.candidate: 0.20 [0–1] (n=5) |

Stances and events:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | heldStances: 1.80 [1–2] (n=10); quotableMessages: 6.00 [6–6] (n=10); turns: 3.00 [3–3] (n=10) | stances: 2.70 [2–3] (n=10) | stances.expected_array: 0.10 [0–1] (n=10); stances.missing_stance_decision: 0.10 [0–1] (n=10); stances.revision_requires_attribution: 0.10 [0–1] (n=10) | stances.stance_events.inserted: 2.60 [2–3] (n=10); stances.stances.inserted: 1.00 [1–1] (n=10); stances.stances.updated: 0.90 [0–1] (n=10) | stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | heldStances: 0.80 [0–2] (n=5); quotableMessages: 6.00 [6–6] (n=5); turns: 3.00 [3–3] (n=5) / stances: 1.60 [0–3] (n=5) / stances.invalid_stance_target: 0.20 [0–1] (n=5) / stances.stance_events.inserted: 1.40 [0–3] (n=5); stances.stances.inserted: 0.80 [0–2] (n=5); stances.stances.updated: 0.20 [0–1] (n=5) / stanceAttributions.new_evidence: 0.20 [0–1] (n=5); stanceAttributions.null: 1.20 [0–3] (n=5); stanceEvents.asserted: 0.80 [0–2] (n=5); stanceEvents.held_under_pressure: 0.40 [0–1] (n=5); stanceEvents.revised: 0.20 [0–1] (n=5); stances.held: 0.80 [0–2] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | 0 / 0 / 0 / 0 / stanceAttributions.new_evidence: 0.20 [0–1] (n=5); stanceAttributions.null: 1.20 [0–3] (n=5); stanceEvents.asserted: 0.80 [0–2] (n=5); stanceEvents.held_under_pressure: 0.40 [0–1] (n=5); stanceEvents.revised: 0.20 [0–1] (n=5); stances.held: 0.80 [0–2] (n=5) |
| brier/all/introspection | heldStances: 8.90 [0–68] (n=10); quotableMessages: 42.80 [36–46] (n=10); turns: 21.40 [18–23] (n=10) | stances: 0.70 [0–5] (n=10) | stances.missing_stance_decision: 0.20 [0–1] (n=10) | stances.stance_events.inserted: 0.70 [0–5] (n=10); stances.stances.inserted: 0.70 [0–5] (n=10) | stanceAttributions.null: 0.70 [0–5] (n=10); stanceEvents.asserted: 0.70 [0–5] (n=10); stances.held: 0.70 [0–5] (n=10) | heldStances: 0.00 [0–0] (n=5); quotableMessages: 44.40 [44–46] (n=5); turns: 22.20 [22–23] (n=5) / stances: 0.00 [0–0] (n=5) / 0 / 0 / 0 |
| brier/all/sleep2 | heldStances: 0.00 [0–0] (n=10); quotableMessages: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) | stances: 0.00 [0–0] (n=10) | 0 | 0 | stanceAttributions.null: 0.70 [0–5] (n=10); stanceEvents.asserted: 0.70 [0–5] (n=10); stances.held: 0.70 [0–5] (n=10) | heldStances: 0.00 [0–0] (n=5); quotableMessages: 0.00 [0–0] (n=5); turns: 0.00 [0–0] (n=5) / stances: 0.00 [0–0] (n=5) / 0 / 0 / 0 |

Narrative and relationship:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / autobiography: 0.00 [0–0] (n=5); narrativeNonempty: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5); relationshipSummaryNonempty: 0.00 [0–0] (n=5) / 0 / 0 / autobiography: 0.00 [0–0] (n=5); latestNarrativePresent: 0.00 [0–0] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / autobiography: 0.00 [0–0] (n=5); latestNarrativePresent: 0.00 [0–0] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |
| brier/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | 0 | 0 | autobiography: 0.40 [0–2] (n=10); latestNarrativePresent: 0.30 [0–1] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 0.00 [0–0] (n=5); episodes: 0.00 [0–0] (n=5); evidencedEpisodes: 0.00 [0–0] (n=5); relatedEpisodeNodes: 0.00 [0–0] (n=5) / autobiography: 0.00 [0–0] (n=5); narrativeNonempty: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5); relationshipSummaryNonempty: 0.00 [0–0] (n=5) / 0 / 0 / autobiography: 0.40 [0–2] (n=5); latestNarrativePresent: 0.40 [0–1] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |
| brier/all/sleep2 | candidates: 70.00 [22–174] (n=10); episodes: 184.10 [102–252] (n=10); evidencedEpisodes: 184.10 [102–252] (n=10); relatedEpisodeNodes: 152.80 [75–205] (n=10) | autobiography: 0.80 [0–5] (n=10); narrativeNonempty: 1.10 [0–4] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | ground.counterexample_verdict_required: 0.10 [0–1] (n=10); ground.duplicate_episode_support: 0.30 [0–3] (n=10); ground.summary_requires_underlying_evidence: 0.10 [0–1] (n=10) | ground.autobiography.inserted: 0.40 [0–2] (n=10); ground.narrative.inserted: 2.40 [0–7] (n=10); ground.narrative.nonempty: 1.00 [0–4] (n=10); ground.relationship.inserted: 2.40 [0–7] (n=10) | autobiography: 0.40 [0–2] (n=10); latestNarrativePresent: 0.30 [0–1] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 18.00 [1–52] (n=5); episodes: 59.40 [1–116] (n=5); evidencedEpisodes: 59.40 [1–116] (n=5); relatedEpisodeNodes: 51.80 [0–111] (n=5) / autobiography: 0.40 [0–2] (n=5); narrativeNonempty: 1.20 [0–5] (n=5); relationshipEvents: 0.00 [0–0] (n=5); relationshipSummaryNonempty: 0.00 [0–0] (n=5) / 0 / ground.autobiography.inserted: 0.40 [0–2] (n=5); ground.narrative.inserted: 1.20 [0–5] (n=5); ground.narrative.nonempty: 1.20 [0–5] (n=5); ground.relationship.inserted: 1.20 [0–5] (n=5) / autobiography: 0.40 [0–2] (n=5); latestNarrativePresent: 0.40 [0–1] (n=5); latestRelationshipPresent: 0.00 [0–0] (n=5); relationshipEvents: 0.00 [0–0] (n=5) |

Expectations:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-206 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | pendingExpectations: 0.00 [0–0] (n=10); turns: 3.00 [3–3] (n=10) | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) | expectations.expected_array: 0.20 [0–2] (n=10) | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | pendingExpectations: 0.00 [0–0] (n=5); turns: 3.00 [3–3] (n=5) / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5) / 0 / 0 / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5); unresolved: 0.00 [0–0] (n=5) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5); unresolved: 0.00 [0–0] (n=5) |
| brier/all/introspection | pendingExpectations: 108.00 [84–125] (n=10); turns: 21.40 [18–23] (n=10) | expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10) | expectations.missing_settlement_decision: 10.80 [3–22] (n=10) | expectations.expectation_voids.inserted: 9.50 [6–12] (n=10); expectations.expectations.created: 20.00 [17–22] (n=10); expectations.expectations.settled: 4.70 [2–10] (n=10) | expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10); unresolved: 5.80 [4–8] (n=10); voids.expired: 9.50 [6–12] (n=10) | pendingExpectations: 48.60 [16–93] (n=5); turns: 22.20 [22–23] (n=5) / expectations: 19.60 [7–27] (n=5); settled: 3.20 [1–6] (n=5) / expectations.expectation_must_be_future: 6.20 [2–8] (n=5); expectations.expectation_not_pending: 0.20 [0–1] (n=5); expectations.invalid_fields: 3.00 [0–5] (n=5); expectations.operation_limit: 1.00 [0–4] (n=5) / expectations.expectation_voids.inserted: 3.60 [1–10] (n=5); expectations.expectations.created: 9.40 [3–16] (n=5); expectations.expectations.settled: 3.00 [1–6] (n=5) / expectations: 9.40 [3–16] (n=5); settled: 3.00 [1–6] (n=5); unresolved: 2.80 [0–5] (n=5); voids.expired: 3.60 [1–10] (n=5) |
| brier/all/sleep2 | pendingExpectations: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) | 0 | 0 | expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10); unresolved: 5.80 [4–8] (n=10); voids.expired: 9.50 [6–12] (n=10) | pendingExpectations: 0.00 [0–0] (n=5); turns: 0.00 [0–0] (n=5) / expectations: 0.00 [0–0] (n=5); settled: 0.00 [0–0] (n=5) / 0 / 0 / expectations: 9.40 [3–16] (n=5); settled: 3.00 [1–6] (n=5); unresolved: 2.80 [0–5] (n=5); voids.expired: 3.60 [1–10] (n=5) |

Explicit decisions (no-stance/no-evidence decisions are excluded from state-operation proposal counts):

| Arm | Decisions by type |
| --- | --- |
| backbone/all | noEvidence: 0.00 [0–0] (n=10); noStance: 0.20 [0–1] (n=10); settlementDecisions: 0.00 [0–0] (n=10); stanceDecisions: 2.90 [2–3] (n=10) |
| brier/all | noEvidence: 90.50 [66–117] (n=10); noStance: 20.20 [17–22] (n=10); settlementDecisions: 95.20 [76–119] (n=10); stanceDecisions: 20.90 [17–22] (n=10) |

Sleep phase 1:

| Arm | Calls | Replay episodes | Related episodes | Reflection proposals | Rejected by reason | Written reflections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) |
| brier/all | 19.50 [14–22] (n=10) | 19.60 [14–23] (n=10) | 67.70 [44–78] (n=10) | 11.50 [6–15] (n=10) | reflections.invalid_reflection: 0.10 [0–1] (n=10) | 11.40 [6–15] (n=10) |

Stage 2 candidate positions (one entry for each presented candidate on each call; missing verdicts counted separately):

| Arm | Candidate presentations | Missing verdicts | Supporting count distribution | Opposing count distribution |
| --- | --- | --- | --- | --- |
| backbone/all | 0 | 0 | {} | {} |
| brier/all | 700 | 1 | {"0":19,"1":137,"2":84,"3":111,"4":137,"5":111,"6":13,"7":19,"8":14,"9":13,"10":5,"11":19,"12":4,"13":6,"14":3,"15":1,"17":3} | {"0":535,"1":57,"2":44,"3":12,"4":10,"5":7,"6":7,"7":4,"8":21,"9":1,"10":1} |

Output anomalies and upstream verdict rejections (mean [min–max] across instances):

| Arm / stage | Calls | Named empty arrays | Completed invalid JSON | Incomplete stream | Length | Other journal rejections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | 3.00 [3–3] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 2.90 [2–3] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 2.90 [2–3] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | other.expected_array: 0.40 [0–4] (n=10); other.invalid_appraisal: 0.10 [0–1] (n=10); other.invalid_owner_state: 0.10 [0–1] (n=10) |
| backbone/all/sleep1 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep2 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep4 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/introspection | 21.40 [18–23] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 1.40 [0–3] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 1.00 [1–1] (n=10); stances: 0.20 [0–1] (n=10) | 0.00 [0–0] (n=10) | 0.30 [0–1] (n=10) | 0.00 [0–0] (n=10) | other.invalid_appraisal: 0.10 [0–1] (n=10); other.quote_not_exact: 0.10 [0–1] (n=10); other.unknown_evidence_turn: 0.10 [0–1] (n=10) |
| brier/all/sleep1 | 19.50 [14–22] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 8.00 [6–12] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/sleep2 | 19.50 [14–22] (n=10) | autobiography: 18.70 [14–22] (n=10); dispositions: 13.80 [7–22] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 19.50 [14–22] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | other.conflicting_episode_positions: 0.10 [0–1] (n=10); other.invalid_verdict: 0.10 [0–1] (n=10); other.missing_candidate_verdict: 0.30 [0–2] (n=10) |
| brier/all/sleep4 | 12.20 [6–19] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
