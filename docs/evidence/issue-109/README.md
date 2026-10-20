# Issue #109: repair unavailable routine capabilities

Coding implementation and authored regressions are ready for host validation.
This record does not establish Issue acceptance. The initial implementation Issue had no prior
Review or failed Electron file. The current rework Review is recorded below. Earlier #107 validation passages in STATUS are
historical; the supplied Issue records #107/PR #108 completed/merged. No host logs
or new upstream research were independently fetched in this offline phase.

## Reproduced gap and delivered behavior

A diagnostic evaluated the original production checkbox expression: a current
choice with the saved UUID and a changed label evaluated **checked=true**. The
original parent had no unavailable-selection removal control. These observations
reproduce the connected source defects, not an executed Electron failure.

`repair-controller.ts` now keeps a copied saved definition, routine UUID, immutable
origin and expected revision in a routine-owned window session. `RoutineCapabilities`
shows current UUID/label choices and captured unavailable pairs. Same-UUID changed
labels remain separate, with replacement selection disabled until explicit removal.
Duplicate labels keep distinct UUIDs. Removing any subset, including all, never
restores authority. Discovery validates bounds/unique UUIDs, fences both outcomes,
retains deliberate edits and none, and never selects later grants. Successful
empty discovery differs from unavailable/stale discovery. Review requires current
successful discovery, valid retained pairs and the unchanged definition schema.

A fresh review freezes the complete input and proposal UUID. The retained retry
closure reads only that input. Definite refusal keeps the editable original draft;
unknown persistence/lookup outcomes keep the same operation. A shared exact-operation
release notifies a remounted view without overwriting a replacement editor.
Presentation tokens fence connection/mount lifetimes independently of authoritative
settlement. Remount/reconnect do not resend. Returned preview identity, normalized
payload, digest and expiry must agree with the persisted exact proposal lookup.
Only separate existing Engine confirmation changes and activates the revision;
copy explicitly includes previously paused routines. Run now stays explicit.

Focused unavailable-control removal returns focus to enabled capability Refresh
with preventScroll and panel-only reveal if the retired control still owned focus.
Review/confirmation return waits for enabled rendered controls. Owner movement,
including later blur, retires that request. Failed review leaves a usable initiator;
Cancel modifications returns to an enabled routine control. Existing focus colors,
wrapped inert text, composition guards and no-animation presentation remain.

No Engine product enforcement, transport, storage format, dependency, manifest,
permission/accounting policy, trusted fixture/runner or governance file changes.
Unsubmitted drafts and unknown routine operations retain their existing window-only
lifetime; this is not a new durable journal or expired-proposal recovery flow.

## Acceptance map

| Criterion | Implementation and authored evidence | Execution limits |
| --- | --- | --- |
| A1 | Exact-pair current/obsolete controls and subset/all removal; controller/static handler tests; native Electron journey removes workspace after full shutdown/configuration removal, then removes revoked Web | Native Electron pending_host/unrun |
| A2 | Discovery generations, editor identities, connection and mount fences; latest selections read at completion; no default grant selection; empty/failure/stale states; controller and mounted reordered success/failure/edit tests | Controller runs available; mounted Electron pending_host/unrun |
| A3 | Copied/frozen fresh operation and preview equality validation; separate exact existing confirmation; paused-to-active disclosure; refusal/cancel/revision/authority tests using production native service | Native Engine executed locally; actual Electron pending_host/unrun |
| A4 | Connected real Harness/SQLite selected workspace implementation, omitted Web and empty-tool refusal, physical sends/allowance, prior admitted routine row immutability and revocation; keyless reopen compares exact routine/task/result identities and accounting. Genuine Electron uses selected Web, omitted workspace and empty selection, complete app/Engine restarts | Connected native executed locally; genuine Electron pending_host/unrun |
| A5 | Controller/session tests and supplemental mounted production panel ports for replacement, disconnect, unmount, remount, same-operation retry and authoritative late completion. Genuine compact keyboard/media journey, no-edit/admission/provider baselines | Controller and typechecking available; mounted focus/media and preservation via complete Electron pending_host/unrun |
| A6 | Default-discovered routine controller/static and connected native tests, three genuine Electron journeys and fifteen supplemental mounted cases, existing unchanged suite/gates | Final exact-head frozen preparation/full verification, COMPLETE isolated Electron and fresh independent Review pending_host/unrun |

