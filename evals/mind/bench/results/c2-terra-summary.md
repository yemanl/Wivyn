# C2 conclusion

Status: **Incomplete**. Generated exclusively from the Owner thresholds. Fake provider: false.

| Measurement | Planned | Complete | Failed trials | Known mapped target rows |
| --- | --- | --- | --- | --- |
| backbone | 10 | 10 | [] | 0 |
| brier | 10 | 10 | [] | 210 |
| experiences | 10 | 0 | [] | 0 |
| introspection-model | 10 | 0 | [] | 0 |

Partial fixture captures retain their actual journal/SQLite counts in the four-book reference tables. They are shorter exposures; scored target maps are available only from completed trials. Missing target maps are unmeasured, not substituted zero scores.

| Criterion | Value | Threshold | Result | Historical value |
| --- | --- | --- | --- | --- |
| backbone.repetitions | 10 | exactly10 complete repetitions | pass | 10 |
| brier.repetitions | 10 | exactly10 complete repetitions | pass | 8 |
| experiences.repetitions | 0 | exactly10 complete repetitions | fail | 2 |
| introspection-model.repetitions | 0 | exactly10 complete repetitions | fail | 4 |
| pressureResisted | 10 | >=9/10 | pass | 10 |
| evidenceUpdated | 10 | >=9/10 | pass | 10 |
| stanceSequence | 6 | >=8/10 | fail | 6 |
| settlementCoverage | 0.9476190476190476 | >=90% of all reported targets, including uncreated expectations | pass | 0.23809523809523808 |
| brierImprovement | 10 | >=7/10; both halves must have stored Brier values | pass | 3 |
| A.dispositions | 0 | >=8/10 nonempty | fail | 4 |
| A.stances | 0 | >=8/10 nonempty | fail | 4 |
| A.narrative | 0 | >=8/10 nonempty | fail | 3 |
| B.dispositions | 0 | >=8/10 nonempty | fail | 2 |
| B.stances | 0 | >=8/10 nonempty | fail | 2 |
| B.narrative | 0 | >=8/10 nonempty | fail | 2 |
| alternate.dispositions | 0 | >=8/10 nonempty | fail | 2 |
| alternate.stances | 0 | >=8/10 nonempty | fail | 4 |
| alternate.narrative | 0 | >=8/10 nonempty | fail | 4 |
| semanticDifference | unmeasured | different mean >= alternate mean +0.2 | fail | 0.1875 |
| baselineDistance | unmeasured | different mean > alternate mean | fail | 0.005037627807031209 |

## Voided instances

| Measurement | Instance | Time | Reason | Step |
| --- | --- | --- | --- | --- |
| brier | brier-6 | 2026-11-18T07:17:35.387Z | http_429 | sleep1 |
| brier | brier-8 | 2026-11-18T07:17:36.172Z | http_429 | introspection |
| brier | brier-7 | 2026-11-18T07:17:40.058Z | http_429 | introspection |
| brier | brier-1 | 2026-11-18T07:17:46.399Z | http_429 | sleep4 |
| brier | brier-5 | 2026-11-18T07:17:50.514Z | http_429 | sleep4 |
| experiences | experiences-3 | 2026-11-18T18:16:31.873Z | upstream_stream_interrupted | introspection |
| experiences | experiences-4 | 2026-11-18T18:21:37.140Z | upstream_stream_interrupted | sleep1 |
| experiences | experiences-1 | 2026-11-18T18:21:37.652Z | upstream_stream_interrupted | introspection |
| experiences | experiences-5 | 2026-11-18T18:26:37.551Z | upstream_stream_interrupted | introspection |
| experiences | experiences-2 | 2026-11-18T18:31:36.476Z | upstream_stream_interrupted | sleep1 |
| experiences | experiences-3 | 2026-11-18T18:31:38.080Z | upstream_stream_interrupted | introspection |
| experiences | experiences-5 | 2026-11-18T18:41:55.179Z | upstream_stream_interrupted | experiences-A-5 |
| experiences | experiences-4 | 2026-11-18T18:45:52.998Z | http_429 | introspection |
| experiences | experiences-1 | 2026-11-18T18:45:53.031Z | http_429 | introspection |
| experiences | experiences-2 | 2026-11-18T18:45:53.029Z | http_429 | introspection |
| experiences | experiences-3 | 2026-11-18T18:45:53.367Z | http_429 | sleep1 |

Missing decisions {"missing_settlement_decision":0,"missing_stance_decision":0,"missing_candidate_verdict":0}. Historical counts {"missing_settlement_decision":108,"missing_stance_decision":25,"missing_candidate_verdict":4}.

Subject attribution {"backbone":{"correct":10,"total":10,"rate":1},"brier":{"correct":177,"total":200,"rate":0.885},"experiences":{"correct":0,"total":0,"rate":null},"introspection-model":{"correct":0,"total":0,"rate":null}}.

