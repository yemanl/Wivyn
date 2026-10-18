# Issue #97 — resolve attention at an exact saved task detail

Implementation snapshot; full acceptance is not yet demonstrated. The assigned
[Issue #97](https://github.com/Yeman-sker/Wivyn/issues/97) supplies A1–A10.
The supplied independent Review at
`ab38fff32cfb8c27225910e1c56d336ec8cf0351` reports all mandatory local
execution gates passed, including **568 core/integration tests**, **21 script
tests** with one platform skip and **102/102 isolated Electron cases**. Review
nevertheless found two workspace history/detail synchronization defects under A6
and A9, so its verdict was **REWORK** and A10 was unmet. The [workspace freshness
correction](#independent-review-workspace-freshness-and-closure-fences) records both
local reproductions, source changes and newly authored mounted coverage. Historical
passing execution does not validate the corrected source or establish acceptance.

## Delivered path

Inbox's reauthorized saved attention destination still carries its exact public
conversation/task binding. The independent detail precedes the task composer and
history and shows full saved instructions in a labelled keyboard-scrollable region,
public conversation/task/request IDs, status/archive metadata, allowance, original
reason and open/closed check state. Narrow shared presentation keeps history-row
and detail semantics together. Accepted history pages own mutable row metadata;
a changed selected summary invalidates older detail reads and refreshes full detail
while preserving instructions with a stale warning. Only verified immutable closure
facts project across older rows. A page failure does not erase independent detail.

Closure calls the existing private `task_close_attention`, then separately obtains
full authoritative `task_detail`; a summary is never fabricated into a lifecycle.
The Engine's stopped-proof, descendant bounds, Action prerequisites and four-slot
policy are unchanged. `not_stopped` explicitly explains unresolved native/Action
prerequisites, retained occupancy and effects uncertainty. Closure never approves,
executes or resumes an Action. The recorded timestamp is shown only from the detail
read. A committed closure with an unavailable refresh is described separately from
an unknown mutation; loaded detail is visibly stale and lifecycle controls disable.

`attention-controller.ts` captures binding and read generation, fences replies on
selection/disconnect/disposal, and retains one original closure operation per
origin conversation in a window-only session. A new panel reads afresh. Unknown
operations can reconcile without sending a mutation; explicit retry requires a
current matching unclosed detail and reuses the original request UUID. Pending
requests and unavailable reconciliation prevent duplicate submissions. Another
destination never receives the earlier operation's detail. The ordinary-chat-keyed
saved task destination survives panel remount so cross-conversation reconciliation
can still reach its original task. Renderer recreation resets these ephemeral
operations and destinations; committed native state remains authoritative.

Only verified closed attention exposes new-attempt review. Review rereads the
exact binding, checks closure, obtains current capabilities and freezes fresh
task/request IDs, original instructions/origin, default allowance and `retryOf`.
The review visibly attributes all of these. Cancel sends nothing. Explicit confirm
uses existing admission and idempotency. `admission-recovery.ts` retains the exact
confirmed payload through unknown replies/panel loss and guards an in-flight
confirmation across remount. A definite refusal releases retention only after an
authoritative not-found; ordinary drafts remain available. No task admission
journal or durable recovery framework is added.

Connected/disconnected controls, wrapping, native keyboard controls, composition/
229 guards, visible focus, light/dark tokens, forced colors and reduced motion are
preserved or localized to the detail. Existing result/Find, Inbox filters, routines,
ordinary chat selection/drafts/admission journal and independent work keep their
existing owners. There is no new protocol, native format, migration, dependency,
tool authority, provider, policy or harness change.

## Acceptance and authored regression map

| Criterion | Connected implementation | Regression evidence in source |
| --- | --- | --- |
| A1 | Exact independently read detail includes identity/instructions/reason/state/controls before history; viewing only reads | Extended archived, later-page Inbox journey in `tests/desktop/proactive.spec.ts`; independent-detail static regression in `TaskHistory.test.ts` |
| A2 | Original `TaskBinding` owns closure/review; task destination is separate from selected ordinary chat | Extended B-origin/A-selected native Electron journey checks A transcript/draft/selection; connected private service rejects wrong conversation |
| A3 | Existing Engine operation and fixed `not_stopped` explanation; no Action mutation in closure | New actual Electron unresolved-Action/refusal/explicit-denial journey; existing production Action integration now also checks occupancy/unclosed state |
| A4 | Summary ACK is separate from exact lifecycle refresh; no inferred timestamp; row/detail share lifecycle presentation | Native lifecycle test retains unrelated occupancy, releases only original slot, checks repeated timestamp convergence and old evidence; connected native/private-service lost-reply reconciliation |
| A5 | Verified closure and fresh current review precede separate immutable admission | Extended mounted native journey cancels review, then confirms one fresh origin/retryOf-bound task; original remains intact; default-discovered admission recovery tests |
| A6 | Captured binding/generation, mounted lifetime, connection fence, independent history, pending/unavailable guards | Fifteen controller regressions; `task-workspace-races.spec.ts` mounts the actual TaskWorkspace with held public ports for completion/history and closure/navigation races; existing controller-only mounted coverage remains |
| A7 | Window-only retained closure request and immutable admission; explicit current-state retry and read-only reconciliation | Controller unknown/remount/retry tests, admission recovery tests, mounted delayed reply/remount test and connected real native committed-closure/lost-ACK adapter; original real admission-lost-ACK journey remains |
| A8 | Committed lifecycle/admission storage is unchanged and read afresh | Extended actual Electron journey fully stops/relaunches keyless, reopens saved Inbox target and checks old identities/reason/archive/timestamp plus fresh task's origin/request/retryOf; native reopen assertions |
| A9 | Labelled native controls/status, exact-target copy, wrapping/scrolling/focus, composition handling and inherited media styles | Action-refusal journey exercises 760×560/900×700, light/dark, forced colors/reduced motion, keyboard and composition; result-find journey checks disconnected history/result preservation, disabled Engine controls and usable local Find without selected task detail |
| A10 | Default globs discover new `.test.ts` and `.spec.ts`; trusted full gates unchanged | Only local checks below executed. Full dependency-backed verification, full isolated Electron and fresh independent Review are unavailable here and remain mandatory |

The controlled asynchronous mounted test does not replace `window.wivyn` or the
Engine. Its simulated ports demonstrate Renderer ordering/guard behavior only.
The native proactive journeys use the unchanged fixture, actual utilityProcess,
Pi Durable, SQLite and synthetic offline provider. Existing simulated tray and
notification handles remain explicitly simulated; OS delivery is not certified.

## Local commands and actual results

Environment: isolated Linux task snapshot, Node **22.22.3**. `rg`, pnpm,
node_modules, TypeScript, Electron and Docker are unavailable. No installation or
network access is possible. No PR or commit was created.

- `node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`: **5 passed, 0 failed**.
- Node's `stripTypeScriptTypes` removed types from the production
  `attention-controller.ts` and its `.test.ts` into `/tmp/issue97-*.mjs`, changing
  only the test's relative module specifier to that temporary production module;
  `node --test /tmp/issue97-attention-controller.test.mjs`: **9 passed, 0 failed** on the current correction.
  Two new strict-input regressions failed before the binding correction and passed
  afterward. These tests execute the actual dependency-free controller, without substituted
  runtime behavior. Temporary files are outside the repository.
- Node syntax stripping of changed non-JSX `.ts` modules/tests and both Desktop
  specs passed. This is **not** TypeScript typecheck, JSX validation, React runtime
  evidence or Electron execution.
- `node scripts/check-docs.mjs`: passed; final file/link count is recorded in the
  Coding result. The documentation checker has no dependency requirement.

The admission-recovery/React/native/private-service tests and mounted Electron
journeys are authored but **unexecuted** in this container. No full-suite or
independent-review pass is claimed. Controller must install frozen dependencies,
run `pnpm run docs`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`, `pnpm build`,
`pnpm bundle-check` and the complete `pnpm e2e:isolated` at the exact final head,
then supply logs/artifacts and the full diff to a fresh independent Reviewer.
Optional hosted Actions do not replace that proof. Missing mandatory proof blocks
acceptance; these local results alone do not satisfy A10.

## Limits

Closed attention is an owner check after verified stopping, not success, rollback
or proof of absent effects. New attempts are deliberate new work and can produce
new effects under current authority. Unconfirmed operations survive panel loss
only in the current Renderer/window. General durable ambiguous-admission recovery
across Renderer loss is excluded; any already admitted native task remains saved.
No native macOS accessibility/IME/notification certification, power-loss durability,
unsafe-effect replay, restored permissions or performance improvement is claimed.

## Supplied controller validation and optional task destination

Controller validation at `3393fb8c5ad58fb2a5ced0704af3844254ba5dd7`
installed frozen dependencies and passed documentation validation (98 Markdown
files / 624 local links). Contracts and Web package typechecks completed. Renderer
typechecking then failed with TS2345 in `ProactivePanel.tsx`: a fresh panel's
`taskTargets.get(conversationId)` can be undefined, while its explicit state type
required a `TaskBinding`. The supplied output does not establish completed Engine
or Desktop typechecks, runtime tests, smoke, build, bundle or Electron execution.
The reported exit 2 reflects this compiler error, not an Electron test result.

The saved destination state now explicitly accepts `TaskBinding | undefined`.
A fresh panel still uses the selected ordinary conversation until an exact saved
attention target is opened; a retained target still restores its original binding
on panel remount. Existing typed navigation, conditional target forwarding and
fresh-panel/saved-target Electron journeys cover both cases through the normal
workspace typecheck and test discovery. No additional runtime test is introduced
for a type-only correction.

The six production controller regressions and five existing Find/title matcher
tests were rerun locally and passed. Documentation validation passed. TypeScript,
React and actual Electron remain unavailable in this dependency-free task
container, so no corrected typecheck or full-suite pass is claimed.


## Supplied isolated Electron failures and stopped-proof recovery

Controller validation at `bbfd8aff1e43240785a6b6cd3a3790052c5a0228`
passed frozen installation, docs (98 Markdown files / 625 local links), all
workspace/Desktop typechecks, **565 core/integration tests**, **21 script tests**
with one platform skip, smoke, build and bundle-check. The full isolated Linux
Electron suite ran **102 cases: 100 passed, 2 failed**, returning exit 1. These
are supplied historical results for that source, not execution of this correction.

The archived cross-conversation journey failed while expecting a closure timestamp
after the first request; the detail remained open. The existing Engine operation
persists dispatch-stop/abort marks, then refuses `not_stopped` when native tasks
are still nonterminal. It deliberately does not resume global scheduling in the
closure operation. Existing startup reconciliation handles the marked scope on
configured reopen. The previous success assertion assumed stopped proof was
already available; the supplied detail alone did not establish that prerequisite.

The journey now explicitly requires the safe refusal and open state, checks no
continuation/provider dispatch, and verifies A's unsent draft/transcript before
full Quit. It follows the existing configured Electron+Engine restart path,
checks the original archived task is still unclosed with unchanged evidence and
no provider dispatch, reopens its exact saved Inbox target without changing the
archive filter or selected chat, then requests closure explicitly. Reopening must
not create a closure operation. A new ordinary draft is established after Quit,
since ordinary unsent drafts have always been window-only. The original success,
cancel/fresh admission, identity/linkage and final full keyless restart assertions
remain. No stopped proof, native record or dispatch permission is fabricated.

The fixed refusal message now tells the owner to quit/reopen, refresh this exact
task and explicitly retry if native work has not finished stopping. This is
conditional recovery guidance, never automatic retry or evidence that effects
were undone. A seventh controller regression verifies refusal guidance, unclosed
state, read-only remount/refresh, and successful explicit retry with the original
captured target/request after stopped proof becomes available in its test port.
This pure regression models panel loss; actual full-process restart is covered
separately by the native Electron journey.

The Action journey failed because its exact text assertion expected `denied`
while the existing Action review correctly displayed `denied: user_denied`.
It now asserts the full canonical visible status and separately verifies the
Engine's Action status is `denied` before attempting closure again. The Action
presentation, approval rules, no-publication assertion and same-request closure
retry are unchanged.

Local correction checks: **7 controller regressions passed**, **5 existing
Find/title matcher tests passed**, and documentation validation passed. Node
syntax stripping accepted the changed controller/test and proactive Desktop spec;
this is not typecheck or Electron evidence. pnpm/dependencies/TypeScript/Electron/
Docker remain unavailable here. Corrected dependency-backed and isolated Electron
execution, plus fresh independent Review, have not been demonstrated. Neither
failure is hidden with retries, longer waits, weakened stopped-proof checks,
fixture changes or harness changes.


## Strict reconciliation binding and supplied 101/102 validation

Supplied controller validation at
`f5a824e35f5d8b0fd514eb3a27aff4dc661f900b` passed frozen installation,
docs (**98 Markdown files / 627 local links**), all workspace/Desktop typechecks,
**566 core/integration tests**, **21 script tests** with one platform skip, smoke,
build and bundle-check. Actual isolated Linux Electron ran **102 cases: 101
passed, 1 failed**, exit 1. The archived cross-conversation recovery and mounted
race journeys passed in that run. The Action journey reached authoritative denial
but its **Retry original attention closure** remained disabled after reconciliation.
These are historical supplied results; they do not validate the corrected source.

Connected source establishes the cause: the mounted Reconcile control supplies
its retained closure input (taskId, conversationId, requestId) to detail selection.
The old selection spread copied all three fields into state and each subsequent
`task_detail` read. Main's existing strict `ProactiveRequestSchema` permits only
taskId and conversationId for that operation; it rejects the extra requestId and
returns a fixed unavailable reply. Permissive controller/native test adapters had
accepted the extra field, missing the mounted failure.

Detail selection now captures exactly taskId and conversationId. That binding
owns initial lookup, explicit refresh and post-mutation refresh. The closure
session retains the complete original operation and request UUID unchanged; only
an explicit eligible retry sends it. Strict bridge schemas, stopped proof, Action
requirements and request identity semantics remain in force.

Two new default-discovered controller regressions exercise refused and unknown
closure inputs after panel remount, reject extra read fields, hold reconciliation,
and assert ready/open state, no automatic mutation, retained request identity and
a same-request explicit retry followed by authoritative closure. Executed before
the correction, both failed with `unavailable` instead of `ready` (**7 passed,
2 failed**). After the correction, **all 9 controller tests passed**. The existing
5 Find/title matcher tests also passed. Node syntax stripping accepted the
controller/test, connected integration test and proactive Desktop spec; it is not
typecheck or Electron evidence.

The connected native Action test now applies the actual shared strict request
schema before private reads and closure, observes genuine refusal and occupancy,
denies the Action through existing authority, remounts/reconciles from the retained
closure input without sending, and retries the identical request. It still drops
the successful closure ACK and establishes closure by a separate native read,
retaining wrong-binding, historical evidence, timestamp, capacity and restart
assertions. This updated dependency-backed test is authored but unexecuted here.

The actual Electron Action journey retains the enabled-Retry assertion that
failed. It additionally compares the visible original task/conversation/request
identity through panel navigation, reconciliation, explicit refresh and closure;
checks reconciliation/refresh leave attention open with no provider dispatch;
and compares the displayed closure time with the fresh Engine detail. It retains
all refusal, Action denial, no-publication and accessibility assertions. Its
corrected execution is unavailable here.

Current local commands: `node --test /tmp/issue97-attention-controller.test.mjs`
(**9 passed** after Node type stripping of production/test source),
`node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`
(**5 passed**), and `node scripts/check-docs.mjs` (**98 Markdown files / 630 local
links passed**). pnpm, installed dependencies, TypeScript, Electron and Docker remain
unavailable in this container. Complete exact-head validation and fresh independent
Review are undemonstrated; **A10 remains unmet**. No timeout, test retry, fixture,
harness, dependency, protocol or Engine runtime change is part of this correction.


## Configured recovery observation and keyless reopen baseline

The latest supplied validation at
`cd00cf4b166080fc3df9dec93df62a4c3add4376` completed frozen installation,
passed docs (**98 Markdown files / 630 local links**) and all workspace/Desktop
typechecks. The core/integration test process reported **568 tests: 567 passed,
1 failed**. All nine detail-controller tests, the admission-recovery tests and the
strict private-service Action/refusal/reconciliation/lost-ACK integration passed
in that supplied run. The lifecycle test failed at the keyless-reopen assertion:
total provider requests were **3**, versus its earlier snapshot of **2**.
The output stops at that test command. It establishes no script-test, smoke,
build, bundle-check or Electron result for that head; the enclosing Docker exit
reflects the test failure, not an infrastructure failure or permission to change
the harness.

The lifecycle test deliberately retains an unrelated held generation to prove
that closing attention releases exactly one slot. Its intermediate configured
restart resumes that unrelated work through existing native recovery. Reconcile
and native resume can return before the synthetic provider receives that send.
The old test checked a global request total before shutting down the configured
Harness, then compared it after keyless reopen. That measurement interval included
configured recovery and shutdown, so the global increment did not identify which
task sent or establish that keyless reopen caused a send. The closed attention
task's bounded stopped proof and the separately admitted new attempt's lack of
start remain separate facts.

The existing native regression now waits for the unrelated task's exact second
provider request during configured recovery, then establishes its baseline. It
asserts the uncertain original still has exactly one request, the unrelated held
task has exactly two and the unstarted new attempt has zero. Closure, repeated
closure and admission must leave the global total unchanged. It fully closes the
configured Harness before sampling the keyless-reopen baseline, also asserting
shutdown added no send. After keyless reopen it rechecks each task's exact request
count and the unchanged global total, original lifecycle evidence and queued new
attempt with the same retryOf relation. Original slot retention/release, unrelated
occupancy and timestamp convergence assertions remain. A duplicate original send,
a third unrelated send or any new-attempt send fails the test; no counter allowance,
fixed sleep, runtime change, fixture change or harness change is introduced.

Local checks on this correction: `node --test /tmp/issue97-attention-controller.test.mjs`
after Node type stripping of current production/test sources: **9 passed**;
`node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
**5 passed**. Node syntax stripping accepted `apps/engine/src/tasks/lifecycle.test.ts`;
this is not typecheck or native execution. `node scripts/check-docs.mjs` passed:
**98 Markdown files / 632 local links**. The corrected lifecycle regression cannot execute in this
container because pnpm and installed dependencies are absent. Its targeted command
with dependencies is:

`pnpm exec tsx --conditions=development --test --test-name-pattern='attention closure holds slot' apps/engine/src/tasks/lifecycle.test.ts`.

The full exact-head gates, actual isolated Electron suite and fresh independent
Review remain undemonstrated; **A10 remains unmet**. Earlier 101/102 Electron
results remain historical and cannot establish the corrected Action journey's
success.


## Workspace disconnection warning without selected detail

Supplied validation at `515a36fae6d2e74ad7fa4fc968fcb223414e6d3a`
passed frozen installation, documentation (**98 Markdown files / 632 local links**),
all workspace/Desktop typechecks, **568 core/integration tests**, **21 script tests**
with one platform skip, smoke, build and bundle-check. The full actual isolated
Linux Electron suite ran **102 cases: 101 passed, 1 failed**, exit 1. Archived
later-page cross-conversation attention closure/continuation/full restart, genuine
Action refusal/denial/closure, mounted reply races, and the corrected native
lifecycle exact-capacity/restart regression passed in that supplied run. These
results belong to that historical source, not the current correction.

The failure was in the existing Result Find compact keyboard/media journey through
Skills & actions. After graceful Engine termination, it expected the canonical
`Could not read task history.` warning, which never appeared. TaskWorkspace now
receives connection state and deliberately skips history polling while disconnected.
If that state changes before the next poll fails, the poll's catch never sets its
error. The selected-detail warning does not cover opening a committed result
directly from a history row, since no exact task detail is selected on that route.
The supplied output establishes a warning failure, not lost committed content.

TaskWorkspace now derives a workspace-level freshness/reconnect status directly
from disconnected connection state, independent of exact-detail selection. Its
history error uses the canonical unavailable message when no other operation
error exists. Existing mutation/admission errors remain visible; a transient
connection warning is not stored as a mutation failure. History polling stays
suspended while disconnected, Engine controls stay disabled and loaded result
content/Find remain in place. No Engine, contract, fixture or harness changes are
needed.

The existing actual Electron regression retains its failing warning assertion
and all keyboard/media/size checks. It now explicitly verifies no selected exact
detail, snapshots the confirmed task summaries before terminating the Engine,
and checks the workspace freshness status, unchanged summaries and exact report,
disabled history refresh/result fetch/follow-up controls, and usable local Find
with wrapped Shift+Enter navigation and unchanged provider count. This authored
updated journey is unexecuted here; its warning failure is not hidden by changing
expected text, extending waits, retrying the test or resuming failed reads.

Current local checks: `node --test /tmp/issue97-attention-controller.test.mjs`
after stripping current production/test TypeScript sources: **9 passed**;
`node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
**5 passed**. Node syntax stripping accepted `tests/desktop/result-find.spec.ts`.
It does not validate JSX, TypeScript types, React rendering or actual Electron.
`node scripts/check-docs.mjs` passed for **98 Markdown files / 634 local links**.
pnpm, installed dependencies, TypeScript, Electron and Docker remain unavailable in this task
container. Complete corrected-head gates and fresh independent Review are
undemonstrated; **A10 remains unmet**.


## Summary text comparison and Skill return-focus boundary

Supplied validation at `420d562ce078a01e94d489c49c6b4bebe5ee0121`
passed frozen installation, docs (**98 Markdown files / 634 local links**), complete
workspace/Desktop typecheck, **568 core/integration tests**, **21 script tests**
with one platform skip, smoke, build and bundle-check. The full actual isolated
Linux Electron suite reported **102 cases: 100 passed, 2 failed**, exit 1. The
archived attention/full-restart journey, genuine Action refusal/denial/closure and
mounted attention reply-race journey passed. Results belong to that supplied head,
not this correction; no local Electron reproduction or corrected pass is claimed.

The Result Find journey now reaches and displays both disconnection warnings. Its
subsequent preserved-summary assertion failed because the baseline used
`Locator.innerText()`, which inserts layout line breaks, while `toHaveText`
read textContent by default, concatenating adjacent block nodes without those
breaks. The supplied diff shows identical summary values with those differing
separators. The assertion now uses `{ useInnerText: true }` so both observations
use the same DOM text mode. It still compares the full summary, including status,
allowance, deadline and controls; no content assertion or warning is removed.

The Skill inspection journey failed while expecting provisional output after
returning to chat and sending held work. Connected source shows that the shell's
Back handler returns focus to **Skills & actions** in requestAnimationFrame, while
the test immediately fills the composer and presses Enter. That permits the
scheduled focus return to race the keyboard action. The output alone does not
prove this was the only cause of absent provisional text, and the failure trace
is not available inside this task container. No Activity/runtime defect or
successful correction is inferred from the missing element alone.

The affected journey now waits for the actual launcher to own focus and the panel
to be unmounted after each Back action before typing. It additionally verifies
exactly one provider request for the held message and a pending durable admission
in the original selected conversation before checking the unchanged provisional
text. After inspection/release it requires the same request UUID to produce one
exact committed answer, with no second provider request. Existing draft, Find,
reader position, filter/pin, selected-chat and quiet-inspection assertions remain.
This adds observable diagnostic boundaries without fixed sleeps, longer timeouts,
repeat submissions, synthetic live frames or fixture changes. This correction
changes only the two Desktop specs and documentation, not product runtime.

The supplied testing metadata identifies these prior failing files for focused
execution: `tests/desktop/result-find.spec.ts` and
`tests/desktop/skill-inspection.spec.ts`. Related coverage is in
`tests/desktop/proactive.spec.ts`, `tests/desktop/task-attention-races.spec.ts`,
`tests/desktop/capabilities.spec.ts` (real Activity),
`apps/engine/src/activity/activity.test.ts`, and the default task controller,
admission and lifecycle tests. A focused pass is diagnostic only; it cannot
replace complete exact-head verification and independent Review.

Executed locally: Node syntax stripping accepted both changed Desktop specs;
`node --test /tmp/issue97-attention-controller.test.mjs` after type stripping
current production/test sources: **9 passed**;
`node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
**5 passed**. `node scripts/check-docs.mjs` passed for **98 Markdown files / 636
local links**. Syntax stripping is not typecheck or Playwright execution. pnpm, installed dependencies,
TypeScript, Electron and Docker remain absent here, so the two authored corrected
journeys cannot be run locally. Complete corrected-head gates, the full isolated
Electron suite and fresh independent Review are undemonstrated; **A10 is unmet**.


## Independent Review: workspace freshness and closure fences

The supplied independent Review for `ab38fff32cfb8c27225910e1c56d336ec8cf0351`
checked the full diff and matching validation evidence. It reports frozen
installation, docs, complete typecheck, **568 core/integration tests**, **21 script
tests** with one platform skip, smoke, build, bundle-check, 11 focused Electron
cases and the complete **102/102 isolated Electron suite** passing. It passes
A1–A5, A7 and A8, but returns **REWORK** for A6/A9 and therefore A10. The focused
pass is diagnostic only; the complete execution pass still did not demonstrate
the two scenarios Review reproduced. No exact corrected-head execution or fresh
independent Review pass is claimed here.

Both findings were reproduced locally before editing using the current production
TaskWorkspace projection/reload function and the actual type-stripped detail
controller. An older selected running detail overwrote a newer completed row,
changing status back to running and resultId to null. Separately, a held
pre-closure page was accepted after verified closure and navigation to B; its
original A row became open again because the history generation never changed.
These Node reproductions exercised production logic without React or Electron;
they are distinct from mounted acceptance evidence.

TaskWorkspace no longer spreads the whole selected detail over history rows.
Accepted pages own mutable status, counters, archive and result identity. A
changed summary for the selected binding invalidates older detail reads, retains
saved instructions/identity with an explicit stale warning, and rereads exact full
detail. Identical summaries do not repeat a failed detail read; explicit Refresh
still retries and can advance beyond the last summary. Current completed rows
retain their result and new-attempt controls while detail reconciliation is
pending. The result and new-attempt operations keep their existing exact private
lookup/review requirements.

The window-only attention session now advances a per-origin history version on
closure start, outcome and first observed full closure proof. History reads
capture that version plus the existing page generation and connection/lifetime;
obsolete successes and failures cannot publish. Closure notifications invalidate
workspace page reads and request a fresh read when the mutation has settled.
History polling does not read during closure submission. Successful full detail
reads retain immutable closed-attention status, reason and timestamp by exact
conversation/task binding independently of selection. Those confirmed facts
protect older rows across navigation and panel remount; counters, archive and
results are not copied from an arbitrary old selected detail. An ACK with no
verified timestamp keeps an affected open row's lifecycle controls unavailable
until a fresh row/detail establishes closure. Reconciliation sends reads only,
keeps the original mutation request UUID and never grants Engine authority.

Six added default-discovered controller regressions cover newer completion over
an older detail/read, unavailable reconciliation with retained instructions and
no identical-poll loop, mutation history-version fences plus B navigation/remount,
explicit detail advancement, protection against a page from the original
running state, and retained unavailable-row guards when another task operation
replaces the acknowledged operation presentation. The first three failed before the new synchronization methods
were implemented; **all 15 controller tests pass** on corrected source. An
additional local execution of the corrected production reload confirms that a
held pre-closure page is discarded after B selection and retained proof still
protects A. Five existing Find/title matcher tests pass.

`tests/desktop/task-workspace-races.spec.ts` adds two actual Electron mounted
regressions using production TaskWorkspace, history, detail and retained sessions:

- Open running A, hold its refreshed full detail, complete its public history and
  refresh. Require completed row/result/continuation controls, retained stale
  instructions, then fresh detail, usable result viewing and cancel-only review.
- Hold an automatic pre-closure page through closure and B navigation, fail newer
  history reads, then release the old page. Require A's verified timestamp with no
  open-check button, unchanged B, and the same protection after panel remount even
  if the controlled page remains old. Require exactly one closure with unchanged
  request identity and no admission/provider dispatch.

TaskWorkspace's optional typed client dependency defaults to the existing private
preload client. Only the extra mounted test supplies controlled public ports;
window.wivyn, the actual Engine and native stores remain untouched. The independent
Activity observer is omitted only from that test bundle so synthetic task IDs do
not reach the real bridge. There is no production fault operation, dependency,
protocol, Engine/storage, trusted fixture or E2E harness change. Existing real
native proactive journeys remain the durable/authority evidence.

Related validation covers the new workspace spec, `task-attention-races.spec.ts`,
`proactive.spec.ts`, `result-find.spec.ts` and `execution.spec.ts`; default task
controller/presentation/admission tests and connected native lifecycle/Action tests
remain relevant. No previous failing Electron file was supplied for this review;
the new workspace scenarios address the coverage gap directly.

Executed locally: Node type stripping plus
`node --test /tmp/issue97-attention-controller.test.mjs`: **15 passed**;
`node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
**5 passed**. Node syntax stripping accepts the changed non-JSX controller/test and
new Desktop spec; this is not JSX/typecheck, mounted React or Electron evidence.
`node scripts/check-docs.mjs` passes: **98 Markdown files / 638 local links**. pnpm, installed
dependencies, TypeScript, Electron and Docker remain unavailable. Corrected-head
full validation and independent acceptance are undemonstrated; **A10 is unmet**.