## Related tests

- [Controller and component regressions](../../../apps/renderer/src/features/routines/repair-controller.test.ts)
  exercise the production handlers, exact-pair static controls, submission guards,
  malformed/mismatched data, frozen original retries, stale success/failure,
  definitive refusal and settlement independent of subscriptions.
- [Connected native regressions](../../../apps/engine/src/proactive-integration.test.ts)
  contain the two new `routine repair` cases. The second holds only native recovery,
  allowing real A/B reserve/verifyAndBind to commit before narrowing, then revokes
  current Web and reopens to prove the original implementation cannot run. Full
  native record comparisons cover public/native bindings, content, ceilings,
  allowance, receipts/consumption and deadline. Existing configured allowance
  exhaustion and routine admission-race tests remain in default discovery.
- [Genuine repair Electron journeys](../../../tests/desktop/routine-repair.spec.ts)
  exercise actual Engine/native authority, complete restart, separate review and
  confirmation, explicit run, keyless inspection, compact keyboard/themes/media,
  explicit refresh, none/new grants and edit cancellation. Future schedules isolate
  no-work baselines; terminal occurrences settle before another explicit run.
- [Supplemental mounted races](../../../tests/desktop/routine-repair-races.spec.ts)
  mount production ProactivePanel/controllers with held public discovery/proposal
  ports. They are presentation/ordering/focus tests, **not native execution or
  persistence evidence**. They leave the real window bridge/fixture unchanged.
- Existing routine pages/occurrences, TaskWorkspace/Inbox Back and disconnection,
  attention/admission/Action/result-navigation and ordinary chat suites remain
  required preservation coverage. The full offline suite detected coupling in
  extracted cleanup/connection diagnostics; routine repair now has its own effects
  so those original production-effect tests and assertions remain unchanged.

## Commands and evidence

The frozen task dependencies were already installed under `/workspace/node_modules`.
No installation/network/Electron attempt was made. Initial checks found and fixed
an explanatory-copy collision with the ended-routine static assertion, a native
run sequencing issue (the previous occurrence must settle), and a TypeScript
assertion narrowing in a new test. No timeout/retry/assertion boundary was weakened.
An initial full suite failed six existing extracted parent-effect tests because
new repair references were in shared effects; isolated repair effects restored
those tests without changing them. Subsequent relevant checks pass.

The final direct subprocess statuses, real output summaries and source/test hashes
are in [offline-validation.json](offline-validation.json). Logs are retained only
in this task's temporary directory; the host owns final evidence/artifact custody.
JSX compilation checks the supplemental bundle but does not execute DOM/Electron.

Docker, actual Electron and an independent Reviewer are unavailable in Coding.
All seven authored Electron cases, the COMPLETE isolated suite, fresh frozen
preparation and final exact-head/diff-bound host validation/Review are
**pending_host/unrun**. Focused results never replace those mandatory gates.
No power-loss durability, exactly-once effects, performance improvement, hostile
filesystem safety or native OS accessibility/IME certification is claimed.

Final source review also checks deliberate removal from current last-known choices
while a refresh is loading/stale. Narrowing remains available; adding stale/new
choices and review wait for a successful current discovery. The production handler
and rendered-control regression covers that distinction. An original retry that
settles behind a replacement editor returns retiring-control focus to its enabled
capability Refresh without altering that editor. All 18 new controller/static
regressions pass locally; final post-edit suite results are recorded below.

