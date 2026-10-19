# Issue #107: inspect the exact task behind a saved routine run

Implementation is ready for host validation. This record distinguishes locally
executed Coding checks from supplied host evidence. The latest supplied full
Electron attempt passed 171/172 cases with an unresolved conversation teardown
timeout; final Electron verification, independent Review and Issue acceptance
remain pending.

## Current validation: conversation recovery teardown diagnostic

The supplied host run at `8f91fb2498c971a7605daa5d207b0bc80cafa5e3`
passed frozen preparation and every offline gate: docs, complete typecheck,
**747 core/integration tests, 24 script tests (one platform skip)**, smoke,
build and bundle-check. All ten `result-staging.spec.ts` cases passed in the
focused rerun and again in the COMPLETE four-shard attempt, confirming the prior
delivery-baseline correction at that head. All seven native/supplemental
routine-run cases also passed. The full attempt still reports **171/172 passed**,
plus a worker teardown error: `conversations.spec.ts`'s A lost-ACK/B independent
commit/recovery journey exceeded the 60-second desktop teardown limit.

The supplied log reports no failed product assertion or failing shutdown substep.
The original journey had already performed its first explicit stop and reopened;
the shared fixture's final stop also captures screenshots/traces, closes Electron,
checks process/lock release and cleans the offline provider. Its host-only traces
and process state are unavailable in Coding. The exact Electron failure is **not
reproduced or established as fixed locally**; no cause is inferred from the timeout.

A new default-discovered native regression in `apps/engine/src/conversations.test.ts`
executes production Engine/Harness/SQLite close/reopen with two committed chats,
A's client reply withheld, the original pending journal retained and automatic
memory left enabled. It requires both configured shutdowns to release the Engine
lock, stable exact answers/request IDs after reopen, no ordinary-chat replay and
no provider dispatch on subsequent keyless reads/close. It passes on its initial
run; this narrows the supported evidence but is not a reproduction of Electron,
Main's lost IPC reply or the fixture teardown.

The existing Electron journey now names both graceful Quit steps explicitly,
including the final Quit after A/B recovery inside the test body. It continues
using the same shared stop/cleanup implementation, original assertions and
unchanged timeouts; a hang still fails. This attributes a future failure to the
recovery journey before automatic fixture cleanup. No runtime, trusted fixture,
runner, dependency or gate changes are made.

Newly executed complete typecheck and **67 affected native conversation/automatic
memory, resident-controller, routine and task-read/staging tests** pass. The
[teardown diagnostic record](teardown-validation.json) separates supplied host
results, local native execution and pending checks. The host-first target is now
`tests/desktop/conversations.spec.ts`, followed by the COMPLETE same-head isolated
Electron suite, final exact-head verification and fresh independent Review.
Actual Electron teardown verification and Review remain pending_host/unrun;
implementation and authored regressions are ready_for_validation. Earlier sections
below preserve their original evidence and host plans as historical records.

## Current validation: settle delivery before staging baselines

The supplied host run at `7fc708620cb77b5d1f99a618cbe014dca8b6b9f1`
passed frozen preparation, docs, typecheck, 745 core/integration tests, 24 script
tests (one platform skip), smoke, build and bundle-check. The focused rerun of
`routine-runs.spec.ts` passed all three journeys, including the viewport
correction. The COMPLETE four-shard Electron attempt passed **171/172** cases:
all seven routine-run native/supplemental cases passed, but the length-refusal
case in `result-staging.spec.ts` failed its final whole-Inbox equality check.
These are supplied log results in LOOP-ISSUE.json; Coding did not execute Electron
or independently open host artifacts.

The failed baseline was empty; the later page contained the task's normal result
delivery. Task completion and report rendering can precede the independent
Engine delivery wake. The shared staging setup now waits for a saved result with
the exact result/task/conversation binding before returning to callers that
capture no-effect baselines. Cross-conversation setup uses this same stronger
readiness boundary. The original final whole-page equality, mutation/provider
counters, report, Find, keyboard/media and recovery assertions are preserved.
No product, Engine delivery or trusted fixture/runner behavior changes.

