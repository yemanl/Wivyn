# Issue #105: committed report → selected ordinary composer

Implementation is **ready_for_validation**, not accepted. The current assignment
supplies a failed complete host Electron run at
`770bf7f3a102bd0f41eed0872e768721ea862cff`; see the latest host-validation section
below for its three failures, corrections and prior failing files. Earlier Review
and validation sections are historical records.
Only this report-follow-up transition is implemented. The controller owns the
final exact-head installation/gates, complete isolated Electron run and fresh
independent Review.

## Reproduction and implementation

The first new default-discovered regression run failed **0/4 passed**: each of
main → CapabilityManager → ExecutionManager → TaskWorkspace dropped the staging
callback, and retained-admission staging returned a silent boolean. The failing
commands used the preinstalled frozen offline dependencies, Node 22.22.3 and
pnpm 10.6.0. No actual Electron reproduction was possible in Coding.

`useConversation` remains the sole ordinary draft/admission/reference owner.
A pure preflight validates the loaded TaskResult and the selected registered,
unarchived, connected destination, refuses retained/in-flight admissions, encodes
the existing labelled JSON excerpt (at most 1,800 UTF-16 units), and checks the
whole message including the original draft against 4,000 units. Only a successful
plan changes the draft and in-window result association together. Refusal preserves
both, including the original immutable pending request. The originating B task
never selects the ordinary destination. Both panels identify the selected ordinary
chat by title/public UUID.

Skills & actions now forwards the shell callback through its existing managers.
Tasks and Inbox display fixed safe refusals directly beside the committed report
with an alert and keep the source control/report mounted. Inbox stages its exact
already loaded, bound report synchronously, avoiding another result read and its
late completion entirely. Explicit follow-up also retires older saved navigation.
Existing result/detail/item generations continue to fence source reads; task
result reads now suspend on disconnect while preserving confirmed content.

The shell closes panels only on a `staged` disposition. Composer focus is consumed
once in the layout commit after inert/hidden ownership is removed, with matching
destination/view/connection checks and preventScroll. There is no delayed frame
callback that can steal focus from a later view. Composition/229 guards apply to
follow-up buttons. Existing shared styles supply wrapping, themes, forced colors,
reduced motion and visible native control focus.

Staging performs no transport call or UUID allocation. Only explicit owner Send
uses the existing Engine result reference validation, fresh ordinary request ID,
Main admission journal and current ordinary permissions. No Engine product code,
transport/storage format, dependency, manifest, governance, security policy or
trusted runner/fixture changes are included. Ordinary drafts/associations keep their existing in-window lifetime. Ordinary Back now restores
the exact confirmed report and Find/reading state; Renderer loss clears that
presentation memory.

## Acceptance map