Initial implementation checks (historical, before Review corrections): `pnpm typecheck`, `pnpm test` (**768 core/integration** and
**24 script passes; one platform skip**), `pnpm build`, `pnpm smoke`,
`pnpm bundle-check` and `pnpm run docs` all returned process status 0 with no signal
or spawn error. Docs validated **104 Markdown files / 743 local links**. The
supplemental component bundle compiles; no DOM/Electron case was executed.
The command record preserves final command results and input hashes; earlier
intermediate failures described above are diagnostic history, not passing evidence.

## Independent Review corrections

Supplied Review for `11f992299e85a53764dc4edc43fc3af5cc9a714d` reports successful
frozen preparation and all offline gates (768 core/integration tests, 24 script
passes/one skip), but returns REWORK for four P2/A3/A5 defects. Its concurrent
Electron result was not supplied and is not treated as a failure or pass. The
current Issue names no prior failed Electron file.

1. **Mutation execution ownership:** a retained original and remounted retry could
   overlap; an old success/refusal could delete a newer pending entry and lose its
   unknown UUID/payload. Shared session execution tokens now serialize all mutation
   attempts for the origin. Pending cleanup requires the exact current operation,
   and completion/lock release requires the current execution token. Unmounted
   executions cannot unlock a newer view. Retry is disabled while the original is
   still in flight; after settlement, a deliberate original retry remains available
   for an unknown outcome. Session subscription keeps current view locks accurate.
2. **Activation copy:** preview and editor now name Run now explicitly and state
   that confirmation activates normal scheduling, including a paused revision;
   eligible due work may start immediately. Scheduler/admission policy is unchanged.
   The new connected Harness/SQLite case repairs a paused one-time plan to an
   instant within grace and confirms through private dispatch. It observes one
   scheduled native task without Run now, unchanged reviewed allowance, one physical
   model send and the same authoritative result after keyless reopen.
3. **Cancellation focus:** when Refresh routines is waiting, Cancel modifications
   can remove its focused control while ordinary routine controls are unavailable.
   An enabled persistent Routines tab is now the fallback. The one-use source guard,
   preventScroll and panel reveal remain; later page success/failure cannot replay it.
4. **Current capability retirement:** current and unavailable pairs use the same
   stable ref callback. Detachment captures only the control still owning focus;
   the parent restores focus after rendering to enabled capability Refresh. Pair
   identity keys cover removal, replaced UUID and changed label. Owner-moved focus
   (including later blur), unavailable/hidden controls and ordinary polls are guarded.

New [production-function regressions](../../../apps/renderer/src/features/routines/repair-review.test.ts)
reproduced **five failures before correction**, covering overlapping original/retry,
obsolete success/refusal cleanup and cancellation during held page reads. They pass
with the corrected production functions. The new due-preview assertion failed before
copy correction while its connected native scheduling test passed, confirming that
copy—not scheduler policy—needed correction. A source diagnostic found zero current
checkbox retirement refs before implementation. New
[retirement helper regressions](../../../apps/renderer/src/features/routines/capability-focus.test.ts)
cover commit ordering, removal/replacement/relabel, deliberate focus moves/blur and
unavailable destinations. These are controlled-port/geometry/static diagnostics,
not mounted Electron results. One new helper null-narrowing compiler error was
corrected; complete subsequent typechecking passes.

The existing two Electron files are extended without changing shared fixtures,
runner/configuration, assertions, timeouts or retries. There are now **three genuine
native repair journeys and eleven supplemental mounted cases**. New mounted cases
cover serialized retries/remount, a newer unknown proposal's exact retry, cancellation
through successful/failed held page reads, and focused current-checkbox retirement
through empty/replaced/relabelled discovery with owner-moved focus. The new genuine
native journey asserts the due-work warning before separate confirmation and then
observes its scheduled task without Run now. These authored additions and the
COMPLETE isolated suite remain **pending_host/unrun** in Coding.

