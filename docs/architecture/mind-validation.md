# Validate a mind proposal

Use this when a plausible model response still produces a rejection. The model sees a bounded
projection. Only Core can compare that projection with live state and the committed record.

## Trace the input

1. Inspect the relevant [prompt](../../apps/core/src/modules/pulse/prompts.ts) and
   [introspection schema](../../apps/core/src/modules/pulse/introspection-schema.ts).
   Check which turns, candidates, expectations and evidence IDs were actually supplied.
2. [Time projection](../../apps/core/src/modules/pulse/model-input.ts) and
   [call-local aliases](../../apps/core/src/modules/pulse/model-aliases.ts) change the model-facing
   representation. Trace the [completion boundary](../../apps/core/src/modules/pulse/completion.ts)
   before comparing a returned ID to persisted evidence.
3. Check exact quotations and speaker attribution. Distinguish a missing decision from an explicit
   no-evidence outcome. A reply can be valid JSON and still omit required decisions.

## Trace the state

- Recheck stale targets, duplicate operations, forgotten evidence and reverted reflections against
  current participant state. Keep concurrency and tombstone checks in code.
- For sleep review, distinguish support from counterevidence and check the supplied related episodes.
  Rejected candidates must remain eligible for later review where the queue policy requires it.
- For waking text, verify the source remains eligible after other operations in the same phase.
- For a partial rollback, inspect later edits, before-images and atomic groups before blaming generation.

Exercise [decision coverage](../../apps/core/src/modules/pulse/decisions.test.ts),
[related episodes](../../apps/core/src/modules/pulse/related-episodes.test.ts) and
[presence](../../apps/core/src/modules/pulse/presence.test.ts) with synthetic cases.
The historical validator-by-validator audit is available at `b57f2060:docs/MIND-PROMPT-VALIDATION.md`.
