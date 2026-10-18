# Controlled Routines UI — P1-006A

`RoutineCenter` displays exact proposal previews (origin, instruction, time/zone,
DST/missed rules, capabilities, budget and expiry), current Routine revisions,
next UTC execution and occurrence status/reasons. Only a pending/unexpired preview
can call `onConfirm` with its exact proposal ID/revision/digest. Busy state guards
callbacks as well as disabling controls. Errors/conflicts are plain alert text.
Native buttons, labelled controls/fieldsets, normal keyboard focus, inherited
Desktop colors/fonts, wrapping plain text and no motion follow the existing
TaskCenter. No HTML from model/tool content is interpreted.

`RoutineEditor` edits a parent-owned definition for once/daily/weekly schedules,
IANA zone, instructions and bounded budgets. Weekly checkboxes are ordinary
keyboard controls. Capability selection comes from the owner's existing parent
controls; labels never grant authority. Once editing uses explicit UTC ISO time,
with the IANA display zone retained. Submit requests a new preview; it cannot
confirm it. Invalid/empty/busy submission is guarded.

The parent owns verified conversation, revision, current UTC clock, proposal and
control UUIDs, controlled draft, current pages, pagination cursors, busy/unknown
write state and safe errors. Preserve exact pending inputs through ambiguous
replies and reconcile with proposal lookup / same-ID retries. Do not silently
mint new IDs, overwrite drafts on polling, refresh expiry or use a confirmation
from an older preview. Reset pages after mutation; follow non-null cursors even
on empty filtered pages. Parent `onMore` is optional and applies to routine pages;
proposal/occurrence page navigation is composed by D as needed.

No timer, IPC, transport, localStorage or root mounting is included. D mounts this
in actual Electron and supplies the validated private v7 client. Static React and
callback tests verify rendering/labels/state/bindings; they do not certify mounted
Electron keyboard navigation, OS screen readers, native IME or desktop scheduling.

```sh
pnpm exec tsx --conditions=development --test apps/renderer/src/features/routines/*.test.ts
```

See [Engine wiring checklist](../../../../engine/src/routines/README.md) and
[evidence](../../../../../docs/evidence/p1-006a/README.md).


## D mounted parent

`../../../ProactivePanel.tsx` now supplies verified origin, exact revision/digest, current UTC clock, authoritative public capability choices, retained original retry closures, proposal discovery/get and paged occurrences. It strips current-record metadata when creating a revised definition and supports revising pending previews. Default tests include the module suite; [actual Electron flows](../../../../../docs/evidence/p1-006d/README.md) provide mounted production evidence.

## Controlled active-only pages (Issue #93)

`RoutineCenter` receives activeOnly, page status/availability, connection and
callbacks from `ProactivePanel`. The checkbox and read controls retain native
focus through asynchronous reads. Empty pages describe this page and retain
explicit continuation. Safe unavailable/stale warnings never claim empty success.
No page callback confirms or controls a routine.

`page-controller.ts` owns only bounded routine/associated occurrence reads,
generation fences, direct saved UUID/conversation lookup and ephemeral filter
state. It does not own pending proposals, editor drafts or mutation closures.
Filters clear incompatible content; mutations invalidate old reads and confirmed
completion refreshes the current first page. Saved navigation clears active-only
and bypasses page membership. Unmount/disconnect fences old success and failure;
confirmed disconnected content remains readable. See the
[panel behavior](../../../README.md#issue-93-show-only-active-confirmed-routines)
and [acceptance record](../../../../../docs/evidence/issue-93/README.md).


Occurrence continuations fence both outcomes by the latest request identity for
each routine, the captured cursor and the page generation. A successful retry
clears that routine's failure while preserving failures for other routines.
Overlapping old results cannot replace newer confirmed state or warnings.