Two new default-discovered diagnostics execute that actual setup helper against
controlled public reads, with delivery delayed beyond commitment and rendering.
Both empty and unrelated-result catalogs reproduced the baseline mismatch before
correction (**two existing passes / two new failures**); all four setup/selector
diagnostics now pass. These are ordering diagnostics, not actual DOM/Electron
execution. Complete typecheck and **198 affected renderer task/routine and
connected production Harness/SQLite tests** pass locally. Commands, output hashes
and changed-input hashes are recorded in [delivery-validation.json](delivery-validation.json).

The current host-first rerun target is `tests/desktop/result-staging.spec.ts`,
followed by the COMPLETE same-head isolated Electron suite, exact-head mandatory
verification and fresh independent Review. Corrected Electron and final Review
remain pending_host/unrun in Coding. The supplied focused/native passes do not
establish A6 acceptance.

## Historical supplied host offline reconciliation

The new host addendum reports a fresh actual offline pass for reviewed head
`042cd6561abfab5c8a69c3c0a890e2a3d1bdce27`, diff
`5184c1a9c38313a38993e66df007560cbe4058ae75d5ae23d56ef58512a7b2a0`.
Its retained process result is exitCode 0, running false; the controller now records
exitCode 0, stage offline_passed and tests true. The supplied verification-log
SHA-256 is `4871bdbd60dae9ad754c8c251bbc5c1b991dc00afb2e2c8ddfe44928291d61d1`.
The controller retains offline107-verified.json. Coding received this result in
LOOP-ISSUE.json and has not independently opened the host-only record or full log.

The host reports that onOffline had copied unfinished overall-suite defaults
(exitCode 1/offline_checks) after Docker inspect already proved offline success.
That controller bug was fixed outside this repository. The fresh run, rather than
a change to historical evidence, supplies the reconciliation requested by Review.
The previous offline-status conflict is therefore reconciled for the named
head/diff. Historical failures and earlier Coding limitations below remain records
of their respective phases, not the current host offline status.

The diagnostic deliberately did not start Electron: e2e remains false. Complete
same-head isolated Electron, fresh independent Review and final exact-head
validation after this documentation update remain pending_host/unrun. The offline
pass does not establish A6 acceptance or waive any final gate. No product code,
regression assertion, dependency, fixture, runner or policy change is part of this
update. [Reconciliation and Coding check record](review-validation.json).

## Behavior and authority

`RoutineCenter` labels each displayed run with its saved scheduled instant,
revision and scheduled/run-now kind. A native **Open run task** button passes the
exact routine/occurrence pair. Null task bindings explain that no task is
available. Scheduling state, including `settled`, explicitly does not establish
the task outcome.

`occurrenceBinding` checks membership in the displayed validated data, strict
shared schemas and the routine association. It captures only the routine's
immutable conversation UUID and the occurrence's saved task UUID. Revision
inequality is intentional: changing the plan cannot change an earlier task's
instructions or source. There is no selected-chat fallback or history traversal.

`ProactivePanel` retires older saved-item/notification navigation synchronously
and gives every accepted run opening a fresh existing task-navigation token. It
uses `TaskWorkspace` for exact `task_detail`, matching `result_get`, result Find,
report follow-up, attention and recorded Action controls. A newer task-detail
selection suspends older unresolved report reads as well as selecting fresh
detail. Confirmed report presentation retains its existing independent identity.
No navigation callback sends a lifecycle, admission, Inbox decision, approval,
resume, reference registration or provider/tool operation.

During inspection the routine source stays mounted under hidden/inert ownership.
Its page/filter, loaded occurrence continuation, pending previews and modification
draft remain with their existing owners. **Back to routine runs** invalidates
older parent navigation and unmounts the task reader, fencing its outstanding
reads. Destination focus goes to the rendered return button with `preventScroll`;
return resolves the exact occurrence launcher, or an enabled routine control.
One-use commit requests respect deliberate movement, including a later blur.
Disconnected launchers disable while return remains available. Full Renderer loss
clears this ephemeral navigation context; reopening the saved occurrence reads
its durable task/outcome afresh.

## Detecting regressions and connected evidence

