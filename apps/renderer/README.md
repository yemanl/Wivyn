# Wivyn desktop renderer

This React/strict TypeScript UI runs in the real Electron window at a secure app-local origin. It polls the narrow preload bridge, validates public DTOs, and renders model text as text. It never calls the legacy Engine HTTP service. `apps/web` remains the separate browser development diagnostic.

The merged T-8 frame uses Nova Sidebar and a resizable desktop split with a durable width preference. `main.tsx` retains the selected conversation/Info header, existing sidebar entry points and anchored composer. `useConversation.ts` owns snapshot/admission/draft state. The T-9 conversation slice composes AI Elements and prompt-kit while the existing Transcript Find/follow controller retains reading ownership. The [dark design baseline](../../docs/design/README.md) supersedes the temporary historical shell.

Accessible readiness, independent durable conversations, Enter to send, Shift+Enter newline, composition-safe keyboard handling (including keyCode 229), pending/answered/failed states and retained ambiguous submissions remain. A submit ACK never creates an assistant answer. Sending requires a configured connected Engine; keyless history remains readable. Unknown admission makes the original draft read-only until reconciliation or same-ID retry. The composer remains editable while disconnected for ordinary drafts. Completed provider failures do not offer an invented same-request regeneration feature.

The preserved Issue #17 behavior includes Wivyn / Info chrome, 12px status/help labels, a single neutral keyboard focus outline (Highlight in forced colors), and truthful local-history/provider transmission copy in Info. The textarea uses native CSS `field-sizing: content` supported by the pinned Electron Chromium: 53px initially, growing to `clamp(53px, 18dvh, 126px)` before internal scrolling. No React height effect or dependency is needed; the controlled draft and 4,000-character cap remain.

The transcript scrolls independently of the anchored editor. Durable content changes follow only when the reader was near the bottom; ordinary snapshot polls do not force-jump. Latest messages returns to the end. Text is rendered without raw HTML, wraps and remains selectable. Conversation ID is inspectable in a native details disclosure rather than permanently occupying the reading space.

Build with `pnpm build`; launch with `pnpm dev:desktop`; verify actual Electron behavior with `pnpm e2e:isolated` for unattended macOS agents (`pnpm e2e:desktop` inside Linux/Xvfb). DOM composition dispatch is not native Pinyin candidate proof. Long-history performance/virtualization, OS screen-reader testing, packaging and final visual approval remain follow-ups.

Issue #21 keeps drafts, retained ambiguous requests, cached snapshots and reading positions scoped by conversation UUID while the window is open. Poll results and submit errors check the current selected ID before updating visible state. Switching never aborts Engine work. Main persists selection separately; ordinary drafts are not persisted across quit. New archived messages are disabled; restore enables them. The title form uses a trimmed 1–100 character bound; no naming model call.

A validated journal-capacity rejection restores an editable unsent draft and explicitly disclaims saving across quit. Other uncertain submit failures retain the original in-window identity for reconciliation without promising persistence after a filesystem failure. Selection-preference warnings remain visible while history and navigation work.


The existing `memory/MemoryManager` is mounted from **Memories** in the context bar with a stable private preload client and verified conversation-keyed lifetime. Busy/uncertain writes lock navigation; idle selection changes remount attribution safely. Keyless CRUD, source/revisions, conflict/read reconciliation and plain-text rendering preserve the standalone component behavior. Actual Electron scenarios cover lifecycle/recall, compact geometry, keyboard/media and ambiguous writes; see [integration evidence](../../docs/evidence/issue-27/README.md). No memory state is saved to localStorage.


Issue #36 adds the compact automatic-memory switch and provider disclosure to the existing panel. Automatic/manual provenance and user/automatic authority are plain text; user editing preserves original source. The panel reloads records explicitly through Search / reload; background learning does not change chat response handling.


P1-004D mounts native `ActivityView` in the existing transcript and the **Skills & actions** panel from the context bar. `Capabilities.tsx` pins attachment identity before event reads, reduces real bounded frames and reattaches on gaps/disconnect. Final answers remain exclusively in the committed transcript. Skills toggles await Engine settings; periodic refresh cannot overwrite a newer mutation. `ActionReview` receives exact immutable previews; decision replies describe recorded approval and authoritative polling observes execution/application. Unknown replies never trigger automatic decision retries. Panel Back restores keyboard focus. [Real Electron evidence](../../docs/evidence/p1-004d/README.md) covers these paths.


## P1-005D execution integration

The existing React shell uses only the validated preload bridge. Skills & actions mounts local Skills, exact Action review, Web status/enable/revoke, McpManager and TaskCenter. Explicit startup configuration and restart install Web tools; the panel reports unavailable installation truthfully. Owner-selected MCP configs stay Engine-only; opening the panel never Connects.

Task drafts and immutable create UUID/request payloads survive panel/conversation switches in-window. Committed tasks/answers live in Engine storage; an unconfirmed create can lose its in-window retry identity on quit. Task Activity uses independent bounded streams and never replaces chat observation. Quitting Wivyn stops execution until reopen; cancellation cannot undo effects. Typography/layout/composer/IME behavior retain the existing shell. See [contracts](../../docs/CONTRACTS.md) and [integration evidence](../../docs/evidence/p1-005d/README.md).


## P1-006D mounted proactive flows

The context bar opens `ProactivePanel` with Inbox, Routines, Tasks and Settings. It composes the existing controlled RoutineEditor/Center, Inbox/ResidentControls and paged TaskHistory/Result UI. `TaskWorkspace` also replaces the old lifetime-list parent in Skills & actions. Summary pages retain cursors/filters, follow empty-page next, and fetch details/results on demand. Pending previews reload original immutable payloads after Renderer loss; revised pending/confirmed definitions use new proposal IDs and exact owner confirmation.

Manual task review captures current public capability selections, allowance and immutable task/request/retry-of IDs. Unknown replies retain original operation closures and reconcile authoritative state. Task Activity remains independent of chat. Result reference stages an untrusted quoted excerpt into the existing draft; it never sends automatically, and owner Send uses the existing journal/new request ID. Main platform status reports actual tray/notification availability separately from desired settings. Read/hide/approval actions stay explicit.

Use `pnpm e2e:isolated` on macOS. [Mounted Electron evidence](../../docs/evidence/p1-006d/README.md) is separate from static component checks and OS adapter simulations; native IME/screen-reader/OS permission certification remains deferred.


PR #72 review follow-up retains unknown manual admissions, but a validated
refusal plus authoritative `task_detail` not-found releases Cancel review while
keeping the draft for fresh permission review. Saved attention targets carry
both public conversation/task IDs into a direct detail read, including archived
or later-page work, independently of the selected chat. Selected detail precedes
the history list so the target is visible on navigation. Notification navigation
uses this same route after Renderer recreation. See [regressions](../../docs/evidence/p1-006d/review-72/README.md).

## Issue #75: Find in the selected saved conversation

**Find in conversation** and Ctrl/Cmd+F open a labelled query field in the visible
conversation view. Previous/Next and Enter/Shift+Enter in the query wrap through
individual occurrences in saved request order, user text before committed answer
text. Escape or Close Find clears the query/highlights and restores launcher
focus. Buttons retain their ordinary keyboard activation. The field accepts up
to 200 UTF-16 code units (the native `maxLength` convention), including pasted
whitespace. Matching uses literal non-overlapping substrings, folds English A–Z
only, and preserves exact Chinese, punctuation and all source offsets. Highlights
use React text nodes and `mark`; HTML-like answers remain inert/selectable.

