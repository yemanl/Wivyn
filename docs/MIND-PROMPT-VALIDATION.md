# Mind prompt and validator audit (WIVYN-216)

The validators remain unchanged. This audit distinguishes instructions a model can follow from runtime state checks only code can decide. The English attribution paragraph is shared by introspection, sleep 1/2/4, exploration and both foreground memory-write tools. First-person narration belongs to Wivyn; owner actions retain the owner as subject, including owner expectations. Exact quotes remain unchanged.

| Validator reasons | Existing contract or prompt alignment |
| --- | --- |
| `invalid_introspection_object`, `unknown_field`, `invalid_fields`, `invalid_appraisal`, `invalid_owner_state`, `invalid_scene`, `expected_array` | Introspection already supplies the strict JSON schema. Keep all required arrays and fields, no unknown fields; ordinal values only. |
| `operation_limit` | Now explicitly state 2 episodes, 4 facts, 2 concerns, 1 curiosity, 8 pending settlements, one stance decision per turn; schema supplies field limits. |
| `invalid_memory_proposal`, `invalid_evidence` | Now explicitly state nonempty text at most 4000 characters, 1–8 exact quotes, at most 8 triggers/links. The existing memory schema is authoritative. |
| `unknown_evidence_turn`, `quote_not_exact` | Already require exact nonempty owner/wivyn substring and its actual request ID. Attribution rewriting does not alter quoted evidence. |
| `forgotten_evidence`, `reverted_reflection` | Add explicit reflection barrier explanation; actual tombstones remain private code state. No model judgment can override them. |
| `invalid_supersession_target`, `unexpected_target`, `duplicate_supersession` | Explicitly require add without target, supersede with one active non-episode target, each target changed at most once. |
| `inference_cannot_replace_evidence`, `supersession_requires_later_evidence` | Existing rule retained: inference/reflection cannot replace told/observed knowledge; ordinary supersession requires later evidence. Reflected-to-reflected regeneration remains code-owned. |
| `unknown_link_target` | Explicitly limit links to supplied existing node IDs. |
| `node_not_injected` | Existing rule: `used` contains only injected node IDs actually used in the answer. |
| `invalid_expectation`, `expectation_must_be_future` | Existing confidence 1–3, falsifiable claim and future deadline relative to input.now; new attribution rule names the owner in owner claims. |
| `expectation_not_pending`, `expectation_expired`, `duplicate_settlement` | Existing supplied pending IDs and expiry contract; explicitly prohibit duplicate IDs. Concurrent settlement/expiry remains a runtime check. |
| `settlement_requires_evidence`, `missing_settlement_decision` | Existing one decision for every pending ID, boolean with exact quote or explicit no_evidence. |
| `invalid_stance_target`, `unknown_stance_turn` | Existing assert without target, hold/revise only supplied held ID, actual batch requestId. |
| `stance_requires_evidence`, `revision_requires_attribution`, `social_pressure_cannot_revise` | Existing evidence and revision attribution rules retained; shared attribution paragraph clarifies whose judgment the stance represents. |
| `duplicate_stance_change`, `missing_stance_decision` | Explicitly prohibit two changes to one target; existing one decision per turn retained. |
| `concern_id_required`, `invalid_concern` | Non-open changes explicitly require an existing concern ID; schema specifies status, ordinal intensity and optional deadline. |
| `duplicate_curiosity`, `curiosity_capacity` | Explain normalized duplicate rejection and capacity replacement. The full unresolved queue and concurrent admissions are code state; no extra model authority or permission layer is added. |
| `expected_reflections_array`, `reflection_limit_or_duplicate_target` | Existing reflections array/max 8; explicitly prohibit duplicate targets. |
| `invalid_reflection`, `invalid_reflection_basis` | Explicitly state concept/belief/procedure only, citable supplied episode IDs, text/trigger/link limits. |
| `reflection_requires_independent_episodes` | Existing two independent episodes, disjoint request IDs and six-hour separation within one conversation retained. |
| `invalid_review_object`, `invalid_verdict`, `unknown_or_duplicate_candidate`, `conflicting_episode_positions` | Existing verdict format, every supplied candidate, unique candidates, known episodes and disjoint supporting/opposing IDs. |
| `missing_candidate_verdict`, `counterexample_verdict_required`, `candidate_abandoned` | Existing verdict-first contract; explicitly state drop candidates cannot produce subsequent proposals. |
| `unknown_episode_basis`, `episode_not_listed_as_support` | Existing supplied episode IDs and supporting-only proposal evidence. |
| `invalid_review_proposal`, `duplicate_disposition` | Explicitly state max 8 proposals per type, valid schema, nonempty text at most 4000 characters and one proposal per disposition candidate. |
| `duplicate_episode_support` | Explain that autobiography and relationship events each need a new supporting episode not already recorded for that type in input.state. |
| `relationship_summary_required` | Replace unconditional empty-summary permission: proposed relationship events require a nonempty relationshipSummary and summaryEpisodes covering all their episode evidence. |
| `summary_requires_underlying_evidence` | Existing summaryBasisEpisodes or evidence of accepted proposals retained; merely appearing in input is insufficient. Explicitly state 4000-character summary limit. |
| `relationship_summary_rejected` | Explain that relationship events/impacts are removed when no relationship version is accepted. |
| `invalid_waking_output` | Explicitly state single-line presence of 1–400 characters; existing output keys/schema and optional null retained. |
| `unknown_or_duplicate_concern`, `invalid_current_concern` | Explicitly change each supplied concern once; current-state races remain code-owned. |
| `unknown_curiosity` | Explicitly select only a supplied curiosity still open. |
| `presence_requires_worthy_source` | Spell out the actual predicate: active reflected insight, selected open curiosity intensity >=0.6, or open/surfaced concern intensity >=0.6 or due horizon. A concern resolved/dormant in this same output is ineligible. |
| `root_owner_turn_required`, `revision_target_required` | Foreground tools already require the current owner quote; revise explicitly names an existing target. Child/root and replay identity checks are code-owned. |
| `memory_unavailable`, `emotion_unavailable`, `self_unavailable` | Evaluation/module availability, not an instruction a model can satisfy. No prompt workaround. |
| `invalid_ordinal`, `invalid_mood`, `invalid_marker` | Ordinal appraisal schema already covers -2..2; input mood and resonant markers are generated and bounded by code. |
| `concern_must_open`, `invalid_concern_transition` | Explicitly document existing concern transition graph; state races remain code-owned. |
| `invalid_owner_ordinal` | Supplied introspection schema already restricts energy/load to integer -2..2. |
| `model_output_truncated`, `model_http_rejected_<status>` | Transport/output-limit failures; not proposal semantics. JSON syntax retry and queue classification remain unchanged. |
| `ground_requires_new_next_day_version`, `relationship_group_rejected` | Core creates next-day immutable versions and rejects a relationship group atomically; models do not submit row timestamps or row operations. |
| `sensitivity_requires_sleep`, `temperament_requires_sleep` | Models never propose continuous values; stage 3 code owns these writes. |
| `duplicate_object`, `invalid_row_columns`, `stale_before`, `unknown_mind_operation`, `invalid_object_key`, `invalid_row`, `object_key_mismatch`, `invalid_column_value`, `invalid_number`, SQLite constraint failures | Generic row-participant checks on core-created operations; row schema, before-images and concurrent state are not model output. |
| `state_differs`, `later_dependent_object` | Rollback conflicts; not a model-generation decision. |

Budget-construction errors (`sleep_prompt_exceeds_budget`, `review_prompt_exceeds_budget`, `presence_prompt_exceeds_budget`), invalid job kinds and unavailable models are orchestration failures, not model proposal rejections. No validator, schema, threshold, migration or fallback was changed.

WIVYN-211's concern waking fixture supplies an open due concern with intensity 0.8. That source is eligible until the same output resolves or dormants it. The old prompt allowed changing the concern and presenting it together without explaining the exclusion. The new wording makes that predicate explicit; the fixture and validator remain unchanged. An observed rejection count alone does not prove every failed historical output chose this combination, because those outputs were not retained by the old single-step report.