The two initial `occurrence-navigation.test.ts` cases failed before implementation:
no launcher existed and null-task rows did not explain absence. They now pass,
covering both kinds, old revision/current immutable origin, exact callback inputs,
no-task, busy/disconnect and unrelated/malformed/undisplayed pairs.

Two `occurrence-read-lifetime.test.ts` regressions failed before the connected
correction: a pending run report emitted after explicit selection of another
task's detail. Both success and failure now remain fenced. Production handler
and layout-effect tests in `occurrence-handoff.test.ts` exercise parent
supersession, repeated tokens, Back, mounted source ownership, retained operation
identity and focus retirement. These execute actual handlers/controllers with
modeled React/focus ports; they are not DOM or Electron evidence. Existing
report-Back cleanup coverage now supplies the added occurrence-focus refs while
retaining its exact confirmed-report assertions.

The new `proactive-integration.test.ts` regression executes the real production
Engine, pinned Pi Durable Harness and SQLite. Seventeen genuine native
completions precede the run-now task. It checks first-page exclusion, archive
exclusion, later plan revision, original instructions, wrong-conversation and
unknown-task rejection, a genuine scheduled admission, exact public
routine/occurrence/task/request/result identities, graceful full close/keyless
reopen and zero additional physical provider sends for terminal inspection.
The first local attempt passed an entire admission to a strict task-detail read;
that test input was corrected to the two-field public binding, and the focused
native test passed. No production Engine change was needed.

## Acceptance map

| Criterion | Implementation and authored evidence | Current evidence limit |
| --- | --- | --- |
| A1: exact scheduled/run-now destination, historical revision, archived/later-page B with A selected | Controlled callback and validated binding tests; production parent/token tests; genuine native binding/reopen regression; first `routine-runs.spec.ts` journey | Offline tests pass; supplied three native Electron journeys pass at 7fc7086; final corrected-head gates pending_host |
| A2: authoritative outcomes/report; no task and safe unavailable lookups | Existing TaskDetails/TaskResultView and validated private reads; null-task/binding tests; wrong native binding rejection; authored terminal/attention native journeys and held/mismatched mounted reads | Offline tests pass; supplied native outcomes and four mounted race cases pass at 7fc7086; final corrected-head gates pending_host |
| A3: supersession, repeated intentional navigation, return-state retention, Find/reading preservation | Parent handler/layout and task-read regressions; existing result/detail controllers; hidden/inert mounted source; four supplemental `routine-run-races.spec.ts` variants | Offline tests pass; supplied all four mounted race cases and native return/Find checks pass at 7fc7086; final corrected-head gates pending_host |
| A4: no navigation execution/decision; existing explicit owner authority and immutable recovery identities | Read-only handoff; retained admission/attention identity tests; production native terminal send baseline; native Electron mutation counters, journal checks and explicit attention closure journey | Offline tests pass; supplied native Electron counter/operation-preservation journeys pass at 7fc7086; final corrected-head gates pending_host |
| A5: complete restart, keyboard/focus/media/layout/disconnect and ordinary chat/recovery | Native Harness keyless reopen passes; three native Electron journeys author full app/Engine restart, Enter/Space/composition, compact light/dark/forced colors/reduced motion, selected A/draft/journal and disconnect | Supplied native Electron restart/layout/keyboard/disconnect journeys pass at 7fc7086; final corrected-head gates pending_host; no native OS certification |
| A6: discovered tests, connected native evidence and all mandatory final gates/Review | Default globs unchanged; offline commands below and input hashes in the command record; three native plus four supplemental Electron cases authored | Supplied offline pass (747 core/integration, 24 scripts/one skip), all staging and routine-run Electron cases pass at 8f91fb2; full attempt 171/172 with conversation teardown timeout; new native shutdown diagnostic passes; final exact-head gates, COMPLETE isolated Electron and fresh independent Review pending_host/unrun |

## Electron journeys and related tests

`tests/desktop/routine-runs.spec.ts` authors three genuine journeys using the
unchanged shared fixture and real private IPC/Engine/Harness/SQLite:

- Scheduled plus historical run-now B tasks while A stays selected, first-page
  and archive exclusion, pending preview/editor draft, exact reports and Find,
  return, full process quit/keyless reopen, stable identities and unchanged
  navigation mutation/provider counters.
