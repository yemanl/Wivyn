# Controlled Inbox and resident settings (#66)

[index.ts](index.ts) exports Inbox, InboxProps and ResidentControls. They use existing
inherited typography/colors, native buttons/labels/focus styles and plain wrapped
text; no animation, transport, localStorage, model dispatch, approval or Electron
import exists. No global CSS/root mount is changed.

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

onReference(resultId) is a separate explicit new-request action: D stages displayed
untrusted result context in the chosen ordinary chat with a fresh public request
UUID and existing admission journal. It never silently sends on navigation. Engine
result binding is revalidated.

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