| Criterion | Connected implementation and authored evidence | Execution status |
| --- | --- | --- |
| A1 — exact loaded report and existing selected-chat draft, B → A, no pre-Send effects, composer focus | Callback propagation, atomic shell preflight and commit-time focus. `result-staging.test.ts` executes the production shell function. Native `result-staging.spec.ts` has selected-chat and saved B/A journeys, exact JSON excerpt/draft assertions, original B draft preservation, provider/IPC counters, unchanged task/Inbox state and selected UUID. | Offline regressions pass. Actual Electron **pending_host/unrun**. |
| A2 — visible length/retained/in-flight/unavailable refusal and preservation, route parity | Fixed shared dispositions; adjacent Tasks/Inbox alerts; disconnected freshness copy/disabled live controls. Default tests preserve original draft, association and retained object identity. Native cases check all three routes, both sending/retained states, unchanged journal bytes, report, Find occurrence/reader and usable launcher focus. | Offline regressions pass. Actual Electron **pending_host/unrun**. |
| A3 — obsolete reads/navigation/destination/lifetime/disconnect cannot stage or replace ownership | Synchronous loaded-report handoff, captured selected destination guard, parent saved-navigation retirement and existing lookup generations. New default asynchronous success/failure cases cover replacement, disconnect and unmount; production Inbox callback tests forbid another read and reject mismatches. Two supplemental mounted held-port cases cover report replacement, ordinary selection, close, remount, disconnect/reconnect, newer view, Find/reader/focus and zero staging/effects. Related saved-result/action navigation suites remain unchanged. | Default regressions pass; embedded mounted JSX compiles. Both mounted Electron cases **pending_host/unrun**. |
| A4 — separate Send, exact request/result binding and same-ID recovery through complete restart, current permissions/provenance | Native B/A journey uses the existing real before-admission seam, reads exact persisted request/message, fully quits, explicitly retries the original payload, then fully reopens keyless and compares authoritative request/answer/report without duplicate turns. New Engine regression uses real Harness/SQLite snapshots to assert saved result binding and `reference` origin before/after reopen, same-ID convergence, changed-message conflict, current A Web tools despite B's empty task ceiling, no routine-proposal tool and no automatic memories. | Connected Engine regression passes locally and in full `pnpm test`. Native Electron recovery **pending_host/unrun**. |
| A5 — keyboard, success/refusal focus, compact/media accessibility and preservation | Enter/Space native activation, composition/229 guard, exact focus after successful source close, refusal control retention, both 760×560 and 900×700, light/dark, forced colors/reduced motion, original chat draft/Find/reader/title-filter/pin state and result Find/reader assertions, plus four ordinary-Back/reopen journeys without report reselection/reload. Supplemental mounted cases preserve deliberate focus and newer views through late replies. Existing Action/task-custody/attention/capability suites remain in default discovery. | Typecheck, unit/integration and build pass. Actual mounted media/focus and native OS accessibility/IME remain **pending_host/unrun** (Linux tests do not certify native OS behavior). |
| A6 — default discovery plus final exact-head complete gates and independent Review | New tests reside under existing `features/tasks/*.test.ts`, Engine root `*.test.ts` and Desktop `*.spec.ts`. No test script/glob or harness change. Twelve Electron cases authored (ten native, two supplemental), including four ordinary-Back preservation journeys and two repeated Skills destination cases. | Available offline checks below. Fresh frozen installation, final SHA/diff-bound complete local verification, COMPLETE isolated Electron and fresh independent Review **pending_host/unrun**. No acceptance claim. |

## Executed checks

Coding environment: isolated Linux, Node 22.22.3, pnpm 10.6.0, existing frozen
`node_modules`, no network/credentials, no Docker or executable Electron session.
No fresh dependency installation was attempted. Command logs are temporary
Coding-container files under `/tmp/issue105-*.log`, not final SHA-bound host
artifacts. The controller must retain its own final evidence.

- `pnpm exec tsx --conditions=development --test apps/renderer/src/features/tasks/result-staging.test.ts`: initial **0/4** reproduction; final **25/25** passed. Production function/effect extraction models React commit boundaries; it is not DOM/Electron evidence.
- `pnpm exec tsx --conditions=development --test apps/renderer/src/features/tasks/*.test.ts apps/renderer/src/features/inbox/*.test.ts`: **125/125** passed before nine additional staging/focus cases were added; all are also in the later complete suite.
- `pnpm exec tsx --conditions=development --test --test-name-pattern='B committed report' apps/engine/src/proactive-integration.test.ts`: **1/1** passed against real Harness/SQLite.
- `pnpm typecheck`: passed, including all Desktop specs.
- `pnpm test`: **709/709 core/integration tests passed**, plus **24 script tests passed / one platform skip**.
- `pnpm build`: passed for every package.
- `pnpm smoke`: passed (health/readiness, validation, CORS, Host, body bounds and loopback binding).
- `pnpm bundle-check`: passed (both frontend bundles and production host checks).
- Mounted `result-staging-races.spec.ts` template compiled with its checked-in esbuild options: passed; no DOM or Electron execution.
- Final documentation and post-edit check results are recorded below after execution.

## Host execution and residual limits

New affected files: `tests/desktop/result-staging.spec.ts` (ten genuine native
journeys) and `tests/desktop/result-staging-races.spec.ts` (two supplemental held-port
journeys). Related existing suites are `proactive.spec.ts`, `result-find.spec.ts`,
`action-destinations.spec.ts`, `action-destination-races.spec.ts`,
`action-navigation.spec.ts`, `task-result-navigation.spec.ts`,
`saved-result-notification.spec.ts`, `repeated-saved-result.spec.ts`,
`inbox-unread.spec.ts` and ordinary conversation/journal tests. Focused runs are
only diagnostics; all final cases and gates remain mandatory at the same head.

