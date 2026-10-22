# Controlled Inbox and resident settings (#66)

[index.ts](index.ts) exports Inbox, InboxProps and ResidentControls. They use existing
inherited typography/colors, native buttons/labels/focus styles and plain wrapped
text; no animation, transport, localStorage, model dispatch, approval or Electron
import exists. Shared committed-result Find uses scoped renderer stylesheet rules.

D owns validated private v7 loading, selected item/detail, current page/cursor,
busy/error state and Back/focus restoration. Follow next even on an empty filtered
page; refresh first page after read/hide changes. Detail reads are independent of
list membership. Opening/selecting never marks read: Mark read/Mark unread is an
explicit Engine desired-state write.

onNavigate emits the selected public item for destination routing. Treat this
renderer object as untrusted at IPC: submit only itemId and resolve its saved target
again in Engine. Route result/attention, routine, routine_proposal and action_approval
through distinct existing lookup/preview/review operations. Routine and Action
proposals never share approval authority, even for equal UUIDs. Unknown/expired
targets produce safe visible destination failures. No approval happens inside Inbox.

onReference(resultId) is a separate explicit draft-staging action: the parent
hands off the displayed untrusted report to the chosen ordinary chat. Only a
separate owner Send allocates a fresh public request UUID, validates the Engine
result binding and uses the existing admission journal. Navigation never sends.

ResidentControls receives Engine-owned desired settings and truthful Main platform
status, and emits the complete desired setting pair. Main reports unavailable tray
or denied/unsupported notifications visibly. Mutations never optimistically claim
OS enablement. Resident and notification opt-ins are independent.

Static React/element-callback tests cover escaped text, empty/error/filtered paging,
explicit read/hide/result-reference actions, busy guards and separate preview
navigation. These are not mounted Electron or OS accessibility certification.
D adds actual Inbox/keyboard/Back/focus/compact-size E2E scenarios to shared fixtures;
C runs the existing actual Electron baseline separately.

[Evidence and wiring checklist](../../../../../docs/evidence/p1-006c/README.md).


## D mounted parent

`../../../ProactivePanel.tsx` now owns v7 page/detail loading, saved-ID reauthorization, read/hide decisions, independent platform/desired settings and explicit Back/focus behavior. Result/task/routine/proposal/Action destinations stay distinct; `TaskWorkspace` and the existing Action review own follow-on decisions. Result references stage a normal draft and wait for owner Send. Default tests include the static suite, while [actual Electron evidence](../../../../../docs/evidence/p1-006d/README.md) separately verifies mounted flows and simulated OS adapters.

## Selected committed-result Find (#85)

The bound committed-result body now mounts the same `ResultAnswer` used by Tasks.
Its Find query/highlights/navigation are ephemeral, answer-only and keyed by the
public result ID. The answer scrolls in a bounded labelled keyboard region.
Search never marks an item read/hidden, navigates an approval or stages/sends a
request; the existing explicit controls continue to own those effects.

`result-selection.ts` owns only the selected destination's read lifetime. A new
saved-item request clears the prior selection/answer before awaiting, fences
obsolete item/result replies and verifies result/task/conversation bindings.
Absent task bindings, mismatches and failed reads show safe unavailable copy.
The controlled Inbox additionally suppresses answer content during loading or
unavailable state. Same-result parent updates retain Find. The Issue #105 window presentation memory
also restores the selected report and Find/reading state after ordinary Back or
a same-report tab remount; a new explicit item/result selection starts fresh. A loaded answer remains searchable
with the parent's visible connection warning after disconnection.

