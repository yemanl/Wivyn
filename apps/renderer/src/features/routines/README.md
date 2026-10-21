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

## Open a saved run's task (Issue #107)

Each occurrence identifies its saved time, revision and scheduled/run-now kind.
**Open run task** passes that exact displayed pair to the parent; taskless runs
explain absence. Scheduling settlement is not proof of successful execution.
`occurrence-navigation.ts` validates the displayed association and captures only
the routine's immutable conversation and the saved task UUID. Earlier revisions
remain inspectable without changing the selected ordinary chat.

The mounted parent uses the existing authoritative TaskWorkspace and a fresh
accepted-navigation token on every explicit opening. It keeps the source mounted,
hidden and inert, preserving its filter/page, loaded occurrence continuation,
pending previews and editor draft. **Back to routine runs** fences pending reads
and restores the exact launcher or an enabled routine control after render with
preventScroll, respecting owner focus movement. Full Renderer loss clears this
navigation context; it grants no task admission or execution authority. Existing
attention, Action and report follow-up controls retain their exact Engine checks.
[Acceptance and real offline checks](../../../../../docs/evidence/issue-107/README.md)
distinguish native Harness evidence from authored, unrun Electron journeys.

Explicit routine-run entry and return also reveal the accepted focused control
inside the panel's own scroll viewport after render. This uses an immediate,
minimal vertical adjustment with room for the focus outline; focus still uses
preventScroll and outer page/ancestor reading positions are not moved by the
reveal. The one-use navigation request and owner-movement guards own this action;
ordinary polls, late reads and unavailable/hidden controls cannot replay it.

Saved-routine heading reveal is consumed once per accepted page, so returning
from a run cannot scroll that earlier heading over the restored occurrence. A
new explicit saved lookup can still reveal the same routine again.

## Repair unavailable capability selections (Issue #109)

`repair-controller.ts` and `RoutineCapabilities` retain the exact saved definition
when Modify plan opens. Current selections compare UUID **and** label; unavailable
captured pairs remain visible and keyboard-removable, including all selections.
A changed label cannot check its replacement, and duplicate labels retain separate
UUIDs. Explicit Refresh preserves the latest choices/none and leaves later grants
unchecked. Successful empty discovery permits empty review after deliberate removal;
loading, unavailable/stale discovery and invalid retained pairs block review.

The window-only routine session owns draft/origin/revision and retained proposal
closure independently of view subscriptions. Every new review freezes a copied
payload/fresh proposal UUID; original-operation retry cannot read another editor.
Definite refusal preserves editing; uncertain persistence/lookup retains the
operation. Discovery/editor/connection/mount fences and separate presentation tokens
keep old replies from another draft while allowing authoritative exact settlement
after unmount. Remount/reconnect never resend. Only separate exact confirmation
activates the revision, including a paused routine; Run now remains explicit.