The native refusal case holds only the completion of the existing Main
before-admission handler, after its real validation/journal save/refusal. The
unchanged handler still owns every boundary; no production fault API is added.
The supplemental cases use controlled public task ports in a test-owned region
of an actual Electron window; they cannot demonstrate native persistence,
provider effects or journal recovery.

Required host artifacts remain **pending_host/unrun**: final frozen installation;
SHA/diff-bound docs/typecheck/tests/smoke/build/bundle-check; the complete
`pnpm e2e:isolated` suite; environment and command logs; synthetic screenshots,
traces and JSON/HTML reports; fresh independent Review. Intended screenshot names
are defined in the two specs; none has been generated here. No Docker/native GUI
fallback, exactly-once provider effect, power-loss durability, cross-quit unsent
draft persistence or native OS screen-reader/IME claim is made.

Final post-edit verification: `pnpm typecheck` passed (including both new Desktop
specs); `pnpm test` again passed **709/709 core/integration** and **24 script tests
with one platform skip**; `pnpm build`, `pnpm smoke` and `pnpm bundle-check` passed.
The supplemental mounted JSX bundle compiled again with its checked-in options.
`pnpm run docs` passed for **102 Markdown files / 694 local links**. The final
spec-local journal wait handles initial file absence and waits for the held real
handler completion to be installed; its full Desktop typecheck also passed.
These are actual offline checks, not actual Electron or final SHA-bound host
validation. All host-only entries in the acceptance table remain pending_host/unrun.

## Independent Review: ordinary Back report and Find preservation

Supplied Review at `f336cddb306c1d293788a18b06581887e27c9fe3` returns REWORK
for A5/A6: conditional panel mounting discarded the selected report and its Find
state on ordinary Back. A1–A4 were assessed as passing in that Review; the
concurrently running Electron suite had no supplied final result. The Review also
notes an offline evidence-envelope exitCode discrepancy despite successful command
logs. Reconciliation of that controller-owned historical envelope remains
pending_host; no product failure is inferred from it.

Three new default-discovered regressions reproduced the defect before correction
(**0/3 passed**): production TaskWorkspace cleanup erased the report, production
ProactivePanel cleanup erased its Inbox report, and a remounted ResultAnswer lost
its query/occurrence. All three pass after correction, together with eight further
restoration/supersession regressions (**11/11**). These execute production cleanup
and saved-target effects, real read controllers and static React rendering; they
are not mounted Electron evidence.

The shell now retains only presentation in its window, separated by selected
ordinary conversation and source. The exact confirmed report, Inbox selected
binding/active tab, and Find visibility/query/occurrence/inner reader offsets survive
ordinary Back. Panels still unmount, dispose reads and stop timers. Pending content
becomes unavailable; late successful/failed reads cannot overwrite a reopened
source. Same-scope reopening does no automatic report/item read and never restores
an old focus request. New explicit selections and new saved-target navigation reset
old presentation. Consumed platform navigation and saved-target generation survive
Back so an old notification cannot invalidate the restored report. Renderer loss
clears presentation; ordinary draft/reference/admission custody remains unchanged.
This supersedes the earlier documentation's accepted-unmount-loss limitation.

A5 authored native evidence now includes four additional actual Electron journeys
in `result-staging.spec.ts`: Skills ordinary report, saved B report while A remains
selected, proactive Tasks, and Inbox with original absent-admission custody. Each
records Find/query/occurrence/reader offset, activates Back/reopen with Enter and
Space, then asserts the exact retained report **without reselection or reload**,
zero report/item reads, zero stage/send/mutation/provider effects, unchanged ordinary
input/pending identity and unchanged retained journal bytes. Complete process restart
still retrieves the authoritative report/custody without presentation persistence.
`result-find.spec.ts` checks the updated same-report tab lifetime while retaining
fresh-selection and full-restart reset assertions. Those two Desktop files are the
focused host targets. Ten feature Electron cases are authored in total; all remain
pending_host/unrun here, and focused results never replace complete final evidence.

