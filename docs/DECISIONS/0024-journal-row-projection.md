# ADR-0024: Project committed row images after column removal

Status: accepted, WIVYN-182.

## Context

Removing the lexical forgetting barrier also removed its current SQLite column through an appended migration. Immutable historical changesets still contain that column in their row images. Requiring the current column set during application prevented a cold memory rebuild with `invalid_row_columns`; historical compensation could also report a conflict solely because the removed column was absent.

Keeping the retired column would preserve a mechanism that the fixed evaluation rejected. Rewriting old changesets would break the immutable journal and its hash chain. Replaying an already committed decision must not run proposal validation again.

## Decision

New proposals must match the current table's complete column set before logging, in addition to the existing before-image, key and SQL checks. This remains strict: a new proposal containing a removed column is rejected.

Application of committed row images writes only the table's surviving columns. Read-only compensation conflict checks project historical after-images to those same columns before comparison. Compensating changesets remain inverses of the recorded historical operations, with eligibility decided before appending the compensation; their application uses the same projection. The journal and prior migration SQL remain unchanged.

Projection is generic row handling. It does not retain a fingerprint calculation, key generation, retired-column branch, or lexical forgetting decision. Current SQLite truth and derived digests contain only the current columns. Evidence-position tombstones remain effective after rebuilding a new memory database from the original journal.

## Scope and limits

This decision covers a removed column when the table, primary key and meaning of the surviving fields remain unchanged. It does not infer values for added required columns, rename tables or keys, or automatically translate arbitrary semantic schema changes. Those transformations require an explicit migration and replay design.

Current proposals and committed history have different validation duties: strict current-shape validation belongs before logging, while replay applies an existing decision. No new protocol field, dependency or process is introduced.

## Verification

A temporary historical schema commits a tombstone containing the retired field. The test removes the derived memory database, opens the current schema, and replays the original journal. The evidence barrier remains active and the physical retired column is absent. Compensation removes the rebuilt tombstone without a shape-only conflict. A new proposal carrying the retired column is still rejected with `invalid_row_columns`.
