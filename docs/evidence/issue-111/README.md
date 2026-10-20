# Issue #111: fresh review from an expired first-time routine proposal

Implementation and authored regressions are ready_for_validation. This is not
Issue acceptance. The initial coding snapshot supplied no prior failed Electron
files or independent Review for #111; the Review correction below records the
subsequently supplied finding. Actual Electron, complete final exact-head/diff-bound
host validation and fresh independent Review are **pending_host/unrun**.

## Behavior and authority

A saved Inbox routine-proposal destination retains the exact original immutable
preview. An authoritatively expired preview with expected revision zero offers
**Prepare a fresh review**; its old confirmation remains disabled. Preparation
re-reads the exact proposal and requires the same complete immutable preview and
expired disposition, then reads that exact routine. Only the existing private
`not_found` response establishes absence. Failure, unknown identity, a confirmed
routine, a changed binding or another disposition leaves the original readable
with explicit retry guidance. No list/cached-chat/renderer-clock inference grants
eligibility.

Successful preparation copies only the definition into the existing #109 editor,
with the original routine/source and expected revision zero. Instructions,
schedule/zone (including obsolete once instants), capability selections and
allowance remain editable. Preparation, editing, cancellation and reconnect do
not persist proposals, confirm or run tasks. Explicit Review freezes a fresh
proposal UUID/payload and uses the existing current-authority Engine operation.
Unknown replies retain that operation; explicit original retry cannot pick up
newer edits or mint another replacement. A separate exact confirmation activates
normal scheduling, so eligible due work may start immediately; Run now remains
its separate explicit operation. No expiry, scheduling or permission policy changes.

Read generations, draft ownership and connection/mount fences retire old eligibility
success/failure. Navigation also retires old proposal presentation, independently
of exact operation settlement. Confirmation cleanup cannot start post-mutation
page/proposal refresh over a newer saved destination. One-use layout focus waits
until the copied editor is enabled, uses preventScroll and panel-only reveal,
and respects deliberate movement, including blur. Existing cancellation/review/
confirmation safeguards are reused. Ordinary chat and admission custody keep
their original owners.

## Acceptance map

| Criterion | Implementation | Regression and evidence |
| --- | --- | --- |
| A1: inspect an expired saved first-time proposal after full quit/reopen; original confirmation unavailable and Inbox decisions unchanged | [RoutineCenter](../../../apps/renderer/src/features/routines/RoutineCenter.tsx) displays public proposal/routine/source, complete definition, digest and original expiry, with explicit preparation copy | [Native saved/reopen test](../../../apps/engine/src/proactive-integration.test.ts) passes; [genuine Electron journeys](../../../tests/desktop/routine-expired.spec.ts) authored, pending_host/unrun |
| A2: exact fresh eligibility, authoritative absence, editable copy and safe refusal | [Read-only controller](../../../apps/renderer/src/features/routines/expired-review.ts) validates exact preview and only accepts routine not_found; [parent](../../../apps/renderer/src/ProactivePanel.tsx) validates saved Inbox binding before presentation | [Controller/component tests](../../../apps/renderer/src/features/routines/expired-review.test.ts) cover dispositions, bindings, unknown/unavailable reads, existing routine and obsolete once editing; deterministic native boundary/conflict tests pass |
| A3: only explicit Review creates a new UUID with original binding/current authority; retained exact retry, no automatic writes | Existing [repair controller/session](../../../apps/renderer/src/features/routines/repair-controller.ts) freezes the replacement and owns retained execution independently of mounted presentation | New frozen-input/refusal/race tests and existing #109 recovery tests pass; supplemental mounted unknown/remount/retry cases authored, pending_host/unrun |
| A4: separate confirmation, explicit native run/result/restart, immutable original, conflict/current-authority refusal | Existing Engine propose/confirm/runNow/task/result implementation; no Engine product change | [Routine native tests](../../../apps/engine/src/routines/service.test.ts) pass exact expiry, original same-ID retry, fresh UUID/deadline/digest, authority refusal, concurrent confirmed-revision conflict and reopen. Connected real Harness/SQLite test passes actual task/result/accounting/keyless identity and no terminal redispatch. Genuine Electron counterpart pending_host/unrun |
| A5: stale reads/settlement, navigation/editor/connection/lifetime fences, focus/media, ordinary-state preservation | Independent eligibility generations and existing draft/operation ownership; navigation invalidates proposal presentation and post-confirmation reload; one-use enabled-editor focus | Default controller/component and [production mutation tests](../../../apps/renderer/src/features/routines/repair-review.test.ts) pass. Two native Electron journeys and fourteen [supplemental mounted cases](../../../tests/desktop/routine-expired-races.spec.ts) are authored/typechecked; actual execution pending_host/unrun |
| A6: default tests, genuine Electron end-to-end, complete exact-head commands and fresh independent Review | Existing test discovery and unchanged host gates | Initial offline process statuses/log hashes and input hashes are in [offline-validation.json](offline-validation.json); first Review-correction results are in [review-validation.json](review-validation.json); current explicit-refresh correction results are in [refresh-validation.json](refresh-validation.json). COMPLETE isolated Electron, fresh frozen host preparation, final SHA/diff-bound verification and independent Review pending_host/unrun |

