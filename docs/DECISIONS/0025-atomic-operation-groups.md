# ADR-0025: Replace queued curiosities atomically

> **Accepted** Keep displacement and admission together through validation and compensation.

## Decision

At capacity, admitting a stronger curiosity requires dropping an eligible older one.
Accepting only the drop loses a question. Accepting only the addition breaks the bound.

Give both operations one group. [Journal validation](../../apps/core/src/modules/pulse/log.ts)
propagates a rejection to the whole group before append. During compensation, skip the whole
group on a later edit, conflicting row or partial selection. Replay applies the recorded choice.

## Consequences

An ordinary rewind keeps the replacement. Erasing learned effects can restore the original
pair only when both operations can be reversed. Surface skipped work to the caller.
See [queue behavior](../../apps/core/src/modules/pulse/curiosities.test.ts) and
[rewind coverage](../../apps/core/src/modules/pulse/rewind.test.ts).