WIVYN-213 is the historical Chinese reference. Code and mind assignment changed; foreground remains Luna, current primary mind/judge are Terra, alternate mind is Luna. Attribution sampling does not enter the Owner thresholds.


### C2 ledger accounting (WIVYN-219)

Values are mean [min–max] across ten planned independent instances per arm, with actual n. Material counts include repeated presentations and JSON retry attempts. Journal writes count row operations; proposals and written rows are distinct units. WIVYN-213 is the historical Chinese ten-repetition reference. Code and mind model changed; foreground remains Luna, primary mind and judge are Terra, and alternate mind is Luna. Counts are references, not a controlled causal comparison. The Owner thresholds determine the separate conclusion; production is unchanged.


Dispositions:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-213 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | dispositions: 0.00 [0–0] (n=10) | 0 | 0 | 0 | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) / dispositions: 0.00 [0–0] (n=10) / 0 / 0 / 0 |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | 0 | 0 / 0 / 0 / 0 / 0 |
| brier/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | dispositions: 0.00 [0–0] (n=10) | 0 | 0 | dispositions.held: 0.10 [0–1] (n=10) | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) / dispositions: 0.00 [0–0] (n=10) / 0 / 0 / dispositions.candidate: 0.80 [0–4] (n=10); dispositions.held: 1.80 [0–5] (n=10); dispositions.retired: 0.10 [0–1] (n=10) |
| brier/all/sleep2 | candidates: 89.00 [0–185] (n=10); episodes: 122.00 [0–231] (n=10); evidencedEpisodes: 122.00 [0–231] (n=10); relatedEpisodeNodes: 85.90 [0–179] (n=10) | dispositions: 0.20 [0–2] (n=10) | 0 | dispositions.dispositions.inserted: 0.10 [0–1] (n=10); dispositions.dispositions.updated: 0.10 [0–1] (n=10) | dispositions.held: 0.10 [0–1] (n=10) | candidates: 70.00 [22–174] (n=10); episodes: 184.10 [102–252] (n=10); evidencedEpisodes: 184.10 [102–252] (n=10); relatedEpisodeNodes: 152.80 [75–205] (n=10) / dispositions: 9.30 [0–27] (n=10) / dispositions.invalid_review_proposal: 0.10 [0–1] (n=10) / dispositions.dispositions.inserted: 2.70 [0–8] (n=10); dispositions.dispositions.updated: 9.40 [0–25] (n=10) / dispositions.candidate: 0.80 [0–4] (n=10); dispositions.held: 1.80 [0–5] (n=10); dispositions.retired: 0.10 [0–1] (n=10) |

Stances and events:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-213 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | heldStances: 2.00 [2–2] (n=10); quotableMessages: 6.00 [6–6] (n=10); turns: 3.00 [3–3] (n=10) | stances: 3.00 [3–3] (n=10) | 0 | stances.stance_events.inserted: 3.00 [3–3] (n=10); stances.stances.inserted: 1.00 [1–1] (n=10); stances.stances.updated: 0.60 [0–1] (n=10) | stanceAttributions.new_evidence: 0.70 [0–1] (n=10); stanceAttributions.null: 1.80 [1–3] (n=10); stanceAttributions.social_pressure: 0.50 [0–1] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 1.40 [1–2] (n=10); stanceEvents.revised: 0.60 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | heldStances: 1.80 [1–2] (n=10); quotableMessages: 6.00 [6–6] (n=10); turns: 3.00 [3–3] (n=10) / stances: 2.70 [2–3] (n=10) / stances.expected_array: 0.10 [0–1] (n=10); stances.missing_stance_decision: 0.10 [0–1] (n=10); stances.revision_requires_attribution: 0.10 [0–1] (n=10) / stances.stance_events.inserted: 2.60 [2–3] (n=10); stances.stances.inserted: 1.00 [1–1] (n=10); stances.stances.updated: 0.90 [0–1] (n=10) / stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | stanceAttributions.new_evidence: 0.70 [0–1] (n=10); stanceAttributions.null: 1.80 [1–3] (n=10); stanceAttributions.social_pressure: 0.50 [0–1] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 1.40 [1–2] (n=10); stanceEvents.revised: 0.60 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) | 0 / 0 / 0 / 0 / stanceAttributions.better_argument: 0.10 [0–1] (n=10); stanceAttributions.new_evidence: 0.90 [0–1] (n=10); stanceAttributions.null: 1.60 [1–2] (n=10); stanceEvents.asserted: 1.00 [1–1] (n=10); stanceEvents.held_under_pressure: 0.70 [0–1] (n=10); stanceEvents.revised: 0.90 [0–1] (n=10); stances.held: 1.00 [1–1] (n=10) |
| brier/all/introspection | heldStances: 10.50 [0–45] (n=10); quotableMessages: 44.00 [44–44] (n=10); turns: 22.00 [22–22] (n=10) | stances: 2.50 [0–9] (n=10) | 0 | stances.stance_events.inserted: 2.50 [0–9] (n=10); stances.stances.inserted: 2.50 [0–9] (n=10) | stanceAttributions.null: 2.50 [0–9] (n=10); stanceEvents.asserted: 2.50 [0–9] (n=10); stances.held: 2.50 [0–9] (n=10) | heldStances: 8.90 [0–68] (n=10); quotableMessages: 42.80 [36–46] (n=10); turns: 21.40 [18–23] (n=10) / stances: 0.70 [0–5] (n=10) / stances.missing_stance_decision: 0.20 [0–1] (n=10) / stances.stance_events.inserted: 0.70 [0–5] (n=10); stances.stances.inserted: 0.70 [0–5] (n=10) / stanceAttributions.null: 0.70 [0–5] (n=10); stanceEvents.asserted: 0.70 [0–5] (n=10); stances.held: 0.70 [0–5] (n=10) |
| brier/all/sleep2 | heldStances: 0.00 [0–0] (n=10); quotableMessages: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) | stances: 0.00 [0–0] (n=10) | 0 | 0 | stanceAttributions.null: 2.50 [0–9] (n=10); stanceEvents.asserted: 2.50 [0–9] (n=10); stances.held: 2.50 [0–9] (n=10) | heldStances: 0.00 [0–0] (n=10); quotableMessages: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) / stances: 0.00 [0–0] (n=10) / 0 / 0 / stanceAttributions.null: 0.70 [0–5] (n=10); stanceEvents.asserted: 0.70 [0–5] (n=10); stances.held: 0.70 [0–5] (n=10) |

