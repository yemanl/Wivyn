# ADR-0024: Project committed row images after column removal

> **Accepted** Historical row projection, including nullable additions.

Status: accepted, WIVYN-182; amended for nullable additions in WIVYN-196.

## Context

Removing the lexical forgetting barrier also removed its current SQLite column through an appended migration. Immutable historical changesets still contain that column in their row images. Requiring the current column set during application prevented a cold memory rebuild with `invalid_row_columns`; historical compensation could also report a conflict solely because the removed column was absent.

Keeping the retired column would preserve a mechanism that the fixed evaluation rejected. Rewriting old changesets would break the immutable journal and its hash chain. Replaying an already committed decision must not run proposal validation again.

## Decision

New proposals must match the current table's complete column set before logging, in addition to the existing before-image, key and SQL checks. This remains strict: a new proposal containing a removed column is rejected.

Application of committed row images writes only the table's surviving columns. A missing appended nullable column whose SQL default is NULL is represented as NULL. Read-only compensation conflict checks project historical after-images to those same columns and NULL semantics before comparison. Compensating changesets remain inverses of the recorded historical operations, with eligibility decided before appending the compensation; their application uses the same projection. The journal and prior migration SQL remain unchanged.

Projection is generic row handling. It does not retain a fingerprint calculation, key generation, retired-column branch, or lexical forgetting decision. Current SQLite truth and derived digests contain only the current columns. Evidence-position tombstones remain effective after rebuilding a new memory database from the original journal.

## Scope and limits

This decision covers removed columns and appended nullable columns with no non-NULL default when the table, primary key and meaning of the surviving fields remain unchanged. SQLite metadata determines whether a missing field has NULL semantics. It does not infer values for added required columns or custom defaults, rename tables or keys, or automatically translate arbitrary semantic schema changes. Those transformations require an explicit migration and replay design.

Current proposals and committed history have different validation duties: strict current-shape validation belongs before logging, while replay applies an existing decision. No new protocol field, dependency or process is introduced.

## Verification

A temporary historical schema commits a tombstone containing the retired field. The test removes the derived memory database, opens the current schema, and replays the original journal. The evidence barrier remains active and the physical retired column is absent. Compensation removes the rebuilt tombstone without a shape-only conflict. A new proposal carrying the retired column is still rejected with `invalid_row_columns`.

## Nullable evidence clocks (WIVYN-196)

Self appends nullable `dispositions.last_evidence_at` because `updated_at` also changes on weakening. Old immutable row images cannot supply that new field. Rejecting them reproduced `invalid_column_value` during a cold rebuild. Replay now materializes the schema's NULL meaning; it does not infer an evidence timestamp. A current proposal must still include every current column and cannot omit the nullable field.

A phase-2 plan converts an uninitialized historical clock to its last known `updated_at`, a conservative upper bound when an old weakening has obscured the actual addition time. That choice is made before append and joins the same changeset as any expiry/cap decision. Every subsequent support addition explicitly updates the clock; weakening retains it. Compensation restores the before-image, including NULL when undoing initial clock establishment. Thus a cold replay applies the original old rows, then the logged clock/retirement decision, with no new migration-time decision or rewritten history.

Tests rebuild historical rows after the nullable addition, compare the final evidence clock/retirement row after replay, and compensate a historical creation while its appended field is NULL. New missing-field proposals remain rejected. A required column with a non-NULL SQL default still fails historical application rather than silently selecting a new value.


## Runtime window versions (WIVYN-217)

The appended injections.window_versions field follows the same nullable/no-default rule. The initial non-NULL default could not be materialized by historical injection row images. A subsequent migration preserves existing version JSON while making an absent field SQL NULL; prior migrations remain unchanged. NULL means no rendered window version was recorded. Historical apply and compensation use the existing generic projection, while a new proposal omitting the current field is still rejected. The incremental history reducer treats NULL as no window metadata, without rendering or parsing retired window-version tags.