- Actual failed/cancelled tasks and an expired unadmitted run; retained ordinary
  admission/journal, composition/Enter/Space, 760×560 and 900×700, light/dark,
  forced colors/reduced motion, graceful Engine disconnect and usable return.
- Genuine Web refusal/needs-attention run, unchanged uncertainty through
  navigation and configured restart, separately explicit Engine stopped-proof
  closure, and retained closed attention through keyless restart.

`tests/desktop/routine-run-races.spec.ts` authors four supplemental mounted
production-panel/workspace/Action journeys holding public detail or result
success/failure and parent notification authorization. They exercise source
filter/page and occurrence continuation, same editor DOM node and pending
preview, newer detail/report/Action selection, Back, late replies, repeated
original run, mismatched fresh result, poll-stable Find/reading, owner focus,
disconnect and zero mutations. These controlled public ports do not prove native
persistence or runtime authority.

Affected existing coverage includes routines page/controller/center suites,
task result/detail/navigation/attention/admission/report-Back suites,
`apps/engine/src/routines/*.test.ts`, `apps/engine/src/tasks/*.test.ts`, the
connected proactive suite and Desktop `proactive.spec.ts`,
`routine-active.spec.ts`, `result-find.spec.ts`, `result-staging.spec.ts`,
`task-result-navigation.spec.ts` and saved-result/Action navigation specs.
At initial implementation, no prior failed Electron file or Review was supplied for Issue #107. The subsequent Review is recorded below.
Focused host execution cannot replace the complete final same-head suite.

## Local commands and limits

Before the final focus-guard addition, `pnpm test` passed 736 core/integration
cases and 24 script cases, with one additional macOS-only skip. After adding the
guard, 34 focused routines/task-read checks pass. Final command results are
recorded below and in [offline-validation.json](offline-validation.json).

The initial supplemental JSX compile attempt could not resolve the unbuilt
Contracts default export. Running the normal `pnpm build` supplied those compiled
exports; all four variants then compiled with the spec's actual esbuild options.
That compilation executes no DOM or Electron behavior. Build emits a nonfatal
Vite chunk-size advisory; no bundle limits or build configuration were changed.

Docker and complete Electron execution are unavailable in Coding; neither is
attempted as an unsupported fallback. Fresh frozen installation, final exact-head
host validation and fresh independent Review remain pending_host/unrun. Historical
predecessor results are not evidence for this change. No power-loss,
exactly-once-effect, performance or native OS accessibility/IME certification is
claimed.

Final implementation offline verification: **pnpm typecheck passed; pnpm test
passed 738 core/integration tests and 24 script tests, with one additional platform
skip; pnpm build, pnpm smoke and pnpm bundle-check passed**. All four final
supplemental JSX variants compile with the actual spec build options. A preceding
full run passed all 738 core cases but its script phase correctly rejected the
not-yet-created command-record link (23 script passes / one failure / one skip).
After creating that record, the complete `pnpm test` rerun passed as reported.
No assertion, discovery, harness or timeout was changed. Documentation validation
is recorded in the command record. All host acceptance limits above still apply.


## Historical independent Review: controller verification status discrepancy

The following discrepancy entries preserve the evidence available at those phases.
The supplied host reconciliation above supersedes their unresolved offline-status
wording for the named reviewed head/diff; their actual outcomes are not rewritten.

Supplied independent Review at `836df31172e873a4d6c87eb5e9090cb5dc7b5b2e`
finds no substantiated production-code defect and assesses A1–A5 positively from
the connected source, supplied native/controller logs and authored Electron
coverage. It returns REWORK for A6: the controller records offline exit code 1,
while Review describes its retained verification log as successful through docs,
typecheck, 738 core/integration tests, 24 script passes/one skip, smoke, build and
bundle-check. The concurrent Electron result is explicitly not a finding.