Current corrected-source offline execution has passed `pnpm test` (**720/720
core/integration tests**, **24 script passes / one platform skip**), `pnpm build`,
`pnpm smoke` and `pnpm bundle-check`. Full typecheck has passed during correction;
final command exit statuses and docs results are recorded after the final checks.
No Docker/Electron or independent-Review pass is claimed. A6 remains pending_host:
fresh installation, final exact-head complete gates and the COMPLETE isolated
Electron suite, retained SHA/diff-bound artifacts and fresh independent Review.

The [corrected-source offline command record](offline-validation.json) contains
actual command exit codes, environment and SHA-256 input-file hashes from Coding.
It is separate from the controller's historical evidence envelope and is not a
Git-SHA-bound final acceptance report. No Electron run or independent Review is
included in that offline record.

Final corrected-source serial run recorded **exitCode 0 for every command**:
`pnpm typecheck`, `pnpm test` (720 core/integration passes; 24 script passes and one
platform skip), `pnpm build`, `pnpm smoke`, `pnpm bundle-check` and `pnpm run docs`
(102 Markdown files / 699 local links). The existing supplemental mounted JSX
bundle also compiles against the corrected production components; compilation is
not DOM/Electron execution. The initial Back-correction JSON record hashed the 22 relevant source/test
inputs and records actual process statuses; final host Git-SHA binding and all
pending_host entries remain controller-owned.

After the final evidence links were added, documentation validation passed again
for 102 Markdown files / 700 local links. Source/test input hashes remain identical
to the six-command serial run.

## Independent Review: repeated saved-target handoff into Skills

Supplied Review at `32b0c41c09cc613a84be32f2d74f1f6e8569e816` confirms the
ordinary-Back correction but returns REWORK for A3/A6: after explicitly displaying
B/T2 in Skills under saved B/T1 context, a newly accepted identical B/T1 handoff
left the Skills restoration scope unchanged. Skills then restored T2 and suppressed
the intended T1 opening. Review inspected successful historical logs for 720 core/
integration tests, 24 script passes/one skip, typecheck/docs/smoke/build/bundle and
22 matching Coding input hashes. Its concurrently running Electron suite has no
supplied final result; no corrected-head or complete acceptance pass is inferred.
The historical controller envelope status discrepancy remains controller-owned.

Two default-discovered regressions in `saved-skills-navigation.test.ts` execute the
actual root onTaskTarget callback, restoration scope and TaskWorkspace saved-target
effects with the real result lookup. They failed before correction (**0/2 passed**)
and now both pass. They first preserve T2 across Back, then accept the same saved
T1 pair and require cached T2/Find to expire before remount. Fresh success must load
exact T1; fresh failure must remain unavailable. Another ordinary conversation's
report presentation stays unchanged. All **29 focused Back/repeated-navigation/
read-fence cases pass**; this is production-function/controller evidence with
modeled React commits, not DOM or Electron execution.

The root now expires only the selected ordinary conversation's retained Skills
report and reader on every newly accepted saved-task handoff. New intent is not
inferred from changed UUIDs. Ordinary Back and same-source reopening without a new
accepted handoff retain presentation, and existing parent authorization/generation/
connection/lifetime checks still decide whether a handoff is accepted. The
existing TaskWorkspace fresh lookup handles success/failure; no retry, stage, Send,
request UUID, binding, permission, runtime or transport/storage change is added.

Two added native mounted cases in `result-staging.spec.ts` create distinct real B
reports while A remains selected. They show T2/Find survives plain Back, then accept
saved T1 again through Inbox and reopen Skills without row selection. The real
Main result handler is allowed to validate/authorize/read before a test-local
wrapper holds its reply. During that fresh read no T2 may be displayed. Success
must show exact T1 with fresh Find; failure must stay unavailable without T2 text,
Find, Action controls or staging control. The tests respect deliberate focus,
compare original ordinary draft/pending/journal identity, require one fresh T1
read and zero extra stage/send/mutation/provider effects, and finally retrieve both
original authoritative reports. No shared fixture, runner, timeout, retry or
production fault API is changed. These cases are authored/typechecked only and
remain **pending_host/unrun** here.

