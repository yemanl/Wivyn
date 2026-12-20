# How the mind persists across turns

[ADR-0022](../DECISIONS/0022-mind.md) separates four participants so a single coordinator can combine
evidence, feelings and learned self without coupling their storage.

| Owner | Responsibility |
| --- | --- |
| [memory](../../apps/core/src/modules/memory/index.ts) | Episodes, graph, evidence, recall, forgetting barriers and derived indexes |
| [emotion](../../apps/core/src/modules/emotion/index.ts) | Decay, resonance, drives and concerns |
| [self](../../apps/core/src/modules/self/index.ts) | Learned narrative, relationships, dispositions, stances and expectations |
| [pulse](../../apps/core/src/modules/pulse/index.ts) | Journal, durable jobs, prompt assembly, sleep and exploration |

## What enters a turn

The context module supplies a neutral base. Learned narrative and relationship versions become eligible
at a local date boundary. A separate [turn input](../../apps/core/src/modules/pulse/input.ts) uses local
recall and resonance before a root request. Freeze that contribution at admission so retries use the
same input. Keep background embedding work out of this synchronous path.

After settlement, [introspection](../../apps/core/src/modules/pulse/introspection.ts) can batch turns.
The model proposes changes. Participants validate evidence and operation shape before commitment.
See the [prompt and validation map](mind-validation.md) when editing proposals.

## What survives a crash

1. Pulse gathers validated operations and rejection reasons. A participant can reject a proposal.
   At capacity, [replacing a curiosity](../../apps/core/src/modules/pulse/curiosities.test.ts) groups
   removal and admission. Reject both if either fails. Compensation skips the whole group if a later
   edit or partial selection prevents restoring the pair.
2. Appending the [changeset](../../apps/core/src/modules/pulse/log.ts) to pulse SQLite is the commit point.
   Each participant then applies its own rows transactionally and records the applied sequence.
3. Startup replays missing sequences before conversation recovery. Replay uses the recorded outcome.
   Revalidating a historical proposal under today's rules could make participant stores disagree.
   Preserve historical row images across [schema changes](../DECISIONS/0024-journal-row-projection.md).

The four stores do not share a database transaction. Integrity checks can report unexpected changes
while replay and normal work continue. Keep private evidence out of logs and committed fixtures.

## Work between conversations

[Queue](../../apps/core/src/modules/pulse/queue.ts) and [sleep](../../apps/core/src/modules/pulse/sleep.ts)
coordinate consolidation, review, emotional adjustment and preparation of a waking line. A foreground
turn can interrupt between phases. A failed auxiliary request and a cancelled job need distinct handling.
A lexical match can supply a related episode before graph edges exist. A match alone does not
establish support or opposition. Review can cite only evidence-backed episodes actually supplied
to the model. Check [related episode tests](../../apps/core/src/modules/pulse/related-episodes.test.ts).

[Embedding work](../../apps/core/src/modules/pulse/embeddings.ts) runs in bounded batches. Checkpoint
the model and cursor so a restart can resume and a model change cannot signal false completion.
Keep vectors rebuildable and update row digests incrementally to avoid scanning all rows on each write.
Check [progress recovery](../../apps/core/src/modules/pulse/embeddings-progress.test.ts) and
[digest consistency](../../apps/core/src/modules/pulse/digests.test.ts).

Idle exploration has a separate working directory and yields when the owner returns. Its conversation is readable in the
app. The directory does not confine the process to that path. A waking line is acknowledged when shown.

## Reversal and forgetting

Compensation appends another record. Later changes can make individual rows ineligible for restoration.
Report skipped operations and preserve groups. [Night rollback](../../apps/core/src/modules/pulse/night-revert.test.ts)
and [turn rewind](../../apps/core/src/modules/pulse/rewind.test.ts) exercise different scopes.

Forgetting must also prevent reintroduction from old evidence and injected context.
[Compaction](../../apps/core/src/modules/pulse/compaction.ts) strips injected thoughts before preparing
a summary, including the fallback path. Check [forgetting](../../apps/core/src/modules/pulse/forget.test.ts)
when changing context assembly. No secure physical erasure guarantee follows from these operations.