This coding snapshot contains the Review text in LOOP-ISSUE.json, but does not
contain LOOP-REVIEW.json, the original retained build/verification logs or the
controller's process result. Their contradiction cannot be independently
reproduced or reconciled here. Before any rework edits, all 17 source/test/doc
hashes in the earlier offline record matched the current files. No new product
failure is identified, so this rework changes only documentation/evidence and
adds no product regression or controller test. The existing detecting regressions
and full supported offline suite are rerun without changing assertions,
discovery, timeouts, scripts, fixtures, runners or policy.

[Review revalidation](review-validation.json) captures each newly executed
command's actual process status, termination signal, spawn error, output hash and
summary using direct child-process results. These new Coding outcomes remain
separate from the earlier Coding record and from the supplied host report. They
do not correct the original controller exit code, prove that its process exited
successfully, or replace exact-head host acceptance evidence. The controller must
reconcile its retained process outcome and recorded stage/status for the reviewed
head/diff, identify any genuinely failed step if present, and supply consistent
successful mandatory validation before acceptance. This is pending_host/unrun
validation work; it does not require changing the source implementation.

Actual Electron execution, fresh exact-head host verification and fresh independent
Review remain pending_host/unrun in Coding. No final result for the concurrent
Electron suite was supplied, and no failing Electron file is listed for this rework.

Rework-local execution returned process status 0 for complete typecheck, the full
`pnpm test` command (**738 core/integration passes; 24 script passes and one
platform skip**), build, smoke and bundle-check. Each recorded signal and spawn
error is null. The final documentation check is recorded in the linked Review
revalidation file. These are newly executed offline results with the preinstalled
frozen dependencies; they are not a claim about the absent original host process,
final exact-head acceptance or the concurrent Electron run. No dependency
installation or Electron execution took place in this phase.


## Host Electron failure: focused return control outside the viewport

The earlier supplied Electron validation at
`fa4bbbfbff63329b76241c5a968379c37e2643b1` shows successful frozen
preparation and all required offline commands, followed by **171/172 Electron
cases passed across four shards**. Its sole failure is
`routine-runs.spec.ts`: compact Space navigation focused **Back to routine runs**
but `toBeInViewport` reported ratio 0. The other two genuine routine journeys
(historical B/scheduled/keyless restart and attention) and all four supplemental
routine race cases passed at that historical head. These supplied results are
not a complete acceptance pass or corrected-source evidence. This concrete
Electron outcome supersedes the earlier unavailable/concurrent-result limits
above; the earlier controller-status discussion remains a historical record.

Connected source explains the failure: the panel retained the routine list's
scroll offset, while preventScroll focus alone left the destination outside the
visible part of that same panel. A detecting default-discovered regression
executes the production layout callback with modeled 400px/540px panel geometry;
before correction its entry/return checks failed (**one pass / three failures**).
These are geometric/handler diagnostics, not a local Electron reproduction. The
host screenshots/traces named in the supplied log are unavailable in Coding.

Accepted destination and return focus now call `revealRoutineControl` exactly
once at layout commit. It adjusts only the owning panel's scrollTop by the amount
needed to reveal the focused control, leaving room for its outline. Focus still
uses preventScroll. Hidden/inert/disabled/detached/foreign/unfocused controls are
excluded, deliberate focus movement and stale requests remain guarded, and
ordinary polls or later detail/result replies do not scroll. Horizontal and outer
page reading positions remain independent. No task, mutation, Engine, protocol,
permission or scheduling behavior changes.

Seven new default-discovered diagnostics cover offscreen entry at both panel
heights, offscreen return, one-use consumption, unchanged visible/horizontal
reading and unavailable/owner-moved focus guards. All **41 focused routines/task
read tests pass**. The existing native Electron assertion is preserved and now
also checks a genuinely scrolled source, unchanged outer page scroll and visible
launcher after return. The four supplemental mounted variants use a compact
window and long source content, assert destination/return viewport visibility,
and retain the panel reading offset through ordinary history polls. Their existing
binding, Find, draft, focus, uncertainty and zero-effect assertions remain.

The affected host-first target is `tests/desktop/routine-runs.spec.ts`; related
coverage is `routine-run-races.spec.ts`, `routine-active.spec.ts`, result Find,
result staging, saved result/task and exact Action navigation. Focused host success
must be followed by the COMPLETE suite at the same head and fresh independent
Review. Actual corrected-source Electron remains pending_host/unrun here.
[Viewport correction command evidence](viewport-validation.json) records actual
new offline results separately from the supplied host run. No assertions,
discovery, fixture, runner, retries or timeouts were weakened or changed to bypass
the failure.