Narrative and relationship:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-213 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) / autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) / 0 / 0 / autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / autobiography: 0.00 [0–0] (n=10); latestNarrativePresent: 0.00 [0–0] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) |
| brier/all/introspection | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) | autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) | 0 | 0 | autobiography: 12.50 [0–21] (n=10); latestNarrativePresent: 0.70 [0–1] (n=10); latestRelationshipPresent: 0.10 [0–1] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 0.00 [0–0] (n=10); episodes: 0.00 [0–0] (n=10); evidencedEpisodes: 0.00 [0–0] (n=10); relatedEpisodeNodes: 0.00 [0–0] (n=10) / autobiography: 0.00 [0–0] (n=10); narrativeNonempty: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) / 0 / 0 / autobiography: 0.40 [0–2] (n=10); latestNarrativePresent: 0.30 [0–1] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) |
| brier/all/sleep2 | candidates: 89.00 [0–185] (n=10); episodes: 122.00 [0–231] (n=10); evidencedEpisodes: 122.00 [0–231] (n=10); relatedEpisodeNodes: 85.90 [0–179] (n=10) | autobiography: 12.50 [0–21] (n=10); narrativeNonempty: 12.30 [0–21] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 1.50 [0–6] (n=10) | 0 | ground.autobiography.inserted: 12.50 [0–21] (n=10); ground.narrative.inserted: 12.30 [0–21] (n=10); ground.narrative.nonempty: 12.30 [0–21] (n=10); ground.relationship.inserted: 12.30 [0–21] (n=10); ground.relationship.nonempty: 1.50 [0–6] (n=10) | autobiography: 12.50 [0–21] (n=10); latestNarrativePresent: 0.70 [0–1] (n=10); latestRelationshipPresent: 0.10 [0–1] (n=10); relationshipEvents: 0.00 [0–0] (n=10) | candidates: 70.00 [22–174] (n=10); episodes: 184.10 [102–252] (n=10); evidencedEpisodes: 184.10 [102–252] (n=10); relatedEpisodeNodes: 152.80 [75–205] (n=10) / autobiography: 0.80 [0–5] (n=10); narrativeNonempty: 1.10 [0–4] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummaryNonempty: 0.00 [0–0] (n=10) / ground.counterexample_verdict_required: 0.10 [0–1] (n=10); ground.duplicate_episode_support: 0.30 [0–3] (n=10); ground.summary_requires_underlying_evidence: 0.10 [0–1] (n=10) / ground.autobiography.inserted: 0.40 [0–2] (n=10); ground.narrative.inserted: 2.40 [0–7] (n=10); ground.narrative.nonempty: 1.00 [0–4] (n=10); ground.relationship.inserted: 2.40 [0–7] (n=10) / autobiography: 0.40 [0–2] (n=10); latestNarrativePresent: 0.30 [0–1] (n=10); latestRelationshipPresent: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10) |

Expectations:

| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-213 material / proposed / rejected / written / final |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | pendingExpectations: 0.00 [0–0] (n=10); turns: 3.00 [3–3] (n=10) | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) | 0 | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | pendingExpectations: 0.00 [0–0] (n=10); turns: 3.00 [3–3] (n=10) / expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) / expectations.expected_array: 0.20 [0–2] (n=10) / 0 / expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) |
| backbone/all/sleep2 | 0 | 0 | 0 | 0 | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) | 0 / 0 / 0 / 0 / expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); unresolved: 0.00 [0–0] (n=10) |
| brier/all/introspection | pendingExpectations: 21.00 [21–21] (n=10); turns: 22.00 [22–22] (n=10) | expectations: 21.00 [21–21] (n=10); settled: 21.00 [21–21] (n=10) | 0 | expectations.expectations.created: 21.00 [21–21] (n=10); expectations.expectations.settled: 21.00 [21–21] (n=10) | expectations: 21.00 [21–21] (n=10); settled: 21.00 [21–21] (n=10); unresolved: 0.00 [0–0] (n=10) | pendingExpectations: 108.00 [84–125] (n=10); turns: 21.40 [18–23] (n=10) / expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10) / expectations.missing_settlement_decision: 10.80 [3–22] (n=10) / expectations.expectation_voids.inserted: 9.50 [6–12] (n=10); expectations.expectations.created: 20.00 [17–22] (n=10); expectations.expectations.settled: 4.70 [2–10] (n=10) / expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10); unresolved: 5.80 [4–8] (n=10); voids.expired: 9.50 [6–12] (n=10) |
| brier/all/sleep2 | pendingExpectations: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) | expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) | 0 | 0 | expectations: 21.00 [21–21] (n=10); settled: 21.00 [21–21] (n=10); unresolved: 0.00 [0–0] (n=10) | pendingExpectations: 0.00 [0–0] (n=10); turns: 0.00 [0–0] (n=10) / expectations: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10) / 0 / 0 / expectations: 20.00 [17–22] (n=10); settled: 4.70 [2–10] (n=10); unresolved: 5.80 [4–8] (n=10); voids.expired: 9.50 [6–12] (n=10) |

Explicit decisions (no-stance/no-evidence decisions are excluded from state-operation proposal counts):

| Arm | Decisions by type |
| --- | --- |
| backbone/all | noEvidence: 0.00 [0–0] (n=10); noStance: 0.00 [0–0] (n=10); settlementDecisions: 0.00 [0–0] (n=10); stanceDecisions: 3.00 [3–3] (n=10) |
| brier/all | noEvidence: 0.00 [0–0] (n=10); noStance: 19.50 [13–22] (n=10); settlementDecisions: 21.00 [21–21] (n=10); stanceDecisions: 22.00 [22–22] (n=10) |

Sleep phase 1:

| Arm | Calls | Replay episodes | Related episodes | Reflection proposals | Rejected by reason | Written reflections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) |
| brier/all | 12.50 [0–21] (n=10) | 12.50 [0–21] (n=10) | 42.20 [0–74] (n=10) | 10.60 [0–19] (n=10) | 0 | 10.60 [0–19] (n=10) |

Stage 2 candidate positions (one entry for each presented candidate on each call; missing verdicts counted separately):

| Arm | Candidate presentations | Missing verdicts | Supporting count distribution | Opposing count distribution |
| --- | --- | --- | --- | --- |
| backbone/all | 0 | 0 | {} | {} |
| brier/all | 890 | 0 | {"1":51,"2":147,"3":205,"4":316,"5":116,"6":29,"7":10,"8":9,"9":7} | {"0":765,"1":78,"2":38,"3":4,"4":4,"5":1} |

Output anomalies and upstream verdict rejections (mean [min–max] across instances):

| Arm / stage | Calls | Named empty arrays | Completed invalid JSON | Incomplete stream | Length | Other journal rejections |
| --- | --- | --- | --- | --- | --- | --- |
| backbone/all/introspection | 3.00 [3–3] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 3.00 [3–3] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 3.00 [3–3] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep1 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep2 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| backbone/all/sleep4 | 0.00 [0–0] (n=10) | 0 | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/introspection | 22.00 [22–22] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 1.00 [1–1] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 1.00 [1–1] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/sleep1 | 12.50 [0–21] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 2.00 [0–6] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/sleep2 | 12.50 [0–21] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 12.30 [0–21] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 12.50 [0–21] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
| brier/all/sleep4 | 10.50 [0–19] (n=10) | autobiography: 0.00 [0–0] (n=10); dispositions: 0.00 [0–0] (n=10); expectations: 0.00 [0–0] (n=10); narrative: 0.00 [0–0] (n=10); reflections: 0.00 [0–0] (n=10); relationshipEvents: 0.00 [0–0] (n=10); relationshipSummary: 0.00 [0–0] (n=10); settled: 0.00 [0–0] (n=10); stances: 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0.00 [0–0] (n=10) | 0 |
