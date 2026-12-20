# ADR-0024: Preserve committed rows across schema changes

> **Accepted** Validate new proposals strictly and project historical images during replay.

## Decision

Immutable journal entries may contain removed fields or lack fields that were added later.
Running today's proposal validator over old records can prevent a cold rebuild.

Validate every current proposal against the complete current column set. For committed rows,
[project surviving columns](../../apps/core/src/runtime/mind-rows.ts) and treat omitted,
appended nullable columns with SQL NULL semantics as NULL. Use the same projection for
compensation conflict checks. Do not infer values for required columns or custom defaults.

## Consequences

New semantic values require an explicit decision before append. Replay cannot invent evidence
timestamps or rewrite prior decisions. Verify migrations with [historical row tests](../../apps/core/src/runtime/mind-rows.test.ts).