A further detecting regression reproduced an earlier saved-routine heading reveal
running again after the launcher was restored (six passing geometry checks / one
failing heading case before correction). That reveal is now consumed once per
accepted saved routine page. Returning to the same page leaves the launcher in
view; a genuinely new lookup can still reveal the same routine again. The four
supplemental mounted cases also exercise this saved-routine-to-run-to-return path.

Final viewport-correction offline checks passed with the frozen preinstalled
dependencies: complete typecheck, **745 core/integration tests and 24 script tests
passed, one platform test skipped**, build, smoke and bundle-check. All four
updated supplemental JSX variants compile without DOM/Electron execution.
Documentation validation and input hashes are recorded in viewport-validation.json.
The prior failed Electron file, COMPLETE corrected-head isolated suite and fresh
independent Review remain pending_host/unrun; no corrected Electron pass is claimed.


## Historical repeated controller evidence finding at the viewport-corrected head

Supplied Reviews at `9fab928b004c7cb837c4f1869cba2b06635166d5` and
`f58556b9447d1e2386696b8d9dfcbc25704fb377` assess A1–A5 positively and
substantiate no production-code defect, including in the viewport correction.
Both repeat the sole P2/A6 finding: the controller records
exitCode 1 at offline_checks while Review describes its current-head log as
successful through all mandatory commands (745 core/integration passes, 24 script
passes/one skip, docs, typecheck, smoke, build and bundle-check). The concurrent
Electron run is explicitly not a finding; no final result for it is supplied.

All 18 hashes in viewport-validation.json match the fresh Coding snapshot before
rework. LOOP-REVIEW.json and the original controller process result/logs remain
absent. The evidence conflict cannot be reproduced or reconciled here, and it
provides no basis for changing product code or tests. This phase updates only
STATUS and evidence documentation. Existing regression assertions, discovery,
fixtures and runner inputs remain unchanged; no controller test or policy change
is introduced. The subsequentReview section of review-validation.json records
fresh direct process outcomes separately from the earlier Coding records.

The required correction remains with the controller: reconcile its retained
process outcome and exitCode/stage for the exact reviewed head and diff, identify
any actual failed required step, and provide consistent successful mandatory
validation. Coding checks cannot overwrite that status or establish acceptance.
This is pending_host/unrun validation work, with implementation ready for normal
host verification. The supplied testing plan still retains routine-runs.spec.ts
as the focused host target before the COMPLETE same-head suite. Actual Electron
and fresh independent Review remain pending_host/unrun in Coding.

The earlier complete evidence-only Coding revalidation passed typecheck,
**745 core/integration tests and 24 script tests, with one platform skip**,
build, smoke and bundle-check. Each direct subprocess returned status 0 with no
signal or spawn error. Final documentation results are captured in the
subsequentReview command record. These measured results preserve the product and
test inputs and do not mark the controller evidence finding resolved. No actual
Electron or original controller-process result is newly demonstrated here.

For the latest Review, all 18 prior recorded inputs again match before edits;
the required controller files/process result remain absent. The latestReadinessCheck
section in review-validation.json records only newly executed readiness checks.
Product/test inputs and the previously authored regressions remain unchanged.
No additional product regression or controller/runner change is justified by this
evidence-only finding. Its required host reconciliation remains unresolved.

Current readiness checks passed complete typecheck and all 41 relevant routines/
task-read tests, with direct process status 0 and no signal or spawn error. The
final docs check is captured in latestReadinessCheck. This focused result does
not replace complete regression evidence or resolve the controller finding.

For this documentation/evidence correction, newly executed complete typecheck and
all 41 relevant routines/task-read tests passed with process status 0, null signal
and no spawn error. The final docs check is recorded separately in
reconciliationDocumentationChecks. Product and test inputs remain unchanged; no
new product regression is warranted by the externally fixed controller metadata
bug. These focused Coding checks do not replace complete final host validation.