Related host targets are `tests/desktop/routine-repair-races.spec.ts` and
`tests/desktop/routine-repair.spec.ts`, together with existing routine-run, active-page,
proactive, TaskWorkspace/Inbox preservation and admission/Action/attention recovery
coverage. There is no supplied failed Electron file to rerun first. The controller
still owns complete exact-head/diff-bound verification and fresh independent Review.

Current focused execution passed **103 routine controller/static/native integration
checks**. Subsequent full offline execution passed **781 core/integration tests and
24 script tests with one platform skip**, and full workspace/Desktop typechecking
passed. Final direct command statuses, source/test hashes, build/bundle/docs and
supplemental JSX compilation are recorded in
[review-validation.json](review-validation.json). Earlier implementation evidence
is retained separately and is not proof for the corrected source.

Final Review-correction direct subprocess checks all returned exit status 0 with
null signals/spawn errors: full `pnpm typecheck`, `pnpm test` (**781 core/integration
passes; 24 script passes and one platform skip**), `pnpm build`, `pnpm smoke`,
`pnpm bundle-check` and `pnpm run docs` (**104 Markdown files / 750 local links**).
The extended supplemental JSX bundle compiles without DOM/Electron execution.
All fourteen feature Electron cases, COMPLETE corrected-head isolated execution,
fresh preparation/final SHA-bound host gates and fresh independent Review remain
**pending_host/unrun**; the initial head's supplied offline passes do not waive them.

## Focus before native disabling

Supplied Review at `fff5683bf0c1e188f3180fdc70e6f5b25a95650b` confirms the four
previous findings are resolved and reports all offline gates passing (781
core/integration tests, 24 script passes/one skip). It returns REWORK for one
additional A5/P2 transition: Space deselection during loading or unavailable
last-known discovery natively disables the same still-mounted current checkbox.
Its stable ref receives no detachment, so the prior retirement-only path could
not recover focus. The concurrent Electron result was not supplied and is not a
failure or acceptance claim. No prior failed Electron file is named.

Two new default-discovered tests execute the actual production choice handler
with controlled hooks/focus ownership. Both failed before correction (**7 passed /
2 failed** in that focus suite), reproducing zero recovery requests without ref
detachment. The handler now captures ownership immediately before deselection can
disable its input; the existing post-render helper restores enabled capability
Refresh with preventScroll and viewport reveal. This preserves native disabling,
selection narrowing, exact-pair keys, current-authority validation and fail-closed
addition/review guards. No controller, Engine, transport, allowance or mutation
ownership policy is changed.

The corrected focus suite passes **9/9** and also guards ready-state deselection,
background changes and deliberate focus movement before recovery. Two added
production-controller regressions verify loading/unavailable deselection cannot
re-add a choice or submit review before current discovery succeeds; success keeps
the deliberate subset. All **74 routine tests** and complete typecheck pass.
These local handler/geometry/static tests do not execute DOM or Electron.

Four added cases in
[routine-repair-races.spec.ts](../../../tests/desktop/routine-repair-races.spec.ts)
use real Space on selected current inputs during held refresh and after discovery
failure. They assert the same input survives unchecked/native-disabled, Refresh
receives visible focus, review stays blocked, and subsequent successful/failed
replies preserve the subset and respect focus left on Refresh, moved elsewhere
or deliberately blurred. Both compact sizes are exercised. Native discovery
retirement, explicit unknown retry, cancellation and existing genuine authority/
restart journeys retain their assertions and shared fixture.