Focused removal returns to enabled Refresh with preventScroll/panel reveal when
the retired control still owns focus. Review completion waits for rendered enabled
confirmation; failed review and cancellation retain usable recovery focus, respecting
owner movement. The [Issue #109 acceptance and actual checks](../../../../../docs/evidence/issue-109/README.md)
separate default controller/native results from authored genuine and supplemental
Electron journeys and mandatory pending host validation/Review. No durable draft
journal, permission restoration or Engine enforcement change is added.


Issue #109 Review corrections serialize mutation executions in the shared window
session, including explicit retries after remount. Pending cleanup compares the
exact operation and execution token; an old completion cannot clear another
operation or unlock its current view. Retry stays disabled until the in-flight
attempt settles, and a later explicit retry still uses the original immutable
UUID/payload. Reads/reconnect/remount never resend.

Confirmation activates normal scheduling, including for a paused revision, and
eligible due work may start immediately. **Run now** is the separate explicit
operation; it is not required for already eligible scheduled work. Cancellation
uses the enabled Routines tab if a held routine-page refresh leaves ordinary
controls unavailable. Current and unavailable capability controls share ownership
capture at detachment and post-render focus recovery to enabled capability Refresh.
Changing discovery cannot steal focus deliberately moved elsewhere, including blur.
See the [Review corrections and actual checks](../../../../../docs/evidence/issue-109/README.md#independent-review-corrections)
for the detecting regressions, native due-confirmation case and unrun mounted tests.

When Space deselects a current choice during loading or stale discovery, that
same checkbox becomes natively disabled in place. Its change handler captures
focus ownership before the selection update; the existing post-render recovery
then focuses enabled capability Refresh with preventScroll and panel-only reveal.
The checkbox keeps its UUID/label key and the original addition/review guards.
Ready-state deselection keeps focus on the current checkbox. Background changes,
deliberately moved focus and later discovery replies cannot replay recovery.
[Focused correction evidence](../../../../../docs/evidence/issue-109/README.md#focus-before-native-disabling)
distinguishes controlled handler regressions from the authored mounted keyboard cases.


The routine instructions textarea has a separate visible **Instructions** label
associated through React's unique per-instance ID. Initial saved text and later
controlled edits cannot become part of the label text. Clicking the label still
focuses its textarea, including after panel remount. Static association/escaping
regressions and the exact-label Electron recovery/due-confirmation assertions are
mapped in the [label correction record](../../../../../docs/evidence/issue-109/README.md#instructions-label-and-supplied-electron-failures).

## Fresh review of an expired first-time proposal (Issue #111)

An exact expired proposal opened from saved Inbox offers **Prepare a fresh review**
when its expected revision is zero. `expired-review.ts` re-reads that exact immutable
preview/disposition and the named routine; only an authoritative not_found routine
read establishes eligibility. Failed/unavailable reads retain the original preview
and offer explicit retry. Confirmed/superseded or changed previews and confirmed
routines cannot enter this path. No elapsed renderer clock or list membership
establishes absence.

Preparation copies only the definition into the existing repair editor, retaining
the original routine/source and expected revision zero. Obsolete once instants,
instructions/zone and existing capability/allowance fields are editable. Opening,
editing/cancelling or reconnecting creates nothing. Only explicit Review submits
a fresh frozen proposal UUID through the existing session; unknown replies keep
its original input and retry closure. Only a separate exact confirmation activates
normal scheduling. The original immutable preview stays addressable, with its
expired confirmation still refused. Concurrent confirmation/current authority
remain Engine checks, without revision switching or permission repair.

Eligibility generations and draft ownership fence late success/failure through
newer navigation/edit, disconnect and unmount. Navigation invalidates old proposal
presentation, and post-confirmation page reloads cannot replace a newer saved
destination. Keyboard preparation focuses the enabled copied instructions after
render with preventScroll/panel-only reveal, respecting owner movement and blur;
existing cancellation/review/confirmation focus remains. No protocol, storage,
Engine scheduler or durable draft changes. [Acceptance and actual offline results](../../../../../docs/evidence/issue-111/README.md)
distinguish passing native/controller tests from pending_host/unrun actual Electron,
complete exact-head validation and fresh independent Review.


Mutation failures use the same captured navigation/connection/lifetime presentation
fence as successful reloads, including failed post-confirmation proposal refresh.
A late old failure cannot replace the newer saved destination's refusal or preview.
Exact settlement stays independent: definite refusal releases its original attempt,
ambiguous replies retain its frozen retry input, and refresh failure cannot undo
successful mutation settlement. Current-operation failures remain announced; no
new global error status or automatic resend is added. The [Review correction and
command evidence](../../../../../docs/evidence/issue-111/README.md#independent-review-correction-stale-mutation-failure-presentation)
record the detecting production-handler tests and pending_host/unrun mounted cases.


Explicit Refresh routines also keeps failure publication inside its proposal
loader's current request/navigation/draft/connection/lifetime fence. Newer refresh,
editor or saved navigation retires both old success and failure; a superseded page
starts no exact-preview reads. Current failures remain announced. Retained mutation
closures and reviewed payloads are independent of this read-only path. The
[explicit-refresh correction record](../../../../../docs/evidence/issue-111/README.md#independent-review-correction-explicit-proposal-refresh-ownership)
separates passing production-handler diagnostics from pending_host/unrun mounted
Electron and final host verification/Review.

## Exact execution allowance text (Issue #113)

The routine-owned `RepairDraft.fields` holds model requests, tool calls and duration
as raw strings, initialized once when a confirmed/pending/copied definition opens.
Same-editor changes, capability refresh and supported panel remount retain the
latest strings; replacement initializes its own values. Unsubmitted text remains
window-only. `RoutineEditor` receives those strings and explicit field callbacks,
uses uniquely labelled text inputs with numeric input hints and announces associated
representation/range errors. Correction clears errors without moving owner focus.

Both form submission and `repair.review()` reuse the manual configuration's pure
allowance validator without sharing its admission state. Trimmed decimal digits
must represent safe integers within unchanged bounds: 1–32 model requests,
0–128 tool executions and 1000–3600000 milliseconds. Blank, fraction, exponent,
signed/nonfinite and alternate-base input cannot select defaults or the previous
numeric budget. Zero tools and exact 1001/123457 ms remain valid. Successful explicit
Review copies the validated budget with the full definition into the existing fresh
frozen operation. Later text edits cannot change a preview or its original retry.
Separate exact confirmation still activates normal scheduling; due work may start
immediately, and Run now stays separate. Delivered #111 uses this same editor.

[Acceptance and actual offline results](../../../../../docs/evidence/issue-113/README.md)
map default controller/component and real Harness/SQLite regressions to authored
Electron correction/confirmation/run/restart journeys. Actual isolated Electron,
final exact-head host validation and fresh independent Review remain pending_host/unrun.

## Run now receipt (Issue #115)

`run-receipt.ts` retains validated immutable acknowledgement/source/control UUID
in a window session, independently of history arrays. The existing shared mutation
execution token still serializes original retries across remount; settlement
updates the session even when its initiating view is gone. Invalid or mismatched
acknowledgement stays unknown. Later revision/editor state cannot rebuild inputs.
A mutation retry never replaces the last successfully read status.

Explicit refresh calls only optional legacy-compatible `client.occurrence` with
the captured conversation/routine/occurrence triple. Strict DTO and immutable
revision/kind/time/task checks, generation/navigation/connection/mounted fences
protect status. Unsupported and unavailable are explicit; failed reads retain
last-confirmed content with Open disabled. Remount/reconnect never replay work.
`RunReceipt` renders bounded inert attribution and truthful reservation/admission
copy. Explicit saved-task Open reuses TaskWorkspace and the existing one-use
entry/return focus and panel reveal, independent of page membership. Receipt entry
and original-retry focus also wait for enabled controls, respect owner movement
and composition/229, and use preventScroll. Full Renderer loss clears presentation;
existing history recovers durable identities. [Acceptance and actual checks](../../../../../docs/evidence/issue-115/README.md).

## Retained edits after a confirmed-revision conflict (Issue #117)

`repair-controller.ts` records only a definite proposal rejection for the exact
captured editor/attempt at a positive expected revision. `RevisionRecovery` offers
an explicit exact routine_get, validates the shared Routine schema and requires
the same routine/source, strictly newer revision and non-ended status. It presents
all public saved fields separately from the retained editor. Inspection/cancellation
never replace fields or adopt. Only explicit preparation changes expectedRevision;
every edited value, ordered exact capability pair and raw allowance string remains
untouched, including invalid text. No saved-field merge is performed. Review still
requires current successful discovery, valid exact pairs and valid allowance text;
only a new immutable preview and separate exact confirmation replace the definition
and activate normal scheduling, potentially starting eligible work immediately.

Eligibility survives supported session remount with the draft. Read candidates do
not: edits, navigation, cancellation, connection/lifetime changes and mutation
execution fence old results and require explicit reinspection. Parent retained
lifecycle custody and repair-session proposal/execution owners block inspection,
adoption and fresh review while unresolved; original retry remains immutable.
Keyboard focus waits for enabled controls after render, uses preventScroll and
panel reveal, and respects owner movement/blur. Delivered receipt/task return,
capability repair and expired first-time recovery retain their owners. See the
[A1–A6 evidence and actual offline results](../../../../../docs/evidence/issue-117/README.md)
for native checks, authored Electron cases and pending_host/unrun host validation.

Pending inspection focus also observes direct native blur of the still-mounted
Inspect control. Blurring to body without focusing another control retires focus
and reveal ownership for both successful and failed reads. Listener disposal is
scoped to inspection; cancellation/adoption retain their intentional removal
transfers. Disconnect discards the inspected candidate/adoption action and retains
the complete draft and expected revision. The [Review corrections and regressions](../../../../../docs/evidence/issue-117/README.md#independent-review-direct-inspection-blur-and-disconnect-expectations)
map production capture/layout/static tests and authored mounted coverage, whose
actual Electron execution remains pending_host/unrun in Coding.

## Retained Run now requests (Issue #119)

`run-now-recovery.ts` gives the panel an independent window controller for Main's
retained Run now tuples. Discovery, exact inspection and comparison are read-only;
the controller checks the strict tuple, generation, navigation, connection and mount
before publishing. It retains a verified-accepted fact in the shared window session
before cleanup, so a failed removal remains distinct from unknown acceptance and
cannot be replaced by a new send. Only matched proof permits acknowledgement; only
fresh absence permits explicit unchanged original retry or guarded release.

`RunNowRecovery` renders bounded inert identities, local capture time, verified
acceptance/occurrence and truthful unavailable/uncertain states. A successful
conditional removal advances discovery, records settlement even when no in-window
operation is registered, and settles an exactly matching registered operation so its
owning write finishes; stale summaries are filtered against settled identities so a
removed tuple cannot reappear. Removal publishes a one-shot signal, consumed on the first eligible commit and never
replayed, that returns focus and reveal to discovery only while the initiating action
still owns focus (or its own focused control disappeared without later owner movement);
a deliberate move or direct blur keeps the owner's position and scroll. Every mounted
controller drops a displayed entry, proof and action eligibility as soon as the shared
record settles that tuple, and held read, comparison or retry replies for it resolve to
the removal. Read ownership is
tracked separately from presentation, so a redirected or superseded read still
releases its own busy flag while never clearing a newer operation's. Accepted facts,
detail and comparison publication are gated on that same shared settlement: a reply
held past exact removal publishes the removal instead of proof, detail or an
acceptance callback, and settled facts are never resurrected. Verified-absent release
settles its registered operation exactly like acknowledged cleanup. The recovery focus capture also retires on direct blur of
the still-mounted initiator, like the retained-edit inspector. Ownership is decided from
the DOM at commit time rather than from blur-event ordering: an initiator removed while
focused returns focus and reveal to discovery once, while a connected-but-unfocused
initiator is a deliberate owner blur that keeps the owner's position. Movement observation
stays live until the request is consumed, so a blur that Chromium dispatches during
control removal does not stop a later deliberate owner move from winning, and the
no-local-action fallback captures ownership at the instant its focused control disappears. Inspection never
opens or resends work. One-use focus waits for enabled controls, uses
`preventScroll`/panel-only reveal and respects deliberate owner movement; keyboard
composition/229 is guarded. The delivered run receipt remains the accepted
status/task handoff. No persistence, automatic replay or execution permission is
added. See the [v14 contract](../../../../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119)
and [evidence](../../../../../docs/evidence/issue-119/README.md).

Issue #126 composes proposal, confirmed-routine and nested occurrence rows from
the shared Nova WorkRow. Exact routine/occurrence/confirmation hooks and native
list nesting remain, with full unclamped instructions, provenance and warnings.
Existing receipt/retained-request surfaces receive compatible dark classes;
mutation/discovery/recovery controllers, raw edits, immutable retry identities and
conditional focus/viewport owners are unchanged. The
[shared-row acceptance record](../../../../../docs/evidence/issue-126/README.md)
separates offline coverage from pending_host/unrun actual Electron comparisons
and complete validation/Review.