## Reproductions and executed checks

The detecting component test failed against the original markup: no preparation
control or actionable expired copy. With the focused controller added but before
the UI change, the suite reported **29 passed / 1 failed**. After integration,
those 30 tests passed. Further default-discovered tests cover late mutation
presentation, failed/unknown proposal lookup and retained/overlapping eligibility.
The production confirmation-settlement regression separately failed before its
navigation fence (one old page refresh) and passes after correction.

The first targeted native attempt passed deterministic expiry but found that a
spec-owned helper cannot import Engine-only runtime dependencies from the root
workspace. The helper now resolves the frozen packages from the Engine workspace;
the pinned Chord import entry is selected from its package directory because its
context export has no CommonJS condition. Both native tests then passed. The
[spec-owned setup](../../../tests/desktop/routine-expiry-setup.ts) is executed
by the connected native test: it verifies engine.lock absence, opens/closes a
temporary native Harness, creates an empty-capability proposal with the existing
service clock seam and never admits work. Production Engine derives expiry and
delivers its original event after reopen. No SQL, production-clock override,
trusted fixture/runner or expiry-policy change is involved.

Relevant checks during implementation passed complete typecheck, all related
routine/native/private integration tests, and the full default suite. Final serial
command outcomes and counts are recorded in offline-validation.json. Embedded
supplemental JSX is compiled independently; compilation is not mounted execution.
The first final serial test run passed all 828 core/integration tests but the
script suite detected eleven evidence links traversing one directory above the
repository. The links were corrected; no script assertions or checker rules were
changed. The corrected serial results follow in the command record.
No Electron or Docker command is attempted in Coding.

Host execution targets are `tests/desktop/routine-expired.spec.ts` and
`tests/desktop/routine-expired-races.spec.ts`, alongside existing routine repair,
routine run, proactive, conversation/admission and saved-navigation coverage.
There is no prior failed-file list for this Issue. Focused diagnostics cannot
replace the mandatory COMPLETE suite at the final same head and fresh independent
Review. Logs/screenshots/traces and final Git SHA/diff binding are controller-owned.

## Limits

Unsubmitted drafts and unknown routine operations retain their existing in-window
lifetime; this adds no durable draft journal. General expired-history browsing,
confirmed-revision conflict repair and allowance-text precision redesign remain
outside scope. Stale authority remains an Engine refusal, without permission
restoration or substitution. Full Quit/reopen is graceful recovery, not power-loss,
exactly-once effects or automatic lock reclamation. Linux tests do not certify
native OS screen readers or IME. No performance claim is made.

## Initial coding offline outcome

Final serial verification on Node 22.22.3 with frozen preinstalled dependencies
returned exit code 0 for `pnpm typecheck`, `pnpm test` (**831 core/integration
passes; 24 script passes, one platform skip**), `pnpm build`, `pnpm smoke`,
`pnpm bundle-check` and `pnpm run docs` (**105 Markdown files / 777 local links**).
The final source's supplemental mounted JSX also compiles with the spec's esbuild
options. No DOM, Electron or Docker execution occurred.

Additional default focus checks exercise the actual layout callback: busy entry
retains its one-use request until enabled; owner movement/blur and consumption
prevent replay; replacement editor identity retires obsolete fallback. The last
case failed before its identity fence (two passed / one failed) and now all three
pass. Lifecycle/connection fencing runs at layout commit. Existing extraction
tests now locate that exact layout callback and provide the new navigation
controller dependencies; none of their assertions were removed.

The native compact/cancel Electron journey additionally retains a real ordinary
before-admission payload and compares pending identity and journal bytes throughout
recovery editing/cancellation/refusal. All ten new actual Electron cases are
pending_host/unrun. Input hashes and actual subprocess statuses in the command
record are Coding evidence, not final Git-SHA/diff-bound acceptance or independent
Review. Earlier attempts remain separately identified in that record.


## Independent Review correction: stale mutation failure presentation

