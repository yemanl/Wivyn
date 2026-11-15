# ADR-0023: Bounded cue weaving and derived row digests

Status: accepted, WIVYN-183. Performance gates remain measured separately; this decision does not declare them achieved.

## Context

A full cue rebuild previously compared all pairs and committed about 80,000 edges at once. Yielding during comparisons did not bound journal validation, application or the memory participant's full-table digest. At 1,536 vector dimensions, rehashing every vector after each small batch would make bounded commits impractical.

## Decision

The queue records model identity, cleanup/embed/weave phase, changed IDs for incremental tasks and completed source cursor. Full tasks keep the changed-ID list empty because they visit every source; retaining all IDs would repeat an unnecessary payload at every source checkpoint. Incremental IDs are saved before vector commit; source cursors advance after edge commit. An interrupted uncheckpointed neighborhood is replanned against committed rows, so retry is idempotent. Full rebuilds visit all sources; ordinary updates visit only changed sources. Model changes clean obsolete edges and vectors in bounded transactions before rebuilding. Runtime job checkpoints are scheduling state, while vectors and edges remain journaled truth.

A handler can return normally when the configured model changes, so queue state `done` does not prove a rebuild completed. A separate checkpoint flag starts false and becomes true only after all source work finishes with the same active model. Only the globally latest cue task, matching the current model and marked both done and complete, establishes completion. The graph is shared across models: another model can partially clear edges while old vectors still match, invalidating an earlier completion. An appended `jobs_kind` index supports the latest-task lookup without scanning unrelated introspection tasks. No historical migration SQL is changed.

One task reads each vector once into a normalized Float32Array, in pages with event-loop yields. A bounded top-nine candidate reservoir, including the source itself, supplies the best eight non-self neighbors at cosine >=0.75. Candidate sorting happens after comparisons. Identical raw vector hashes share a candidate list without changing similarity or tie rules. Comparisons yield every 64 candidates; neighborhood planning and every journal commit yield independently. A neighborhood can contain at most 16 edge operations (eight deletes and eight inserts); vector/cleanup batches also cap at 16. The cap must pass the measured 50 ms gate before the issue is Done.

Memory uses a resident derived Merkle tree over truth rows. A SHA-256 of table/key assigns each row to one of 4,096 buckets. Each bucket commits the sorted row identities and SHA-256 row values; internal nodes hash their children. An actual participant application updates only touched buckets and ancestor paths within the SQLite application transaction. Validation savepoints never mutate the cache; a failed application refreshes touched leaves after database rollback. A public digest request and startup rebuild the complete tree from SQLite, preserving detection of out-of-band changes. Other participants keep their existing full digest path.

The persisted digest is tagged `merkle-v1:` followed by the root, distinguishing it from historical canonical full-table digests. Old journal operations and applied records remain immutable. SQLite tables and the changeset log remain the source of truth; the resident tree is rebuilt after restart and is not a second durable state store.

## Verification and limits

Regression coverage compares recorded incremental digests with full rebuilds after commits, rejected validation, compensating rollback and reopening, including binary rows. Weaving tests kill a process after a durable source checkpoint, resume after that source and compare final neighbors; another test changes models during rebuilding and verifies obsolete derivations are removed. Activation still has no embedding call.

The benchmark uses dense 1,536-dimensional vectors, 10,000 nodes, independent signed-uniform vectors and a separate all-identical 80,000-edge worst case. It measures vector reads/normalization, comparison, four participant applications, journal work and durable cursor updates. Observed event-loop gaps include allocation, GC and SQLite checkpoints. Results and unmet gates belong in the issue and benchmark record; a fixed batch count alone is not proof of responsiveness.

Additional queue regressions cover a completed model followed by an interrupted incremental task and a model switch back during shared-graph cleanup. The old scheduler leaves 90 edges instead of the required 78, or only 80 of 96 after cleanup; the repaired scheduler rebuilds the expected neighborhoods. A full-checkpoint size comparison guards against retaining a full ID list. These deterministic cases do not close the separate 1,536-dimensional 50 ms gate.
