# ADR-0025: Atomic operation groups for curiosity replacement

> **Accepted** Atomic curiosity replacement.

Status: accepted for WIVYN-194; remember-mode policy corrected by WIVYN-199.

## Context

Replacing a curiosity at capacity drops one old question and admits one new question. They share a changeset, but the journal normally rejects or compensates operations independently. A stale before-image could otherwise reject only the drop and admit a 33rd question. A later edit or active exploration could block removal of the new question during rollback while restoration of the old question still succeeded, again exceeding the cap.

Remember-mode rewind retains curiosity admissions because the withdrawn experience remains remembered. Capacity replacement follows the same policy: retain the new question and keep the displaced question dropped. Erase mode compensates both rows together while preserving the established memory/emotion policy and later-edit conflict checks.

## Decision

Internal `Op.group` optionally identifies an atomic group within one changeset. Curiosity introspection assigns the same group and causing turn to the drop and insertion before logging. No public protocol field or SQLite migration is added.

If validation rejects one member, the journal rejects every member. It then revalidates remaining operations against the state without that group, so rejecting a group cannot leave an accepted dependent operation referring to its missing writes. Unrelated operations in the batch retain their existing independent acceptance.

Compensation propagates a member's later-edit, participant or current-image conflict to the rest of its group before append. Selecting only part of a group is rejected. The existing iterative dependency checks then run on the remaining operations. Rejected/skipped reasons are journaled with the compensation; replay applies the already decided accepted set and never re-runs grouping decisions.

Remember rewind performs no per-turn compensation, retaining both ordinary curiosity admissions and capacity replacements. Erase rewind compensates the replacement group through its ordinary per-turn compensation, restoring both rows when eligible. Existing rewind step markers and whole-group conflict rules apply to erase and explicit compensation.

At capacity, a new question at least as intense as the queue minimum replaces the weakest, then oldest open question. Exploring rows participate in the queue minimum but are never replacement victims: protecting an active run does not raise the declared admission threshold. If no row can be replaced, admission is refused. An already overfull queue remains the responsibility of unchanged phase-4 pruning.

## Consequences

The journal append remains the only commit point. This is not a new cross-database transaction; the current pair belongs to pulse and is applied together in that participant's existing SQLite transaction. Crash replay restores both operations from the same immutable record. The same optional metadata can represent another required compound action in the fixed core, without a plugin host or permission layer.

A later edit can cause the complete pair to remain in place when rewind cannot restore it safely. This preserves both the later state and the queue bound instead of partially undoing the admission. Callers see the skipped reasons through existing views.

## Verification and review

Real temporary core/protocol tests check strong replacement retained by remember rewind and exact restoration by erase rewind, plus ordinary admission retained/erased under the same respective modes, refusal of weaker arrivals, exploring protection, complete rejection after a stale member, and whole-group skipping after a later exploration edit. The unchanged 60-day/300-proposal fixture must remain at most 32 unresolved questions and retain a day-60 median creation time within the last seven days. No real model is used.

Review when another compound operation adopts groups or the journal's validation/compensation rules change. A new cross-participant use must verify its own dependency and crash behavior; this decision makes no stronger multi-database atomicity claim.