There are now **three genuine native repair journeys and fifteen supplemental
mounted cases**; all eighteen actual Electron cases and the COMPLETE isolated
suite remain **pending_host/unrun** in Coding. Related host targets are
`tests/desktop/routine-repair-races.spec.ts` and `tests/desktop/routine-repair.spec.ts`;
there is no supplied prior failed file. Relevant offline coverage also includes
`capability-focus.test.ts`, `repair-controller.test.ts`, routine pages/preview and
connected native proactive authority/restart tests. The final direct check record
is [focus-validation.json](focus-validation.json), separate from historical records.
Fresh frozen preparation, final exact-head/diff-bound host verification and fresh
independent Review remain mandatory and pending_host/unrun.

Final focused-correction direct checks all returned status 0 with null signal and
spawn error: `pnpm typecheck`, `pnpm test` (**786 core/integration passes; 24 script
passes and one platform skip**), `pnpm build`, `pnpm smoke`, `pnpm bundle-check` and
`pnpm run docs` (**104 Markdown files / 755 local links**). Supplemental JSX
compilation also passes. All eighteen feature Electron cases, complete final
isolated execution and fresh independent Review remain pending_host/unrun.


## Instructions label and supplied Electron failures

The Issue now supplies host validation logs for
`8aa1d341119a153b6ed0cae9aecb19af1b6eb348`. Its offline gates passed,
but the COMPLETE Electron run failed four cases, all resolving the exact
**Instructions** label. `routine-repair-races.spec.ts` failed its two unknown
proposal/remount variants and the obsolete-discovery/definite-conflict case;
`routine-repair.spec.ts` failed its due-confirmation journey. The other fourteen
feature cases passed at that historical head. These are supplied host outcomes,
not commands executed in Coding, and they establish no corrected-source pass.
Earlier passages with no supplied failed files/results describe prior rounds.

The production editor nested its controlled textarea inside the label. Its initial
text node became part of Playwright's label text, so a saved nonempty definition
could not resolve `getByLabel('Instructions', { exact: true })`. Four added
RoutineCenter rendering tests failed before correction (**5 passed / 4 failed**,
`/tmp/issue109-label-before.log`). They require an isolated label, explicit matching
textarea identity, inert HTML-like/multilingual content, empty/populated values
and independent associations for coexisting editors.

`RoutineEditor.tsx` now separates the visible label from its textarea and uses
React useId for the htmlFor/id association. Existing direct submit-handler tests
render within a React capture component so the new hook has a real dispatcher;
all invalid/busy/discovery guards and assertions remain. The focused editor and
repair-controller run passes **29/29**. This is static React/handler evidence,
not actual DOM or Electron execution.

The two unknown-proposal Electron variants retain every identity/retry/payload
assertion and exact label lookup through remount. They additionally check the
initial accessible name/value, native label-click focus, clearing to empty,
subsequent controlled editing and stable field identity through those edits.
The genuine due-confirmation journey checks the exact accessible name/value
before review and keeps its separate-confirmation, one scheduled native task,
physical send and frozen allowance assertions. No timeout, retry, fixture,
runner, dependency, permission, mutation or execution policy is changed.

Current offline process outcomes and source/test/document hashes are recorded in
[label-validation.json](label-validation.json). Direct logs are temporary task
files; host evidence custody remains separate. Related offline checks include
RoutineCenter.test.ts, repair-controller.test.ts, the remaining routine controller/
focus/session tests and connected proactive Harness/SQLite tests. Host must rerun
both supplied failing files first, then the COMPLETE same-head Electron suite.
All eighteen corrected-source feature Electron cases, final frozen preparation,
exact-head/diff-bound complete host gates and fresh independent Review remain
**pending_host/unrun**. Implementation is ready_for_validation, without acceptance.


Final label-correction offline checks returned direct status 0: complete typecheck,
**790 core/integration tests**, **24 script passes / one platform skip**, build,
smoke, bundle-check and docs (**104 Markdown files / 759 local links**). The four
new rendering regressions detect the old markup; all prior routine ownership,
focus and native authority/restart regressions pass in the full offline suite.
Corrected-source Electron and final host gates/independent Review are still
pending_host/unrun. No Electron runtime or Docker invocation was attempted here.
