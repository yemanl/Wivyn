# Issue #111: fresh review from an expired first-time routine proposal

Implementation and authored regressions are ready_for_validation. This is not
Issue acceptance. The task snapshot supplies no prior failed Electron files or
independent Review for #111. Actual Electron, complete final exact-head/diff-bound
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
| A5: stale reads/settlement, navigation/editor/connection/lifetime fences, focus/media, ordinary-state preservation | Independent eligibility generations and existing draft/operation ownership; navigation invalidates proposal presentation and post-confirmation reload; one-use enabled-editor focus | Default controller/component and [production mutation tests](../../../apps/renderer/src/features/routines/repair-review.test.ts) pass. Two native Electron journeys and eight [supplemental mounted cases](../../../tests/desktop/routine-expired-races.spec.ts) are authored/typechecked; actual execution pending_host/unrun |
| A6: default tests, genuine Electron end-to-end, complete exact-head commands and fresh independent Review | Existing test discovery and unchanged host gates | Actual offline process statuses/log hashes and input hashes are in [offline-validation.json](offline-validation.json). COMPLETE isolated Electron, fresh frozen host preparation, final SHA/diff-bound verification and independent Review pending_host/unrun |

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

## Final offline outcome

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
