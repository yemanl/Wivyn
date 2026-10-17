# P1-006 Stage 0 compatibility seam

`ports.ts` is the frozen Engine-only handoff. It is not a service implementation.
No production entrypoint imports this directory. `calendar-preflight.ts` is also
bundled into the synthetic Electron utilityProcess compatibility scenario.

Default root `pnpm test` discovers `*.test.ts` here. Run just the proofs:

```sh
pnpm exec tsx --conditions=development --test packages/contracts/src/proactive.test.ts apps/engine/src/proactive-contracts/*.test.ts
```

- `storage.test.ts`: real legacy Task service and SQLite; rollback/atomic migration,
  family identities/pages, reopen, 102 completed tasks and preserved old data.
  The 16-ID catalog forces page boundaries. One synthetic attention row explicitly
  exercises state preservation; it does not claim to recreate an external effect.
- `dispatch.test.ts`: real Generation/Tool/Compaction tasks, local OpenAI-compatible
  endpoint, injected provider fetch, internal retry vs native retry, interrupted
  request and safe tool execute recovery, persistent cap/deadline, compaction decline.
- `calendar.test.ts`: Temporal gaps/folds/non-hour shifts and inclusive grace,
  latest-only/rollback fixtures; recurrence service remains A's responsibility.
- `proposal-recovery.test.ts`: synthetic read-only RoutineProposalReadPort over
  real native family persistence; pending discovery/Inbox ID retrieves original
  preview after close/reopen, with no writes, expiry extension or activation.
- `pagination.test.ts`: synthetic authenticated cursor/high-water traversal,
  empty filtered pages, mutable fields and tamper/filter/expiry rejection.

Test-only `preflight.*` doc kinds are deliberately not B's production schemas.
Storage proof retains v1 unchanged and copies all private fields, but B still
must validate/migrate actual production bindings and implement future allowance
accounting for legacy pending tasks. D still must install all dispatch gates
before global resume, reject redirects/deferred/unattributed task calls, enforce
live deadline cancellation and run the complete privacy/recovery sequence.

See [contract](../../../../docs/P1-006-CONTRACT.md) and
[exact evidence/limits](../../../../docs/evidence/p1-006-stage0/README.md).

The PR #68 review freezes TaskHistoryPort.page, admission/reconcile and delivery
status reads as summary-only; full TaskLifecycle is the detail port. Proposal
lookup returns immutable preview plus separate current disposition. See
[review follow-up](../../../../docs/evidence/p1-006-stage0/review-68/README.md).

Issue #91 adds only `InboxModule.filteredPage` as an Engine-only read port for
private v10 hidden/unread projection. Existing port inputs, frozen v7 envelopes
and native formats retain their behavior. It shares the production Inbox scanner
and uses a distinct signed cursor; see [Inbox](../inbox/README.md) and
[protocol](../../../../docs/CONTRACTS.md#private-filtered-inbox-pages-v10-issue-91).