Current A1/A2/A4/A5 coverage remains as mapped above. A3 now adds the two detecting
default cases and both native repeated-Skills journeys. A6 includes **12 authored
feature Electron cases: ten native and two supplemental**. The focused host file
is `tests/desktop/result-staging.spec.ts`; related cases are `result-find.spec.ts`,
`repeated-saved-result.spec.ts`, `saved-result-notification.spec.ts`,
`task-result-navigation.spec.ts`, `result-staging-races.spec.ts` and existing Action
navigation suites. There are no prior failing Electron files in this assignment.
Focused host runs are diagnostic only; fresh frozen installation, final exact-head
complete local gates, COMPLETE isolated Electron execution and fresh independent
Review remain **pending_host/unrun**.

The offline command record is refreshed for the corrected source below. Its
previous 22-input/720-test results describe the earlier Back correction; the latest
record additionally includes the new default-discovered Skills navigation tests.
No current Electron or independent-Review pass is claimed.

Final repeated-Skills correction verification recorded **exitCode 0** for all six
offline commands: `pnpm typecheck`; `pnpm test` (**722 core/integration passes**, 24
script passes and one platform skip); `pnpm build`; `pnpm smoke`; `pnpm bundle-check`;
and `pnpm run docs` (**102 Markdown files / 703 local links**). The command record
contains 23 current source/test hashes, including the new root/restoration tests.
The authored native success/failure cases are typechecked but pending_host/unrun;
no actual Electron, final Git-SHA-bound verification or fresh Review is claimed.

## Independent Review: retained completed report and distinct failed task

Supplied Review at `830fb4672f5441bf6a0d419b164123702de566e4` reports A1–A5
implemented and returns REWORK for A6's contradictory existing Electron assertion
in `result-find.spec.ts`. After a completed report is loaded/searched, the case
switches Tasks → Inbox → Tasks, creates a distinct failed task, and incorrectly
expects no report/Find. Production now retains the original report across that
remount and confirmation does not replace the selected result. Review supplies
successful historical offline logs for 722 core/integration tests, 24 script
passes/one skip, typecheck/docs/smoke/build/bundle and 23 matching input hashes;
its concurrently running Electron suite has no supplied final result.

Before editing the native case, Coding ran a synthetic diagnostic using the actual
result lookup/disposal, restoreTaskReport and extracted production confirm function.
It retained status=ready and the original public result identity with the open
`committed.` query. Applying the old absence assertion failed as expected. The
command was `pnpm exec tsx --conditions=development /tmp/105-failed-report-diagnostic.ts`;
its temporary log is `/tmp/105-failed-report-before.log`. This models presentation
and confirmation with synthetic ports, not React DOM, native admission or Electron.
No actual Electron failure is claimed.

The corrected native case preserves its initial held/provisional assertions and
failed-row lack of a View committed result control. It adds an exact Engine detail
check for failed taskId/conversationId/status with resultId=null and answer=null.
It separately requires the retained viewer's original resultId/taskId, unchanged
committed text, `committed.` query, single active occurrence and same query element,
and rereads the original committed report unchanged. Thus a failed task cannot
invent an answer or borrow the previous task's result, while tab restoration stays
covered. No timeout, retry, assertion-discovery, shared fixture or production
behavior changes.

One new default-discovered test in `report-back.test.ts` executes production cleanup,
restoration and confirmation, then renders the original report/Find separately
from a synthetic failed row that has no result controls. All **12 focused tests
pass**, and complete typecheck including Desktop specs passes. This supplemental
function/controller/static-rendering proof does not establish native failure or
mounted behavior; those assertions remain in the genuine native Electron case.

A1–A5 implementation and authored coverage remain as mapped above. A6 now includes
the corrected existing committed-only journey alongside all staging/Back/navigation
cases. The focused host target is `tests/desktop/result-find.spec.ts`, with related
`result-staging.spec.ts`, `result-staging-races.spec.ts` and existing navigation
suites. No prior actual failing Electron file is supplied in this assignment;
the current correction addresses Review's concrete inconsistent assertion.
Actual Electron, fresh installation, final exact-head complete verification,
COMPLETE isolated Electron and fresh independent Review remain **pending_host/unrun**.
The historical controller evidence-envelope status discrepancy remains controller-
owned; it does not justify a product change. Final actual offline exit codes and
updated source/test hashes are recorded in the command record after execution.

