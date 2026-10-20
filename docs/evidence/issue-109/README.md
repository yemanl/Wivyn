# Issue #109: repair unavailable routine capabilities

Coding implementation and authored regressions are ready for host validation.
This record does not establish Issue acceptance. The assigned Issue has no prior
Review or failed Electron file. Earlier #107 validation passages in STATUS are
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
| A6 | Default-discovered routine controller/static and connected native tests, two genuine Electron journeys and five supplemental mounted cases, existing unchanged suite/gates | Final exact-head frozen preparation/full verification, COMPLETE isolated Electron and fresh independent Review pending_host/unrun |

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

Final post-edit checks: `pnpm typecheck`, `pnpm test` (**768 core/integration** and
**24 script passes; one platform skip**), `pnpm build`, `pnpm smoke`,
`pnpm bundle-check` and `pnpm run docs` all returned process status 0 with no signal
or spawn error. Docs validated **104 Markdown files / 743 local links**. The
supplemental component bundle compiles; no DOM/Electron case was executed.
The command record preserves final command results and input hashes; earlier
intermediate failures described above are diagnostic history, not passing evidence.