The shared matcher/lookup tests and saved-item selection tests are default
`pnpm test` inputs. Static React tests cover mismatches/loading/unavailable states;
actual Electron journeys create native reports, inspect real Inbox items and
compare read/hidden state before/after searching. Eight pure tests passed locally;
dependency-backed and Electron checks were unavailable here. See the
[Issue #85 acceptance record](../../../../../docs/evidence/issue-85/README.md).

## Unread pages (Issue #91)

The controlled Inbox accepts unreadOnly, pageStatus/hasPage, connected and an
explicit onUnreadOnly callback. `page-controller.ts`, composed by ProactivePanel,
owns only page/filter generations. Changing a filter clears incompatible content;
loading, unavailable, confirmed empty and retained stale pages remain distinct.
Checkboxes stay mounted/focusable during page reads. Refresh retries first page;
Next is explicit even after an empty 32-position scan. Disconnect retains content
and local Find while disabling live controls. Detail buttons use guarded
aria-disabled during mutations to retain keyboard focus.

Selection/result lookup is independent: row removal never chooses a replacement,
and an out-of-filter selection is explained. A confirmed decision refreshes the
current first page while retaining the same result component/Find/reader. Tabs
keep the ephemeral filters; panel/conversation remount resets them. Existing
uncertain-write closures remain authoritative and filtering cannot replay them.
[Protocol and evidence](../../../../../docs/evidence/issue-91/README.md).

Issue #103 carries a reauthorized action_approval's complete public
conversation/proposal binding into the shared exact Action destination. A saved
result's explicit Open also carries its exact task binding to Tasks; the existing
private full detail supplies its result ID. Neither route selects the originating
ordinary chat, marks an update, supplies consent or dispatches work. Action and
routine-proposal discriminants remain distinct. See the
[exact destination evidence](../../../../../docs/evidence/issue-103/README.md).


Saved Action Open captures its source before the read clears selected detail.
Stable item-bound detail/refresh markers let root Back resolve a remounted control
without retaining obsolete content or inferring authorization. Direct task-result
Action navigation invalidates older saved-ID reads before root handoff; both
success and failure relinquish obsolete destinations. Focus restoration waits for
enabled rendered controls and respects deliberate movement during authorization.
The held-port panel/root Electron regressions are separate from native restart
and authorization evidence in the Issue #103 record.


Explicit task navigation shares the parent saved-navigation fence. Starting a
new detail/result read retires older item/result authorization before it can apply
a saved task target. The pending version is cleared only by that request's own
completion or explicit retirement; later navigation remains valid. Idle confirmed
Inbox content is retained when there is no pending handoff. This changes Renderer
ordering only and introduces no read/hidden decision or execution authority.


The parent uses selection suspension on disconnect: fence pending item/result
replies while preserving only the current confirmed answer, with no replacement
emission that would unmount local Find. Pending/unavailable answers are never
retained as confirmed; non-result metadata stays idle without a report failure, and a previous result cleared by a new selection cannot
return. The parent warning and disabled live controls communicate freshness;
reconnect does no automatic read. Explicit replacement retains clearing invalidation. Unmount disposes the old
read lifetime while keeping only confirmed report presentation for ordinary Back. Default disconnection tests execute the actual parent
effect with real controllers; native Inbox/Result Find journeys separately check
answer/query/reader/focus preservation after terminating the Engine.

Issue #105 makes result follow-up a synchronous handoff of the exact already
loaded validated report. The parent verifies its result/task/origin against the
selected saved item, retires older saved navigation and asks the shell draft
owner for a staging disposition. It performs no additional result read or UUID
allocation. Refusal is an alert beside the report and leaves it mounted with
Find/reader/control state. Only confirmed local staging closes the source;
only separate owner Send binds/submits an ordinary request through existing
Engine validation and journal semantics. See the
[acceptance and command record](../../../../../docs/evidence/issue-105/README.md).

The Issue #105 shell supplies window-only presentation memory for ordinary Back.
The selected exact saved item/report and Find query/occurrence/reader offsets can
be restored without another inbox_item/result_get. Cleanup disposes old read
lifetimes, retains only confirmed presentation and converts pending content to
unavailable. A new explicit selection clears the previous reader. Restoring an
open Find does not focus its old input. Consumed platform navigation and saved-task
navigation generation also survive Back; a genuinely later saved navigation still
starts fresh exact lookup. Ordinary draft/reference/admission ownership stays in
the shell; no read, stage, send or mutation is replayed by restoration.


Saved-destination read failures keep their specific safe Inbox alert through the
outer operation handler. Failed reauthorization offers refresh guidance without
opening an approval or changing read/hidden decisions. The connected regression
executes the production callback, navigation and selection controller before
rendering this alert, and compares both Action-navigation Electron expectations
with that output. Existing mounted fallback and owner-moved-focus assertions stay
in place. The [Issue #111 host correction record](../../../../../docs/evidence/issue-111/README.md#supplied-full-electron-validation-saved-navigation-alert-assertions)
separates the supplied failed full run from pending corrected-head Electron/Review.

Issue #126 gives saved-update rows the shared presentation-only Nova WorkRow.
The native ordered list/direct li, original item order, explicit read/hidden
controls, exact saved-ID selection and outside-filter detail remain. A decorative
pale dot accompanies Unread; opening/Find never changes decisions. Scoped dark
controls and full wrapped metadata preserve disconnected/busy guards. See the
[shared-row evidence](../../../../../docs/evidence/issue-126/README.md) records
actual validation, matched native captures and independent acceptance.
