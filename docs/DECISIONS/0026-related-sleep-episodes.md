# ADR-0026: Related episodes are citable sleep evidence

> **Accepted** Related sleep evidence.

Status: Accepted for WIVYN-204 (2026-11-17).

Sleep must compare a new episode with earlier independent experiences even before graph edges exist. Previously phase 1 had only graph neighbors and phase 2 labelled lexical matches as counterexamples while excluding them from citable episode evidence.

Memory now exposes `relatedEpisodes(statement, excluded, before, limit)`. It reuses the bounded lexical query (64 candidates), orders by matching-index count and retrieval rank, and admits only active episode nodes with original evidence and creation time at or before the requested boundary. It makes no model, embedding or activation call. Memory remains independent of self and pulse.

Phase 1 retrieves at most four older matches per replay episode, deduplicates by ID and retains at most 24 across the request. Phase 2 retrieves at most eight per candidate and retains at most 32 distinct related episodes across its 24 candidate slots. Three-day evidence can therefore fit alongside the new replay without allocating an unbounded per-candidate payload. Related episodes share the existing conservative 16,000-token budget (1,000 reserved for framing). Whole related episodes are removed in reverse relevance order before existing neighbors, replay episodes, candidates or underlying rows. The quantity caps bound lookup/payload work; the token cap remains authoritative for long records. Prior reflected neighbors still expose metadata only.

Phase 1 allows reflection citations from surviving replay and related episode IDs. Phase 2 includes surviving related episodes in its citable episode set. Each verdict names `supportingEpisodes` and `opposingEpisodes`, with only supplied IDs and no overlap; subsequent proposals cite supporting IDs. A disposition stores opposition in `counter`, removes opposed IDs from support, and removes newly supporting IDs from old counter evidence. Unknown IDs remain rejected. Three independent non-rewound episodes on three local dates are still required to hold a disposition; existing independence and evidence validation are unchanged.

There is no schema migration, public protocol change, extra runtime or dependency. The two new candidate-position arrays replace implicit counterexample classification; no compatibility path accepts the old verdict shape. Fake-model fixtures emit the new contract. The before/after 30-day moderate soak and per-night phase-input estimates are recorded in the [evaluation aggregate](../../evals/mind/bench/results/related-episodes-soak.json); they measure synthetic request cost, not live-model quality.