Supplied Review at `cab3f31b4a3064ccd51b20b33de340aec828e609` reports
successful exact-head offline gates (831 core/integration passes; 24 script
passes/one skip) and returns REWORK for one P2/A5 defect. A held routine mutation
could reject after a newer saved destination opened and overwrite that
destination's error. The nested post-mutation proposal-refresh catch could do
the same. The concurrent Electron result was not supplied; no Electron failure
or pass is inferred from that pending execution.

Fourteen new default-discovered regressions execute the production `run()` and,
for saved navigation, `navigate()` handlers. The saved-navigation cases also use
the production repair controller/session to freeze a real review input. The first
execution of the expanded suite reported **15 passed / 8 failed**. It detected
late conflict/runtime_unavailable publication after newer successful/failed saved
navigation and disconnect, plus delayed proposal-refresh failure after navigation
and disconnect. Unmounted and still-current controls are included as comparison
cases and keep their original assertions.

Both catch paths now check the existing captured navigation, connection and
mounted-lifetime presentation fence before publishing destination-owned errors.
Exact-operation settlement remains independent: definite refusal releases only
its operation; ambiguous failure keeps its original closure and pending entry;
completed mutations remain settled even if their independent refresh fails.
No new global failure status is added. Newer destination messages/preview, local
edits and owner focus remain intact. Explicit original retry still submits the
same frozen proposal UUID/payload, without reading a newer editor value. Current
failures remain announced and reconnect/read/navigation never resend.

All **23 production mutation/layout tests** and all **145 related renderer
routine/Inbox/saved-result tests** pass after correction. Four supplemental mounted
cases were added to `routine-expired-races.spec.ts`: held replacement submission,
newer saved preview or failed destination, late definite/ambiguous failure,
retained retry or release, owner-moved focus/blur and unchanged payload/send counts.
These are authored but **pending_host/unrun**, alongside the ten earlier feature
Electron cases. The related host targets are that spec, `routine-expired.spec.ts`,
`routine-repair-races.spec.ts` and existing saved-navigation coverage. The assigned
prior-failed Electron file list is empty; the host still runs the COMPLETE final
same-head suite and fresh independent Review.

Corrected-source offline process results, log hashes and source/test/doc hashes
are recorded separately in [review-validation.json](review-validation.json).
The initial offline-validation.json above remains historical and is not relabelled
as evidence for these corrected inputs. Actual Electron, fresh frozen preparation,
final exact-head/diff-bound host verification and fresh independent Review remain
**pending_host/unrun**. Implementation and authored regressions are
ready_for_validation; no acceptance or corrected Electron pass is claimed.

Final Review-correction serial checks all returned direct process status 0:
complete typecheck, **845 core/integration passes; 24 script passes/one skip**,
build, smoke, bundle-check and docs (**105 Markdown files / 782 local links**).
The extended supplemental JSX compiles only. The separate Review record contains
current source/test/doc hashes, real subprocess statuses and output digests.
It is Coding offline evidence, not final Git-SHA/diff-bound host acceptance.
All fourteen authored feature Electron cases, the COMPLETE isolated suite and
fresh independent Review remain pending_host/unrun.


## Independent Review correction: explicit proposal refresh ownership

Supplied Review at `ddd5ad50c4228e0441aff952ff4662748cbf915e` confirms the
previous mutation-failure correction and reports passing offline gates (845
core/integration tests; 24 script passes/one skip). It returns REWORK for a
separate P2/A5 explicit Refresh routines path: its proposal loader fenced success,
but its callback published rejection with only an alive check. A held read could
therefore overwrite newer saved-destination copy or publish after disconnect.
No final concurrent Electron result was supplied; no outcome is inferred.

Nineteen new default-discovered tests execute the actual RoutineCenter onReload
callback, proposal loader and parent navigate/edit handlers with the production
repair session/controller. They hold either proposal-page or exact-preview reads
through newer saved success/refusal, a newer refresh success/failure, editor
replacement or editing, disconnect and unmount. The reproduction reports **5
passed / 14 failed** before correction; **19/19 pass** afterward. Current failures
are still announced, current success still publishes, and old success remains
fenced. Tests also require the retained mutation closure/input, zero execution
and zero sends to remain untouched. All **164 related renderer regressions** pass.

Failure handling now lives inside the loader under the same current request,
navigation, editor, connection and lifetime identity used for success. Explicit
Refresh requests safe failure copy there, instead of attaching an unguarded catch.
A superseded page stops before issuing exact preview reads. Other callers retain
current-read failure propagation and stale reads retire silently. This changes no
mutation settlement, operation UUID/payload, authority, Engine, IPC or persistence.

