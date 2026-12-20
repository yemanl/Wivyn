# ADR-0023: Bound background work on memory cues

> **Accepted** Checkpoint similarity work and maintain derived integrity data incrementally.

## Decision

A rebuild can visit every cue and produce many similarity edges. A single large journal append
or a full scan after every small write would put this work on the foreground path.

[Process cues](../../apps/core/src/modules/pulse/embeddings.ts) in bounded batches and record
progress by model and source cursor. Distinguish a completed rebuild from a job that ended
because the configured model changed. Keep derived vectors rebuildable. Journal changes to
the graph through the regular participant path.

Maintain incremental digests over authoritative rows. Allow integrity verification to yield.
Keep the recovery ordering required by [the journal](0022-mind.md).

## Consequences

Progress can lag behind the latest edits. A restart must resume without losing work.
Compare incremental digests with rebuilt state and exercise interrupted embedding work.
See [digest tests](../../apps/core/src/modules/pulse/digests.test.ts) and
[progress tests](../../apps/core/src/modules/pulse/embeddings-progress.test.ts).