Final retained-report/failed-task correction checks all recorded **exitCode 0**:
`pnpm typecheck`; `pnpm test` (**723 core/integration passes**, 24 script passes and
one platform skip); `pnpm build`; `pnpm smoke`; `pnpm bundle-check`; `pnpm run docs`
(**102 Markdown files / 704 local links**). All 23 source/test hashes in the command
record match the checked files. Only regression tests, documentation and the
offline evidence record changed in this correction; production behavior remains
unchanged. Actual corrected Electron, final host verification and fresh independent
Review remain pending_host/unrun.

## Host validation: report alert and Inbox delivery setup

The current assignment supplies the complete host run at
`770bf7f3a102bd0f41eed0872e768721ea862cff`, with offline checks passing and shard
results of 42 passes, 33 passes/two failures, 41 passes/one failure, and 46 passes:
**162/165 Electron cases passed**. This supersedes earlier passages' lack of a
supplied Electron result. It does not establish acceptance. The supplied failure
artifacts are under `e2e-artifacts/run-jG8JiH` (both race cases) and
`e2e-artifacts/run-IKnQC0` (Inbox Back), on the host snapshot for that SHA; Coding
inspected the supplied logs, not those host-only artifact files.

Both `result-staging-races.spec.ts` cases failed at the final refusal assertion
because the unscoped alert locator found the independent capability-discovery
failure and the retained-admission refusal. It now requires the alert inside the
exact labelled Committed task result region. Both alerts remain present; focus,
exact report ID, stage count, zero mutations/provider calls and all obsolete
success/failure assertions are preserved.

The `result-staging.spec.ts` ordinary-Back Inbox case timed out waiting for Task
result after its initial one-shot Refresh. Task commitment and saved Inbox
delivery are separate Engine work; delivery advances on the existing wake timer,
while the panel page is an explicit snapshot without automatic Inbox refresh.
The shared initial route helper now polls the existing read-only bounded Inbox
page for the exact expected result ID before refreshing once, then checks the
loaded public result ID and original exact report text. An unrelated result cannot
satisfy readiness. This applies to all callers of initial route setup. The actual
Back/reopen loop remains unchanged: no extra selection, refresh or report/item
read, with original Find/occurrence/scroll/focus, ordinary selection/draft/pending
and byte-identical retained journal assertions. No decision/send is introduced.

The new default-discovered
`apps/renderer/src/features/tasks/desktop-staging-regressions.test.ts` extracts and
executes the actual spec helper/assertion with controlled ports. One models late
exact delivery alongside an unrelated result using the production Inbox page
controller; the other uses real static configuration/report rendering to expose
both independent alerts and checks strict selection cardinality. Before the spec
correction both failed for the reported causes (0/2 passing); afterward both pass.
Commands/logs: `pnpm exec tsx --conditions=development --test
apps/renderer/src/features/tasks/desktop-staging-regressions.test.ts`,
`/tmp/105-staging-feedback-before.log`, `/tmp/105-staging-feedback-after.log`.
These are supplemental ordering/selector diagnostics, not actual DOM or Electron.
The focused run additionally includes `report-back.test.ts` and
`features/inbox/page-controller.test.ts`: **22/22 pass**, recorded in
`/tmp/105-staging-feedback-focused.log`. Complete typecheck also passes.

Only tests/docs/evidence change in this correction. No dependency, manifest,
product/runtime, shared fixture, harness, timeout, retry or gate changes. The host
must run the prior failing files **`tests/desktop/result-staging-races.spec.ts` and
`tests/desktop/result-staging.spec.ts` first**, then the **COMPLETE** isolated suite
at the same head after a focused pass. Related files include `result-find.spec.ts`
and the existing saved-result/Action-navigation suites. A1–A5 implementation and
authored coverage remain as mapped above. A6 final exact-head frozen installation,
complete local verification, corrected actual Electron and fresh independent
Review remain **pending_host/unrun**. The latest real offline commands and input
hashes are recorded in [offline-validation.json](offline-validation.json).

Final correction offline verification recorded **exitCode 0** for all six commands:
`pnpm typecheck`; `pnpm test` (**725 core/integration passes**, 24 script passes
and one platform skip); `pnpm build`; `pnpm smoke`; `pnpm bundle-check`; and
`pnpm run docs` (**102 Markdown files / 708 local links**). The refreshed command
record includes 24 matching source/test hashes. Corrected Electron and final
SHA-bound host verification/independent Review remain pending_host/unrun.