Two additional supplemental mounted cases hold explicit Refresh, open or fail a
newer saved destination, deliberately move/blur focus, reject the older page and
assert unchanged destination preview/error/focus and zero sends/mutations. They
are authored in `routine-expired-races.spec.ts` and **pending_host/unrun**. Feature
coverage now comprises two genuine native and fourteen supplemental mounted
Electron cases. Related host targets are that file, `routine-expired.spec.ts`,
`routine-repair-races.spec.ts` and existing saved-navigation tests. The assigned
previous-failed Electron file list remains empty. The COMPLETE same-head suite,
final exact-head/diff-bound host checks/fresh preparation and fresh independent
Review remain mandatory and **pending_host/unrun**.

The separate [refresh-validation.json](refresh-validation.json) records actual
corrected-source process results and input hashes. Earlier command records remain
historical. Implementation and authored regressions are ready_for_validation,
without an acceptance or corrected Electron pass claim.

Final explicit-refresh correction serial checks returned process status 0 for
complete typecheck, **864 core/integration passes; 24 script passes/one skip**,
build, smoke, bundle-check and docs (**105 Markdown files / 787 local links**).
The extended supplemental JSX compiles only. The refresh record binds actual
output digests and current source/test/doc hashes. This is Coding offline
evidence; all sixteen authored feature Electron cases, COMPLETE final isolated
execution/exact-head host gates and fresh independent Review remain
pending_host/unrun.


## Supplied full Electron validation: saved-navigation alert assertions

The supplied host run at `0d7707829cff390dded710fda5fe3d354a2d2745` passed
frozen preparation and all offline gates (864 core/integration tests, 24 script
passes/one skip, docs/typecheck/smoke/build/bundle-check). Its four complete Electron
shards reported 46/46, 44/44, 65/65 and 49/51: **204 passed / 2 failed** overall.
Both failures are in `tests/desktop/action-navigation.spec.ts`, at the generic-error
expectations in its held keyboard Open/fallback and deliberate-focus/blur journeys.
All sixteen Issue #111 native and supplemental Electron cases passed in that
supplied failed-head run. These actual host results supersede earlier statements
that no concurrent Electron result was available, but establish no complete-suite
acceptance or corrected-source pass.

The guarded saved navigation correctly preserves **Could not open saved destination.
Refresh authoritative Engine state.** Its outer operation handler no longer
replaces this specific safe refusal with generic operation copy after navigation.
The two tests still expected that obsolete generic error. Their assertions now
require the exact safe text in the Inbox alert. Enter/Space, Back/Escape, remounted
launcher/fallback focus, owner-moved focus/blur, raw-error suppression and zero
mutations/provider calls retain their assertions. The failed-blur case additionally
checks raw diagnostic suppression. Product code and authority remain unchanged.

A new default-discovered diagnostic executes the actual parent Inbox callback,
`run()`/`navigate()` and selection controller with held read rejection, then renders
the real controlled Inbox. It verifies the specific alert survives the outer
handler, the focus-recovery source remains captured, the read unlocks, and no
Action/mutation starts. Two companion checks compare the literal expectations in
both real Electron journeys with that connected output. They reproduce **1 pass /
2 failures** before the assertion correction and pass **3/3** after it. The first
local fixture attempt lacked the production error schema port; providing the
actual shared schema enabled this detecting reproduction. No production failure
or Electron execution is claimed by the diagnostic.

All **52 focused navigation/source-focus/mutation/refresh tests** and complete
typecheck pass locally with frozen dependencies. Final serial process results,
log hashes and source/test inputs are recorded separately in
[action-navigation-validation.json](action-navigation-validation.json). The affected
spec's embedded JSX is compiled as a syntax/bundling check only.

The host-first rerun target is **tests/desktop/action-navigation.spec.ts**, followed
by the COMPLETE same-head isolated Electron suite, final exact-head/diff-bound
verification/fresh preparation and fresh independent Review. Those corrected-source
checks are **pending_host/unrun**. Prior supplied passing feature cases and focused
Coding checks do not replace full final evidence. Implementation and authored
regressions remain ready_for_validation. No dependency, manifest, protocol,
Engine/runtime, harness/fixture, timeout, retry or policy change is included.

Final assertion-correction serial checks all returned status 0: complete typecheck,
**867 core/integration passes; 24 script passes/one skip**, build, smoke,
bundle-check and docs (**105 Markdown files / 792 local links**). The unchanged
embedded Action-navigation JSX compiles with its spec options; this is not DOM
or Electron execution. Current source/test/doc hashes and actual process outputs
are bound in the separate validation record. Corrected focused/full isolated
Electron, final exact-head host verification and fresh independent Review remain
pending_host/unrun. Only regression tests and docs/evidence change in this phase.
