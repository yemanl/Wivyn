# Issue #97 — resolve attention at an exact saved task detail

Implementation snapshot; full acceptance is not yet demonstrated. The assigned
[Issue #97](https://github.com/Yeman-sker/Wivyn/issues/97) supplies A1–A10.
The latest supplied controller validation at
`f5a824e35f5d8b0fd514eb3a27aff4dc661f900b` passed the ordinary gates and
101 of 102 isolated Electron cases. The remaining Action journey exposed a strict
read-input defect in closure reconciliation. The correction and locally executed
regressions are recorded [below](#strict-reconciliation-binding-and-supplied-101102-validation).
There is no complete exact-head suite or independent-review acceptance result.

## Delivered path

Inbox's reauthorized saved attention destination still carries its exact public
conversation/task binding. The independent detail precedes the task composer and
history and shows full saved instructions in a labelled keyboard-scrollable region,
public conversation/task/request IDs, status/archive metadata, allowance, original
reason and open/closed check state. Narrow shared presentation keeps history-row
and detail semantics together. A selected detail overrides older page metadata for
that same task. A page failure does not erase independent detail.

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
| A6 | Captured binding/generation, mounted lifetime, connection fence, independent history, pending/unavailable guards | Nine controller regressions; `task-attention-races.spec.ts` mounts real production controller/presentation with held/reordered synthetic port replies in a separate actual Electron region |
| A7 | Window-only retained closure request and immutable admission; explicit current-state retry and read-only reconciliation | Controller unknown/remount/retry tests, admission recovery tests, mounted delayed reply/remount test and connected real native committed-closure/lost-ACK adapter; original real admission-lost-ACK journey remains |
| A8 | Committed lifecycle/admission storage is unchanged and read afresh | Extended actual Electron journey fully stops/relaunches keyless, reopens saved Inbox target and checks old identities/reason/archive/timestamp plus fresh task's origin/request/retryOf; native reopen assertions |
| A9 | Labelled native controls/status, exact-target copy, wrapping/scrolling/focus, composition handling and inherited media styles | New Action-refusal journey exercises 760×560/900×700, light/dark, forced colors/reduced motion, keyboard and composition; actual journeys retain existing notification/navigation, chat and history assertions |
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