`transcript-find.ts` derives results from the selected UUID's existing validated
snapshot. Find makes no bridge or model request, stores no index/query, and cannot
search other conversations, drafts, unadmitted journal inputs, Activity, tools or
hidden tasks. Switching conversation clears Find before the next frame, including
while history loads. Missing/mismatched history reports loading/unavailable;
disconnected history remains locally searchable with its existing status.

Explicit query/navigation actions scroll only the transcript viewport and suspend
following. Identical polls and new committed answers keep the active occurrence,
focus and reading position. Clearing/closing Find keeps that reading location;
Latest messages returns to the bottom and restores following. Existing drafts,
admission identities and per-conversation reading positions keep their original
ownership. The hidden conversation view does not handle shortcuts while Memories,
Skills & actions or Routines & inbox is open.

Dependency-free matcher tests run with
`node --test apps/renderer/src/transcript-find.test.mjs`. The existing automatic
Desktop spec discovery includes `tests/desktop/find.spec.ts`, using the actual
Electron fixture and native durable store. At tested SHA
`54647f81e291328ce1ae04ddc833cfb1f26062fa`, the supplied controller review reports
**59/59 isolated Electron tests passed**, including all six Find scenarios, and
successful verification gates (451 core/integration tests; 19 script tests passed,
one platform skip). The [Issue #75 validation record](../../docs/evidence/issue-75/README.md#verified-source-and-command-results)
links the review and successful hosted CI, records synthetic artifacts at
`e2e-artifacts/run-CEDuC9/`, and preserves earlier failures as historical evidence.
This remains selected-conversation Find, with no indexed or large-history
performance claim and no native OS accessibility certification.

## Issue #79: Filter saved conversations by title

The sidebar's labelled **Filter conversations** field filters the currently loaded,
validated conversation metadata by literal stored-title substring. Matching trims
query edges and folds only English A–Z; Chinese, emoji, punctuation and other
characters remain exact. The native input limit is 100 UTF-16 code units. The
polite count counts conversations, including archived entries and distinct UUIDs
with duplicate titles, in their original order. The appended archive label is
excluded from matching. Empty/whitespace queries show every loaded conversation;
zero results show **No matching conversations** only after metadata is available.

The query lives only in App memory. Explicit selection and panel navigation keep
it; activating **New conversation** clears it before the existing creation flow,
including failed creation. Renderer recreation and full restart start empty.
Escape in the field clears it and retains focus; Enter in the field has no
selection/send action. Composition and keyCode 229 cannot trigger clearing or
submission. Ctrl/Cmd+F keeps its selected-transcript Find behavior.

The full `useConversation` list still owns current metadata and selection.
Filtering a selected row out displays its title in an outside-filter indication
and keeps its history, draft, management controls, reading position, Find state
and retained admission identity. Rows continue selecting their public UUIDs with
the existing navigation locks. Rename/archive/restore and normal validated polls
update the filtered view without resetting the query. Loaded metadata can still
be filtered after Engine disconnection, alongside the existing warning.

Filtering performs no bridge/model request or durable mutation and writes no
query to storage or logs. It searches titles only; transcript Find remains a
separate selected-history tool. No index, ranking or list scalability claim is
made. Focused tests run with
`node --test apps/renderer/src/conversation-filter.test.mjs`; five actual Electron
journeys are automatically discovered in `tests/desktop/conversation-filter.spec.ts`.
Their [acceptance map and local validation limits](../../docs/evidence/issue-79/README.md)
distinguish executed checks from the required isolated desktop evidence.

The metadata-refresh regression resolves the exact target UUID from the validated
list inside the Electron page before updating it, retaining the contract's branded
conversation identity and asserting the reply UUID/title. The acceptance record
includes the supplied controller typecheck failure and the local rework checks;
no complete desktop pass is claimed.

## Saved-conversation pins (Issue #83)

The selected conversation's sidebar management area now offers **Pin conversation**
or **Unpin conversation**, based on confirmed Engine state. Pinned rows show plain
text **Pinned**, also associated with their selection button as an accessible
description. A stable partition puts pinned entries first and retains original
registry order within both groups until explicit manual sorting (T-13 below);
pin time is not a ranking. The title-only
filter runs afterwards, counting conversations and retaining its existing query
lifetime. Selection/current metadata still use the complete original list.

The independent pin controller captures target UUID/desired boolean before awaits
and fences delayed reads using mutation epochs, read order and native revisions.
Saving, unknown and unavailable states have explicit status text. Unknown writes
reconcile without automatic replay. Explicit retry eligibility stays false until
a valid current read shows the original desired state remains unmet; the
controller rejects retry calls while that read is pending or unavailable, and
after the change is confirmed. **Retry original pin change** keeps the original
target even after selection changes. A failed first read disables writes;
after a successful read, failures retain confirmed ordering/indicators with a
warning. Capacity explains the 32-pin limit and allows unpinning. Keyless pinning
uses only the private bridge and sends no provider request.

`ConversationPinControls` keeps the primary and retry buttons mounted during
saving and the post-mutation reconciliation read, using guarded `aria-disabled`
so waiting does not drop keyboard focus. Retry activates only after reconciliation
confirms the original desired state is still unmet.
A failed retry retains its focused button. When authoritative completion removes
the retry button, focus moves to the adjacent Pin/Unpin button only if the retry
button still owns focus; completion respects any focus the user moved elsewhere.
The transfer uses `preventScroll`. Navigation locks/disconnection/unavailable
state still use native disabled. Enter/Space, composition/keyCode 229 guards, forced-color focus and existing
theme/reduced-motion styles apply. Pinning does not select, modify drafts, clear
Find, scroll history, change archive restrictions or cancel work. Ordinary Find
still clears on explicit conversation switches. Pin state is never written to
localStorage or renderer files.

Default-discovered regressions include pure ordering/filter checks, connected
native/message-port/controller tests and seven real-Electron journeys in
`tests/desktop/conversation-pins.spec.ts`. The [acceptance record](../../docs/evidence/issue-83/README.md)
separates local checks from supplied controller evidence. A separate mounted
focus regression in `tests/desktop/conversation-pin-focus.spec.ts` bundles the
production controls into an additional test-owned region of the actual Electron
window, drives controlled saving/failure/success presentation and uses real
Tab/Enter/Space navigation. It checks activation guards during saving and
reconciliation, focus retention, completion transfer and respect for moved focus, while leaving the actual bridge,
Engine pin state and trusted fixture untouched. This controlled-view regression
is focus evidence only; the seven original journeys cover real native persistence.

## Issue #85: Find in a committed task result

Tasks → **View committed result** (also in Skills & actions) and Inbox → **Task
result** share `features/tasks/ResultAnswer`. **Find in result** opens a labelled
multiline query with a 200 UTF-16-unit limit, polite occurrence count and wrapped
Previous/Next navigation. Enter/Shift+Enter navigate inside the query; Escape or
Close Find clears search and restores launcher focus with `preventScroll`.
Composition/229 guards apply. There is no global shortcut; conversation Find
keeps its existing ownership and state.

Only the currently loaded validated answer is searched. Literal non-overlapping
matching folds English A–Z only and preserves saved offsets/text, including
Chinese, emoji, whitespace, newlines and HTML-like content. React text nodes and
`mark` keep the answer inert, selectable and wrapped. Query changes select the
first occurrence; explicit navigation reveals it inside the bounded labelled
keyboard-scrollable answer region, without scrolling ancestor panels. Same-result
rerenders/history polls do not move focus or the reader.

The public result ID keys ephemeral search state. Replacement and a fresh explicit
lookup start closed. Issue #105 retains same-report Find/reading presentation
through ordinary Back and tab remount; complete Renderer restart starts empty. Dedicated
selected-result and saved-Inbox-item lookup fences clear old content before
awaits and reject obsolete replies and mismatched result/task/conversation IDs.
Loading/unavailable views never fabricate a report. Loaded results remain locally
searchable after Engine disconnection, with the existing connection/history-read
warning visible. Search performs no bridge/model call or durable mutation and
does not stage a follow-up. Source references and explicit follow-up/approval
controls retain their existing owners.

The default tasks/inbox test globs include matcher, static React and asynchronous
lookup regressions. Six actual native-task Electron journeys are discovered in
`tests/desktop/result-find.spec.ts` using the unchanged fixture. In the isolated
coding container, eight new pure tests and five existing matcher tests passed;
React/typecheck/full-suite and Electron execution were unavailable. See the
[acceptance and command record](../../docs/evidence/issue-85/README.md) for exact
limits. Full exact-head local gates and independent review remain required.


`ResultAnswer.tsx` explicitly imports the React runtime so both the root `tsx`
test runner's classic JSX calls and the renderer's automatic JSX build can render
it. Supplied validation found five rendering failures before this correction;
existing shared-answer and connected Tasks/Inbox tests cover the affected paths.
Their corrected execution remains unavailable in the coding container; the linked
acceptance record records the failed run without a passing-suite claim.

## Issue #87: Inspect saved automatic-memory sources

Automatic-origin records in Memories offer **Inspect automatic sources**,
including records later maintained by the user. One inspector captures the
memory UUID/revision/authority and displays **Original automatic source** plus
**Latest automatic correction** when present. Identical provenance shares both
roles; manual records do not infer a source turn. Messages are selectable,
wrapped React text with public conversation/request/hash attribution. Copy
explains that these are saved messages, not reconstructed extraction quotes,
verified hashes or proof that current memory text is correct.

`main.tsx` injects only the existing explicit `getConversation(UUID)` read into
`memory/`. Strict shared envelope validation and exact conversation/request
matching require an answered committed outcome; pending journal payloads, other
turns and assistant answers are excluded. Each explicit open/retry reads at most
two distinct conversations and deduplicates shared conversations. List rendering
does no prefetch; no source cache/index/logging/persistence or new bridge method
is added. Existing reads can perform their normal exact-match journal cleanup.

Each source loads/fails independently with explicit retry. Generation and
captured identity/revision/provenance fence delayed replies; close, replacement,
observed memory change/removal and panel/conversation remount clear obsolete
excerpts. Reopening reads afresh. Loaded excerpts stay readable after disconnect
with a freshness warning; new failures stay unavailable. Chat selection, ordinary
draft, Find/reading state, filter/pins, ongoing work and admission/write recovery
retain their existing owners and locks.

Keyboard controls, polite statuses, composition/229-safe Escape ownership,
`preventScroll` focus return, scoped light/dark/forced-color/reduced-motion styles
and compact wrapping are included. Shared snapshots remain full and unpaginated.
Default memory test discovery includes the new lookup/controller/static checks;
five real native Electron journeys are in `tests/desktop/memory-sources.spec.ts`.
They are authored but unexecuted in this dependency-free coding environment.
See the [acceptance and actual command record](../../docs/evidence/issue-87/README.md)
for the A1–A9 map and controller verification requirements.

## Issue #89: inspect enabled local Skill instructions

Skills & actions offers **Inspect instructions** only for enabled rows. A single
labelled viewer captures the exact public Skill ID and displays its name, ID,
relative path and normalized current local body as selectable, wrapped React
text. Disabled rows explain the enablement requirement. Inspection itself makes
no provider request and never enables a Skill; model use remains separately
disclosed. Text is untrusted, grants no permissions and is not historical model
context or proof of compliance.

`skill-inspection.ts` supplies an independent read-only generation controller;
`SkillInstructions.tsx` renders loading, last-read success and truthful unavailable
states, explicit same-ID retry and close. Each attempt clears old text and does
one lookup. Same-ID metadata polls preserve focus/reading without body-prefetch.
Close, another inspection, unmount, observed removal/replacement/disablement and
initiated disable invalidate old work. The existing settings mutation epochs and
uncertainty handling remain authoritative. Disconnect retains loaded text with a
freshness warning; retry/open clears it and can fail honestly.

Keyboard scrolling, announced status/errors, composition/229-safe local Escape,
labelled controls, `preventScroll` launcher/fallback focus, theme tokens, forced
colors, reduced motion and compact wrapping are scoped to the viewer. The chat
shell still owns selection, ordinary drafts, Find/reader, filter/pins and retained
admission UUID/message. No renderer storage or Engine/runtime import is added.
Default-discovered controller/static regressions and five real-Electron journeys
are mapped with execution limits in the [acceptance record](../../docs/evidence/issue-89/README.md).

Issue #89 Desktop enable/disable regressions activate the controlled Skill
checkbox once, then await the captured exact ID's persisted Engine state and
matching UI state. The checkbox follows confirmed settings after an asynchronous
reply; tests do not require optimistic checked state when the click completes.
All viewer/body, focus, restart and recovery assertions remain. The
[acceptance record](../../docs/evidence/issue-89/README.md#supplied-controller-validation-and-asynchronous-toggle-correction)
distinguishes the supplied failed Desktop run from checks of the corrected spec.

## Unread Inbox filter (Issue #91)

Routines & inbox → Inbox offers a native **Show only unread updates** checkbox,
initially unchecked. It combines with the separate hidden view and requests
bounded Engine pages through `proactive.inboxFiltered`. Changing either filter
clears old rows/cursor before loading. An empty page with a cursor explicitly
offers Next page; there is no automatic traversal or global unread count.
Refresh inbox explicitly retries from the beginning, including after cursor
failure. Membership high-water is fixed per traversal while read/hidden flags
remain current; new events and flag changes behind a cursor may need refresh.

The page controller fences late replies and unmounts independently of saved-ID
selection and mutation recovery. Confirmed Mark read/hidden decisions refresh
current filters without replacing selection/result; an excluded selection stays
open with an explanation and preserves result Find/reading. Filtering and
inspection never mark read or approve/stage/send work. Uncertain writes retain
the original explicit recovery path. Same-view read failure can retain confirmed
rows with a stale warning; a failed new filter cannot show old rows as matches.
Disconnected confirmed content/Find remains usable while live controls disable.

Filters survive tab switches only within the same panel; remount/Renderer
recreation resets them and stores no preference. Checkbox and detail-control
focus survive asynchronous reads/decisions. Existing native keyboard/media/theme
styles apply. Default Inbox tests cover controller races and presentation; six
real-Electron journeys use unchanged fixtures and native tasks, including a
34-completion prefix and full keyless restart. See [acceptance and local checks](../../docs/evidence/issue-91/README.md).

## Issue #93: show only active confirmed routines

Routines & inbox → Routines adds a labelled native **Show only active routines**
checkbox, initially unchecked. It asks the Engine for bounded saved-history pages,
keeping catalog order and explicit **Load more routines** even for an empty
matching page. Counts describe only the current page. Refresh starts at the
beginning; later additions or lifecycle changes behind a cursor may require it.
Active describes saved lifecycle state and does not promise execution readiness.

The panel's routine-page controller fences page/occurrence success and failure
by generation and mounted lifetime. Filter changes clear incompatible rows,
occurrences and cursor before awaiting. Loading, unavailable, confirmed empty and
stale confirmed content have distinct copy; disconnect retains confirmed content
with a warning and disables Engine operations. Checkbox/Refresh focus stays on
its native control during reads. Existing focus, theme, compact layout,
forced-color/reduced-motion and composition guards remain in use.

Filter state survives tabs in one panel and resets on panel/conversation remount
or Renderer recreation. Saved-routine Inbox navigation clears it and fetches the
exact UUID/conversation binding directly, including paused/ended later-page
records, scrolling that target into view. Proposals and modification drafts stay
independent. Confirmed lifecycle operations refresh the current filtered first
page; unknown mutations retain their captured original inputs and recovery path.
Chat selection/drafts/Find/reading, title filter/pins, admission journal and running
work retain their existing owners. No filter preference, index or new timer is
stored. [Acceptance and local validation](../../docs/evidence/issue-93/README.md)
map default-discovered tests and actual Electron journeys to A1–A9.

## Issue #97: resolve attention from its exact saved detail

An Inbox attention target opens independent task detail before the composer/history,
including archived/later-page work from another conversation. Saved instructions,
public conversation/task/request IDs, original reason, archive/status/allowance and
open/closed check state remain visible without selecting its ordinary chat. Detail
and history share attention presentation. Accepted history rows retain mutable
status/counters/result state; a changed selected summary refreshes full detail
without discarding instructions. Verified closure facts survive older page reads
and destination changes.

Explicit closure uses the existing private Engine operation and separately refreshes
full authoritative detail. Refusal explains stopped-proof/Action prerequisites and
occupied capacity; unknown reply retains its original binding/request UUID. No
read, refresh, remount or reconnect repeats a mutation. A window-only closure
session and saved destination preserve reconciliation through panel navigation.
Pending, disconnected or unavailable detail disables lifecycle decisions. Loaded
content can remain with a freshness warning, including when closure committed but
the follow-up read failed. The Engine alone decides closure and its timestamp.

Verified closed attention offers **Review a new task attempt**. Review shows exact
instructions, original source conversation, fresh task/request IDs, current tools,
new allowance and original `retryOf`; Cancel creates nothing. Confirm uses the
existing admission. Immutable confirmed attempts survive unknown replies and panel
remount, with an in-flight guard across instances; same-operation retry retains
identity. Unconfirmed operations are not durable across complete Renderer loss.
Closure does not undo effects, approve/resume an Action or replay old work.

The detail has inert selectable wrapped instructions, a labelled keyboard-scrollable
viewport, native controls/status, visible focus and composition/229 handling with
existing theme/media styles. Connection state now reaches Tasks in both proactive
and Skills & actions entry points. Existing chat, Find/results, Inbox/routine
filters and admission recovery keep their owners. See the [A1–A10 regression map
and actual local checks](../../docs/evidence/issue-97/README.md); dependency-backed
and actual Electron execution remain unavailable in the coding container.


When closure refuses because native execution has not finished stopping, the
fixed explanation gives the existing recovery path: quit/reopen Wivyn, refresh
the exact task and explicitly request closure again. Startup reconciliation owns
native abort completion; closure never enables global scheduling or waives
stopped proof. A related unresolved Action still requires its separate authorized
review. The [supplied validation and correction record](../../docs/evidence/issue-97/README.md#supplied-isolated-electron-failures-and-stopped-proof-recovery)
records the 100/102 historical Electron result and unexecuted corrected journeys.


Reconciliation projects a retained closure input onto exactly taskId and
conversationId when capturing detail selection. The mutation's requestId stays
in the window-only closure session and is reused only for explicit closure retry;
it never enters a strict task-detail read. Refused and unknown reply regressions
reject extra read fields after remount, covering the same boundary as Main's
validated private bridge. The [historical strict-input validation and correction](../../docs/evidence/issue-97/README.md#strict-reconciliation-binding-and-supplied-101102-validation)
distinguish passing local controller checks from unavailable corrected native and
Electron execution; full acceptance is undemonstrated.


TaskWorkspace announces disconnected history/result freshness even when the owner
opened only a committed result and no exact task detail. Connection state directly
supplies a status and the canonical history-read warning when no other operation
error exists. Suspended polling need not fail to display the warning; existing
mutation errors, loaded summaries/report and local Find stay in place, while
Engine controls disable. The [supplied validation and disconnection regression](../../docs/evidence/issue-97/README.md#workspace-disconnection-warning-without-selected-detail)
record passing attention/native journeys, the remaining Result Find warning
failure and locally unavailable corrected Electron execution.


The preservation regressions compare saved task summaries using the same innerText
mode before/after disconnect. The Skill/chat journey waits for the existing
scheduled launcher-focus return before typing and checks the original
conversation's pending admission and same-request completion around inspection.
The [latest supplied failures and test boundaries](../../docs/evidence/issue-97/README.md#summary-text-comparison-and-skill-return-focus-boundary)
record exact validation limits. These spec corrections change no product runtime,
Activity semantics, fixture, harness or test gate.


The task workspace fences history by page generation and the retained attention
session's mutation version. Closure start/outcome invalidates in-flight pages;
post-operation history refresh remains independent of selected detail. Confirmed
closed-attention status, reason and timestamp are retained by public binding in
this window, so selection/remount cannot restore an old open control. Until full
proof or a fresh closed summary is available, an affected open row stays disabled.
History never receives a blanket overlay from old selected detail. Changed
summaries mark full detail stale and reread it; identical polls do not repeat
failed detail reads. See the [independent Review and workspace regressions](../../docs/evidence/issue-97/README.md#independent-review-workspace-freshness-and-closure-fences)
for the passing historical suite, uncovered A6/A9 defects and local execution limits.

## Issue #99: restore confirmed task admissions after full restart

Both mounted task workspaces use Main custody when available. Explicit Confirm
saves the exact reviewed payload before forwarding; successful replies still
require matching read-only proof before acknowledged cleanup. Unknown replies
retain recovery independently of Renderer Maps, history pages or ordinary chat
selection. Unconfirmed reviews/drafts remain ephemeral.

**Retained task confirmations** discovers at most 64 public bindings and explicitly
opens one exact saved review: original origin/task/request IDs, normalized
instructions, ordered capability UUIDs/labels, all allowance values and retryOf.
Reconcile is read-only. Verified admitted permits acknowledgement without resend;
verified absence permits only **Retry original confirmation** or **Cancel retained
confirmation**. Main rechecks authority/order for either. Failed/mismatched reads,
disconnect and corruption keep decisions disabled. Persistence uncertainty blocks
new reviews until relaunch rereads disk. A current-policy refusal never replaces
saved grants, allowance or IDs. Another origin can proceed independently.

The independent controller fences generations, destinations and connection/panel
lifetimes. Saved text is inert/selectable/wrapped. Native labelled controls,
polite status/alerts, composition/229 handling, guarded aria-disabled during waits,
focus return, compact wrapping, theme/forced-color/reduced-motion styles preserve
keyboard inspection. No read automatically confirms, retries, enables capabilities,
approves Actions, closes attention or changes selected chat/drafts/Find/reading.
[Evidence and A1–A12 map](../../docs/evidence/issue-99/README.md) distinguish executed
pure tests from authored disk/native/React/Electron coverage.


The task instruction field uses a unique explicit label association; its saved
or edited value never becomes part of the label text when a review is cancelled
and reopened. The recovery Electron journey asserts the same exact labelled
field retains its editable draft before creating any confirmation.


Retained-confirmation cleanup transfers focus to **Refresh retained confirmations**
when React detaches the decision controls, only while focus is still inside those
controls. The transfer uses `preventScroll` and does not depend on the action
promise or later discovery finishing. Failure keeps the controls mounted and
preserves focus; a deliberate move elsewhere is respected. The supplemental
mounted production view/controller regression holds public cleanup/discovery
ports for both acknowledgement and absent release. Actual native restart journeys
remain separate evidence. See the [focused failure/correction record](../../docs/evidence/issue-99/README.md#supplied-focused-failures-and-cleanup-focussource-binding-corrections).


Successful acknowledgement/release retires the exact shared admission attempt even
if the workspace unmounts before the reply. This settlement uses a session callback
separate from view subscriptions; stale completion cannot retire a newer or unrelated
attempt. Definite Main preflight rejection removes only the rejected attempt,
keeps its draft editable and reports the capacity/request-size bound. Unknown
forward or filesystem outcomes stay unresolved. Verified admission is retained
independently of transient status copy, so a latched cleanup/discovery failure and
disconnect still distinguish admitted work from uncertain local removal. See the
[review regression record](../../docs/evidence/issue-99/README.md#independent-review-r1r5-corrections).

Normal confirmation shares its exact matched proof with recovery before automatic
local acknowledgement, independently of panel subscriptions. A failed cleanup
therefore identifies the admitted task and source rather than reporting a missing
admission reply. The retained admission session rejects another admission send
while only cleanup remains unresolved; failure or panel loss does not erase the
proof. Another inspected envelope retains its own identity. Connected controller
and mounted real-file cleanup-failure coverage is recorded in the
[normal-confirmation correction](../../docs/evidence/issue-99/README.md#normal-confirmation-proof-before-automatic-cleanup).

## Issue #101: choose manual-task capabilities and allowance

Both task entry points now show the shared `ManualTaskConfiguration` before
read-only final review. First successful discovery visibly selects all current
capabilities once; native UUID-keyed checkboxes allow any subset, including none.
Explicit refresh preserves choices and leaves later grants unselected. Unavailable
saved selections require deliberate deselection/reconfiguration. Clearing one retires
its checkbox; focus returns to **Refresh task capabilities** only if that checkbox
still owned focus when React removed it, using `preventScroll`. Failed discovery
is unavailable rather than an empty result; generation/origin/continuation,
connection and mount fences reject obsolete replies.

Model requests accept integer 1–32, tool executions 0–128 and duration exact
integer 1000–3600000 **milliseconds**; defaults remain 8/16/600000. Inputs retain
invalid text with field-associated errors and guarded keyboard/direct submission.
Validation checks decimal digits before numeric conversion, rejecting fractions,
exponent/hexadecimal notation and underflow that could otherwise round onto a
valid boundary. Edit/cancel review returns focus to capability Refresh if discovery
fails; cancelling a separate new attempt restores the ordinary configuration and
returns focus to Refresh. Focus waits for enabled controls, uses `preventScroll`
and preserves deliberate focus moves during asynchronous discovery.
Review copies instructions, origin, UUID-sorted public choices, allowance, fresh
task/request UUIDs and retryOf into a frozen object. Edit/cancel explicitly returns
to configuration; only final Confirm enters existing admission/custody. Ordinary
in-window drafts/choices remain ephemeral across full restart. Separately configured
new attempts keep saved source/instructions/retryOf and use fresh current choices
and allowance; cancellation creates nothing. Entering new-attempt configuration
queues focus on **Cancel new attempt** until lookup/discovery finish and the
rendered control is enabled, including when capability discovery fails. The
request is bound to the exact source/earlier-task identity and continuation
version, uses `preventScroll`, and retires on deliberate focus movement (even if
that control later blurs), cancellation, origin/detail changes, disconnect or
unmount. No disabled control receives an early focus request. If the initial
exact-task lookup rejects or its identity/stopped-proof validation refuses entry,
the pending outcome instead restores the enabled initiating control, falling back
to **Retry original task operation** when that control was removed or is no longer
usable. Retrying remains explicit; a failed lookup creates no configuration,
review or admission. Deliberate focus movement and stale-request guards also apply
to failure recovery.

Successful admission cleanup can retire local configuration review state during
disconnect; offline editing/discovery/review remain blocked. Reconnect permits
explicit refresh and a fresh review without remount or resending accepted work.
Existing confirmed-admission recovery never reconstructs configuration. Engine
continues resolving exact current pairs, enforcing current policy, physical sends,
tool executions and the original persistent deadline/counters. No bridge, schema,
custody format or execution policy changes. [Acceptance map and local checks](../../docs/evidence/issue-101/README.md)
separate pure controller execution from pending host React/native/Electron gates.

## Issue #103: exact delivered file-action review

Inbox **Open review file action** reauthorizes only its saved item ID before
opening the named public conversation/proposal pair. Both task views forward
each clicked recorded Action reference using its committed result's own origin.
One shared exact destination reads the existing bounded conversation Action list,
validates its exact member and immutable preview, and shows public attribution,
current status and existing ActionReview. It keeps ordinary chat selection and
the source panel's drafts/Find/reading state; Back/Escape returns to the source.

**Open task result** retains the saved exact task binding, loads authorized detail
and its committed result in Tasks, and lets Skills & actions revisit that same
window-only context. Its explicit return control restores the task workspace for
the selected ordinary chat. A full restart requires reopening the saved item or
result; no navigation preference or new durable state is written.

Explicit approve/deny/resume captures the displayed conversation/proposal/digest.
An independent window-only operation session is shared with general Action review
and fences stale reads, destination changes, disconnect and unmount. Unknown
replies reconcile read-only without replay; ACK consent/outcome remains distinct
from a failed freshness read. Missing/malformed targets fail without substitution.
Retained disconnected content has last-confirmed warnings and guarded controls.
Heading/Back/owned Resume-removal focus, composition-safe keyboard controls,
wrapped inert previews and existing compact/theme/media styles apply. Engine
expiry/current-grant/changed-target/single-claim safeguards retain authority.
[Acceptance map and executed versus pending checks](../../docs/evidence/issue-103/README.md).


Exact Action routing also fences the handoff before root presentation: a direct
recorded reference cancels an older held saved-item navigation. Inbox captures its
source control before authorization clears detail. Back resolves that exact
remounted Open or an enabled fallback after render; failed authorization restores
usable source focus without overriding an owner move, including a later blur.
Body cannot count as a launcher. Root/source focus requests retire on newer
navigation, disconnect and unmount. Supplemental mounted held-port regressions
exercise the production panel and shared root navigation hook; native recorded-
reference journeys separately check applied outcomes after complete app restart.


Saved-task automatic result opening shares the result lookup's navigation lifetime
with explicit history selection. Selecting T2 retires an older pending T1 opening
before T1 detail can start another read or unmount T2's Find/reading state and
Action launcher behind exact review. An intentional new saved task establishes a
fresh opening; existing result identity and stale-reply validation remain. Default
ordering regressions and supplemental mounted held-detail success/failure cases
cover this handoff without changing task or Action execution authority.


Explicit task detail/result selection also retires pending saved-item/notification
navigation in ProactivePanel before starting the child read. The same fence covers
direct references, explicit Inbox selection and tab changes, while its final check
prevents an old authorization reply from installing a fresh task target. Retirement
preserves idle confirmed Inbox content, and a genuinely later saved navigation can
still open its destination. Connected regressions and supplemental mounted held-
notification cases cover T2's report/Find/reader/focus before and after its Action.


Each accepted saved attention/result navigation passes a separate Renderer token
to TaskWorkspace, including a repeat to the same public task after viewing another
report. It refreshes exact detail and captures a fresh result-opening lifetime.
Automatic opening waits for the controller's current rendered snapshot, even
when detail DTO objects are reused. Failed fresh reads show unavailable rather
than keeping another report as the destination. Polls and unrelated rerenders do
not advance the token or reset result Find/reading; confirmed admission custody
and the same task-draft controls retain their owners. Default dependency-aware
regressions and supplemental repeated-saved-result Electron cases cover success,
failure, the original recorded Action and poll/draft preservation.


On disconnect the Inbox selection suspends authorization/result reads instead of
clearing an already confirmed answer. Both generations advance, while the exact
ready state remains mounted for local Find/reading under the existing stale
warning and disabled live controls. Unresolved reads become unavailable and late
replies cannot restore content; new selection clears it. Issue #105 ordinary Back
disposes old reads but retains confirmed presentation for same-source reopening.
Reconnect performs no automatic selection/result read. Default connected-effect
regressions and native Inbox/Result Find disconnect journeys cover this boundary.

## Issue #105: continue a committed report in the selected chat

**Use result in a new chat request** works in Skills & actions through the same
shell-owned draft staging used by proactive Tasks/Inbox. The panels name the
selected ordinary chat independently of a saved task's source conversation.
The exact loaded validated report supplies the existing labelled untrusted JSON
excerpt (up to 1,800 UTF-16 units), alongside the original draft. A synchronous
preflight checks destination availability, retained/in-flight admission and the
complete 4,000-unit encoded message before changing draft and reference together.
Fixed safe refusals appear beside the report as alerts and retain source controls,
report/Find/reader, original draft/association and admission identity. No truncation
of the original draft, automatic retry or replacement admission occurs.

Inbox uses its already loaded exact report; staging starts no asynchronous reread.
Explicit follow-up retires pending saved navigation, and existing item/result
lifetimes fence older replies. Disconnect suspends task result reads while keeping
confirmed reports searchable under freshness warnings and disabled live controls.
Successful local staging closes the source and focuses the active composer after
the layout commit removes hidden/inert ownership, with preventScroll and exact
selected-destination/view/connection checks. Refusal keeps source focus. Keyboard
composition/229 guards and existing compact/theme/media styles remain.

Staging allocates no request UUID and calls no bridge operation. Only a separate
Send uses existing Engine binding/current chat permissions and ordinary admission
journal/recovery. Result-reference provenance still excludes automatic-memory
and routine-proposal evidence. Ordinary drafts/associations remain in-window;
ordinary Back retains the exact loaded report and its Find/reading state in window
memory. A new report/navigation resets it, and complete Renderer loss starts empty. The [acceptance/validation map](../../docs/evidence/issue-105/README.md)
separates passing offline tests from authored native/mounted Electron cases and
pending host final validation/independent Review.

Issue #105 ordinary Back retains report presentation in the root window, separately
for Skills and proactive views and for each selected ordinary conversation. The
presentation holds the exact confirmed report, selected Inbox item/active tab and
result Find visibility/query/occurrence/reader offsets. Panels still unmount and
dispose their read generations; unresolved reads become unavailable, and old
success/failure replies cannot change a reopened view. Reopening the same source
restores the confirmed report without reselecting it or rereading it, and without
replaying Find focus. New explicit selections and genuinely new saved-target
navigation reset the previous report/Find lifetime. Consumed notification identity
and saved-target navigation generation survive Back, so old platform navigation
cannot reopen/reset a restored report. Nothing is persisted across Renderer loss.
See the [Review correction evidence](../../docs/evidence/issue-105/README.md#independent-review-ordinary-back-report-and-find-preservation).

Every newly accepted saved-task handoff also expires Skills' retained report and
Find state for the selected ordinary conversation, including a repeat of the same
public conversation/task pair. Reopening Skills then performs the existing exact
detail/result lookup; a fresh failure stays unavailable and cannot restore another
cached report. Ordinary Back without a new accepted handoff preserves the exact
report/Find/reader as above. This is local presentation invalidation and allocates
no request identity, binding or execution authority. See the
[repeated Skills destination correction](../../docs/evidence/issue-105/README.md#independent-review-repeated-saved-target-handoff-into-skills).

Creating a distinct task does not replace an already selected committed report.
If that new task fails, its row has no committed-result destination and its detail
has no committed answer/result ID; the prior report and its Find remain associated
with the original completed task. The Result Find Electron regression checks both
facts together after tab restoration, preserving held/provisional exclusion.

Issue #105's staging Electron setup waits for the exact saved Inbox result before
refreshing its initial page: task commitment can precede delivery's existing
Engine wake. Subsequent ordinary Back restoration still performs no selection or
report reread. Supplemental race checks resolve the refusal alert inside its
labelled report region, preserving independent configuration alerts. The
[host validation correction record](../../docs/evidence/issue-105/README.md#host-validation-report-alert-and-inbox-delivery-setup)
distinguishes reproduced offline ordering/selector diagnostics from pending
corrected actual Electron execution.

## Issue #107: inspect the task behind a routine run

Routines now offers an explicit **Open run task** control for saved task bindings,
labelled by time, saved revision and scheduled/run-now kind. The parent checks the
validated displayed association and opens the occurrence's exact existing task
with the routine's immutable source conversation, independently of selected chat,
current plan revision, task-page membership or archive filter. TaskWorkspace
supplies authoritative outcome/detail, the matching committed report/Find,
attention, recorded Action review and existing report follow-up. Scheduling
`settled` never claims success; taskless runs explain absence.

The routine source remains mounted, hidden and inert during inspection, retaining
its current page/filter, occurrence continuation, pending preview and modification
draft. **Back to routine runs** fences older parent/detail/result replies and
restores the launcher or enabled routine control after render. Fresh accepted
openings use distinct navigation tokens; polls do not reset report Find/reading.
Another task-detail selection also retires an unresolved older result read.
Navigation never sends a mutation or grants capability. Context remains ephemeral;
a full restart requires opening the saved occurrence afresh. See the
[acceptance/evidence map](../../docs/evidence/issue-107/README.md) for passing
native/offline checks and pending actual Electron/final Review evidence.

Explicit routine-run entry and return also reveal the accepted focused control
inside the panel's own scroll viewport after render. This uses an immediate,
minimal vertical adjustment with room for the focus outline; focus still uses
preventScroll and outer page/ancestor reading positions are not moved by the
reveal. The one-use navigation request and owner-movement guards own this action;
ordinary polls, late reads and unavailable/hidden controls cannot replay it.

Saved-routine heading reveal is consumed once per accepted page, so returning
from a run cannot scroll that earlier heading over the restored occurrence. A
new explicit saved lookup can still reveal the same routine again.

## Issue #109: repair a confirmed routine after authority disappears

Modify plan now preserves saved capability UUID/label pairs, displays unavailable
ones with explicit removal controls, and supports removing every selection.
Explicit routine-capability Refresh distinguishes failure/stale data from successful
empty discovery, preserves deliberate choices/none and leaves later grants unchecked.
Changed labels cannot masquerade as checked current choices. Review freezes a fresh
exact operation under the original routine/origin/revision; only separate confirmation
activates it, including a previously paused plan. Unknown operations retain their
original closure across panel remount without automatic resend or replacement.

[Routine ownership and accessibility](src/features/routines/README.md#repair-unavailable-capability-selections-issue-109)
and the [acceptance/test record](../../docs/evidence/issue-109/README.md) map the
controller, production Engine and authored actual Electron repair journeys. Existing
Engine authority, task allowance, admitted bindings, current revocation, occurrence
navigation and ordinary chat/report/admission ownership remain unchanged. Complete
isolated Electron and fresh independent Review remain pending_host/unrun in Coding.


Routine repair confirmation enables normal scheduling; eligible due work may
start immediately. Run now is its separate explicit operation. Shared execution
ownership serializes mutation attempts across panel remount, and exact-operation
cleanup preserves a newer unknown proposal. Focus recovery covers both current
capability retirement during refresh and Cancel modifications during a held routine
page read. [Review correction evidence](../../docs/evidence/issue-109/README.md#independent-review-corrections)
records the default regressions and pending mounted/native Electron validation.

Routine capability deselection also captures focus before a loading/stale current
checkbox becomes natively disabled without unmounting. Post-render recovery uses
its enabled Refresh control; ready-state deselection and deliberate owner focus
movement retain their existing focus. Additions and review still wait for current
successful discovery. The [focused correction record](../../docs/evidence/issue-109/README.md#focus-before-native-disabling)
maps the handler regressions and pending actual Electron keyboard coverage.


The routine modification instructions field uses a separate visible label and a
unique React ID, preserving exact labelled lookup and label-click focus for saved,
empty and edited instructions. The [label correction record](../../docs/evidence/issue-109/README.md#instructions-label-and-supplied-electron-failures)
records the supplied four Electron failures, detecting static regressions and
pending corrected-source host reruns.

## Issue #111: resume an expired first-time routine review

A saved Inbox preview with authoritative expired disposition and expected revision
zero offers **Prepare a fresh review**. Fresh exact proposal/routine reads must
verify the original binding and unconfirmed routine before copying its definition
into the existing editable routine controls. Unavailable reads keep the original
readable with explicit retry; they never imply absence. Editing/cancelling creates
nothing. Explicit Review uses a new frozen proposal UUID with the same routine/
source and revision zero; separate exact confirmation activates normal scheduling.
The original preview/expiry remains unchanged and current Engine authority/conflict
checks remain binding. Existing unknown-operation retries reuse the original
payload. Navigation/connection/lifetime fences and enabled post-render focus protect
newer edits/destinations and deliberate owner focus. See the [routines behavior](src/features/routines/README.md#fresh-review-of-an-expired-first-time-proposal-issue-111)
and [A1–A6 evidence](../../docs/evidence/issue-111/README.md). Actual Electron and
final exact-head verification/independent Review remain pending_host/unrun in Coding.


Routine mutation errors are owned by the navigation/connection/mounted presentation
that initiated them. Late failure and proposal-refresh failure keep newer saved
destination messages intact while the exact original operation still settles or
retains its immutable retry. [Review regression evidence](../../docs/evidence/issue-111/README.md#independent-review-correction-stale-mutation-failure-presentation)
separates actual offline checks from authored, unrun Electron cases.


Explicit routine proposal refresh owns its failures under the same current read,
editor and presentation fences as success. A late read cannot replace a newer
saved destination's error or preview, or publish after disconnect/unmount; current
failures still announce safe retry guidance. See the [explicit-refresh evidence](../../docs/evidence/issue-111/README.md#independent-review-correction-explicit-proposal-refresh-ownership).


The saved-navigation preservation tests require the specific safe destination
refusal in the Inbox alert, matching the guarded production handler. Focus,
keyboard and zero-effect assertions remain. [Supplied host failures and scoped
assertion correction](../../docs/evidence/issue-111/README.md#supplied-full-electron-validation-saved-navigation-alert-assertions)
record the historical 204/206 Electron result and pending corrected-source gates.

## Issue #113: retain exact routine execution allowance text

Confirmed modification, pending revision and the delivered expired-first-review
copy now retain all three allowance strings in the existing routine window session.
Text controls expose unique labels, units and associated digit/range errors; invalid
input remains editable through refresh/remount. Both form and production controller
reject invalid decimal representations before proposing. Explicit Review freezes
exact supported integers, including zero tools and nondefault milliseconds, with
the original routine/source/revision into a fresh preview. Existing separate
confirmation, unknown-operation retry and Engine accounting retain their owners.
See [routine behavior](src/features/routines/README.md#exact-execution-allowance-text-issue-113)
and [regressions/actual evidence](../../docs/evidence/issue-113/README.md). Actual
Electron, final exact-head host validation and independent Review are pending_host/unrun.

The #113 preservation regression now waits for the existing shell launcher-focus
return after Back before typing an unrelated ordinary admission. Exact alert,
journal/source/request, report/Find, same-ID retry, full restart and provider checks
remain; product focus/admission ownership is unchanged. The supplied allowance/
expiry/repair journeys passed in a 208/209 host run; corrected full validation is
pending_host/unrun. [Failure reproduction and current evidence](../../docs/evidence/issue-113/README.md#supplied-electron-failure-ordinary-admission-setup-after-back).

## Run now acknowledgement and exact status (Issue #115)

An explicit Run now retains a **Requested routine run** receipt independently of
routine and occurrence pages, including the first-32 boundary. It shows immutable
source/routine/occurrence/revision/kind, control request identity and Engine-saved
request time; reservation, current scheduling state and task outcome are separate.
**Refresh run status** reads only that exact triple through v13. Unavailable reads
retain labelled last-confirmed content with Open disabled. A validated saved task
enables **Open requested run task**, using the existing TaskWorkspace, accepted
navigation token and **Back to routine runs** path without selecting another chat.
Source page/editor/preview and raw allowance text retain their owners.

The receipt and original mutation closure survive supported panel remount in the
window. Explicit identical retry validates the original acknowledgement without
downgrading newer status. Read/navigation/connection/lifetime fences reject old
replies; reconnect/remount performs no automatic refresh, resend or opening. New
receipt/retry focus waits for enabled rendered controls, uses preventScroll and
panel-only reveal, and respects deliberate owner focus movement. Full Renderer
loss clears the ephemeral receipt; durable work remains in explicit saved history.
See [routine controller behavior](src/features/routines/README.md#run-now-receipt-issue-115)
and [actual checks/host acceptance limits](../../docs/evidence/issue-115/README.md).

## Issue #117: recover a retained routine draft after revision conflict

After a definite proposal conflict, **Inspect current saved plan** reads the exact
same routine/source and displays its newer saved revision, status and complete
public definition separately from the edited draft. **Prepare retained edits against
revision N** changes only the draft's expected revision, preserving all edited
fields, exact ordered capability pairs and invalid/raw allowance text. Reading,
cancelling, refreshing or remounting never adopts. Replacement and normal scheduling
remain subject to current validation, a fresh immutable Review and separate exact
confirmation. Unknown/in-flight operations block preparation; stale reads cannot
restore old values or affect another destination. [Routine behavior](src/features/routines/README.md#retained-edits-after-a-confirmed-revision-conflict-issue-117)
and [actual evidence/host limits](../../docs/evidence/issue-117/README.md) describe
the new controller/native regressions and authored, unrun Electron journeys.

## Recover an unacknowledged Run now request (Issue #119)

Routines & inbox can discover **Retained Run now requests** independently of
routine/occurrence pages, selected chat, task history and archive membership. One
entry shows the exact routine/source/revision/control UUID and Main capture time as
inert text. Local capture is labelled separately from verified Engine acceptance
and the later Engine reservation time. Inspection and comparison never resend.

**Verify accepted** installs the original acknowledgement into the delivered run
receipt before local cleanup. Acknowledge removes only matching custody; failure
keeps the verified-accepted occurrence/source and uncertain local-removal message
and never offers another send. Verified absence offers only **Retry original
request** or **Release retained request** after Main repeats comparison. Retry is
the saved control unchanged and remains subject to current Engine refusal. The
controller fences late reads/actions by generation, navigation, connection and
mount; remount/reconnect performs no send. Reveal/focus is one-use and
`preventScroll`, respecting deliberate owner focus movement. See the
[v14 protocol](../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119)
and [A1-A6 evidence](../../docs/evidence/issue-119/README.md).

## Issue #124: Tailwind v4 / Nova presentation foundation

The renderer now builds with Tailwind v4 through its local Vite configuration.
`components.json` selects the official `radix-nova` style and Lucide, resolves UI
source under `src/components/ui`, and configures the official AI Elements,
prompt-kit and Cult UI registries for later ordered cards. Only the generated
Button and class utility are installed; existing Send/Retry uses that Button with
decorative Lucide icons and unchanged admission handlers/disabled/read-only rules.
TypeScript and Vite share the `@/` source alias.

`src/theme.css` owns the dark semantic palette and Tailwind bindings. Legacy
aliases derive from it. `--muted` is a surface; text uses `--muted-foreground`.
OS light/dark preferences keep the same dark application. User/agent messages
and committed result reading share 15px/1.75 system typography, with SF Pro and
PingFang SC fallbacks. Pale/wisteria Find highlights retain active distinction and
forced-color handling. Existing desktop geometry and native control resets stay
in charge: Tailwind Preflight is omitted, and existing CSS remains unlayered.

`Presentation.tsx` wraps the existing App in one `MotionConfig reducedMotion="user"`
and keeps one dark Sonner Toaster mounted across panels. It adds no automatic
toast or demonstration control. Sonner's exported stylesheet is bundled locally;
the renderer's Rollup configuration removes its redundant `__insertCSS` call.
A production-build regression verifies the CSS and absence of runtime injection.
It builds the contracts production export before invoking Vite, so it also runs
from a clean install before the normal root build.
The CSP, renderer network restrictions and Engine boundaries remain unchanged.

All added renderer dependencies are exact pins under the Issue deps grant. The
[provenance and acceptance map](../../docs/evidence/issue-124/README.md) records CLI
4.22.1 generation, official-source hashes, package versions, the dependency audit
and actual checks. Current generated Button/utils match upstream byte-for-byte.
The host independently regenerates the unchanged lockfile. Actual Electron,
comparable screenshots, final exact-head validation and fresh independent Review
remain pending_host/unrun; implementation and authored regressions are
ready_for_validation. Earlier light/dark shell descriptions here are historical.


Issue #124's [Review evidence follow-up](../../docs/evidence/issue-124/README.md#independent-review-frozen-graph-and-comparable-captures)
retains the actual frozen dependency listings separately from the earlier no-lockfile
audit. The renderer graph has zero duplicate versions; broader existing Engine
duplicates and final host source binding remain explicit. A baseline-compatible
native comparison spec now authors the same 26 screenshot states at both desktop
sizes, attaching PNG/source/spec hashes and runtime metadata when run. The capture
plan contains no invented paths or source identities: actual baseline/final capture,
visual comparison and final independent Review remain pending_host/unrun.


## T-8 desktop shell

The frame now composes the CLI-generated Nova Sidebar and react-resizable-panels.
The inset side navigation keeps all conversation operations and the existing
Skills & actions, Memories and Routines & inbox entry points. A 54px main header
retains the selected conversation and Info disclosure; the native titlebar stays
unchanged. Desktop layout applies at both 900×700 and 760×560, with no mobile drawer.

`shell-store.ts` uses Zustand for the shell panel and sidebar width. Only the
bounded width is persisted under `wivyn-desktop-layout`; panels reopen closed after
Renderer restart. The owner-approved persistent desktop session retains width
through complete Quit. Engine snapshots, conversation selection, drafts, reports and
recovery identities remain with their existing owners. Invalid preferences use
the default width and unavailable storage leaves resizing usable in memory.
`DesktopShell.tsx` owns only frame composition; `shell.css` uses canonical tokens.
The [acceptance/provenance record](../../docs/evidence/t8-desktop-shell/README.md)
tracks real checks and platform limits. T-9 onward remain separate tasks.


## T-9 conversation components

Transcript composes generated AI Elements Conversation/Content and Message/Content
around the same saved requests and Find text nodes. The actual library scroller
keeps the existing accessible region and `.history-scroll` hook. Its public target
callback preserves the current offset; the established controller alone owns
Find, selected-conversation restoration and near-bottom following.

The composer uses Prompt Input/Header/Textarea/Footer with the same controlled
draft and admission handler. Native text paste, 4,000 characters, readonly unknown
requests and Enter/Shift+Enter/composition/229 guards remain. ChainOfThoughtStep
and prompt-kit SystemMessage present the existing Activity list/status; the
projection reducer, attachment lifetime and committed-only transcript are unchanged.
Canonical CSS gives both message roles the same reading type, removes bubbles,
and preserves one opaque composer boundary and keyboard outline. AI SDK imports
are types only. See [provenance, acceptance and actual checks](../../docs/evidence/t9-conversation-components/README.md).

## Issue #126: shared Nova rows for background work

Inbox, routine/proposal/occurrence lists, task summaries in both task workspaces,
and Activity rows compose `components/WorkRow` from CLI-generated Nova Item
primitives. Native direct `li` children, nesting, stable IDs/hooks/refs, control
names/handlers and existing state owners remain. Unread has a decorative pale dot
beside its text. Scoped canonical dark tokens style rows, task detail/report
surroundings and receipt/recovery surfaces with full wrapping and no clamping,
new scrolling, clickable ancestor or hidden actions. Committed-result Find/reading,
Activity final-answer suppression and recovery/permission authority are unchanged.
See [CLI provenance, acceptance and actual checks](../../docs/evidence/issue-126/README.md).
The evidence record separates implementation from actual host acceptance, matched
native captures and remaining platform limits.


## Shared feature surfaces (T-12 / Issue #134)

Memories, source/local-instruction inspection, Skills, MCP and existing Desktop
background settings compose Nova rows and form controls through the shared dark
theme. Memory authority determines ivory/pale-wisteria reading text; explicit
source and authority labels remain. Original native controls, callbacks, exact
identities, guards, focus, read/write reconciliation and text remain. The automatic
learning control keeps confirmed Engine state and its existing switch role/name.
Two standalone stylesheets are replaced by shared feature-surfaces.css; no new
setting or transport is introduced. The [acceptance and actual verification record](../../docs/evidence/t12-feature-surfaces/README.md)
tracks frozen gates, native captures and independent Review.


## Persistent pin sorting and stylesheet retirement (T-13 / Issue #136)

Pinned rows add a separate Nova/Lucide reorder handle backed by pinned dnd-kit
React/DOM sensors and keyboard sorting. Selection buttons keep their names,
Pinned description and exact UUID bindings. Existing defaults remain until the
first manual reorder, then confirmed Engine order ranks pins across restart.
Filtered sorting preserves hidden slots. Pointer/keyboard lifetimes cancel through
the SDK's public manager when source/filter/locks or composition change; no
optimistic DOM ordering or alternate Renderer persistence is used. Existing pin
controls expose exact original-order retry through the same controller. Native
sensor behavior, focus restoration and accessibility remain library-owned.

The SDK feedback stylesheet is bundled locally and its StyleInjector is removed
through the public registry API, preserving the existing CSP. Legacy style.css
is deleted; canonical theme/frame/conversation/task/row/presentation modules own
its still-used rules, and overridden geometry is merged. Public E2E hooks remain.
The [acceptance and actual verification record](../../docs/evidence/t13-pin-sorting/README.md)
tracks source/API scope, dependency/CSS provenance, native captures and Review.


## Complete implemented design coverage (T-14 / Issue #138)

The [mounted-feature inventory](../../docs/design/README.md#implemented-feature-inventory-t-14--issue-138)
records what the demo covered only as a pattern and every later feature it omitted.
Remaining native button/text-field presentations compose the installed generated
Nova controls at the same DOM positions, retaining refs, labels, raw values,
callbacks, guarded/native disabled semantics, IME229 and controller focus owners.
Native checkboxes, fieldsets, Info and inert saved text remain. Shared feature-page
forms style Tasks/Routines and exact Action/retained-revision inspectors; compact
Find fields keep existing bounded geometry. No new dependency, controller,
protocol, state or OS screen. The unmounted TaskCenter remains a controlled module,
not an invented product route. [Actual evidence](../../docs/evidence/t14-design-gap/README.md)
separates working-tree diagnostics from full current-head native acceptance.
