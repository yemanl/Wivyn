# Issue #119: recover an unacknowledged Run now request after complete app loss

Implementation and authored regressions are ready for host validation. This is
Coding evidence, not Issue acceptance, a Git-SHA-bound host pass or independent
Review. The assigned snapshot supplied no Review findings and no prior failed
Electron files. The supplied repository guidance and delivered #99/#115/#117
source were read before editing; this slice extends the existing durable custody
and exact-occurrence patterns without a migration.

## Gap reproduced in connected source

The delivered `run-receipt.ts` allocated the original
`{routineId, expectedRevision, requestId}` closure but retained its accepted
receipt only in the Renderer window session. `ProactivePanel` kept unknown
operations in module-level maps, and production Main forwarded
`routine_run_now` directly. A complete Electron/Engine quit therefore discarded
the caller's transport identity even when Engine had committed its deterministic
control/occurrence. The delivered v13 status read requires the occurrence UUID,
which cannot be discovered from a lost in-window receipt.

The new real-disk custody regression first forwards `capture` into a synthetic
commit whose client ACK is lost, destroys the old Renderer session and proves its
receipt is empty. Recreating the Main custody controller from the same file
restores the exact tuple, compares accepted proof and acknowledges only that
entry. That regression is also the detection for the original loss: the current
production path now reads the persisted file instead of the discarded session.

## Implementation

- `desktop-run-now-requests.json` version 1 is a separate Mode-0600 private file.
  It stores only `{ input: {conversationId, routineId, expectedRevision,
  requestId}, capturedAt }`. Both public UUIDs and the existing revision are
  strict; `capturedAt` is Main-generated UTC time. No credentials, native handles,
  permission fingerprints or current capability definitions are stored.
- The file bounds are one unresolved request per routine, 64 entries globally,
  unique routine and control IDs, and a 65,536-byte complete UTF-8 file. Reads use
  a regular-file check, fatal UTF-8 decoding and `O_NOFOLLOW`; writes use a private
  temporary file, chmod 0600 and atomic rename under a short shared queue.
  Duplicates, changed reuse, unsupported formats, overflow and malformed data are
  preserved and reject without eviction. No automatic expiry exists.
- Production Run now captures through a new fixed Main-only custody bridge. Main
  resolves the immutable source through the existing exact routine read, validates
  the exact admission/revision/source, persists before forwarding, then sends the
  unchanged v7 `routine_run_now` control. Legacy allowlisted v7 calls enter the
  same capture boundary; they do not bypass persistence.
- The protocol is additive strict private v14. Worker `run_now_compare` accepts
  only the exact tuple and returns accepted proof with the original occurrence
  acknowledgement, or verified absence. The reply echoes the complete compared
  tuple. Requests/replies are capped at 4,096 bytes. Main custody requests/replies
  are capped at 32,768 bytes. The existing v1-v13 envelopes retain their shapes.
- Worker receipt ordering registers Run now and comparison before async checks, so
  comparison cannot overtake an earlier received request after caller timeout.
  Main per-routine ordering and the custody file's short mutation queue keep
  unrelated routines and ordinary chat independent.
- Engine comparison reauthorizes private read access and current ordinary
  source registry/native ownerless-unforked metadata/matching ledger. It directly
  keys the deterministic `control/<requestId>` receipt, `occurrence/<derived>`
  record and B task identities/record/binding. It validates frozen source,
  operation hash, original acknowledgement, key/row integrity, schedule time,
  task association, tool/allowance ceiling and manifest evidence. Historical
  revision/end/archive and removed execution capabilities do not invalidate a
  historical accepted read. Wrong operation/control reuse, mismatched ids,
  contradictory task/manifest evidence and corrupt rows stay unresolved.
- The complete production comparison path uses at most 12 application/native-view
  reads and one native handle lookup. A connected 33rd-style native regression
  instruments the spy, proves zero commits/provider sends and marker-free absence,
  and recovers the original ACK/task/result/accounting across keyless reopen.
- Main permits acknowledgement only for exact retained custody after a fresh
  ordered accepted comparison. Verified absence permits only explicit unchanged
  original retry or guarded release, each after Main repeats comparison and checks
  exact ownership. The captured tuple's capture time is never copied over the
  later Engine `scheduledAt`. An exact repeated legacy control returns its
  committed acknowledgement without a second forward; a changed tuple conflicts,
  and recovery never overwrites a newer explicit receipt. A stale acknowledgement
  or settlement for another tuple cannot retire the newer fact.
- Accepted proof is installed into the delivered receipt path before cleanup. If
  cleanup fails, accepted status, exact occurrence/source and local-removal
  uncertainty remain visible and another admission send is disabled. Settlement
  is session-owned, so an unmounted destination cannot settle a newer request.
- `RunNowRecovery` discovers retained tuples independently of routine pages,
  selected chat and history/archive membership. It renders the source, routine,
  revision, control UUID and Main capture time as inert selectable text, labels
  capture versus Engine acceptance/reservation, and exposes only explicit
  inspect/compare/acknowledge/retry/release actions. Late outcomes are fenced by
  navigation, generation, connection and mounted lifetime; reconnect/remount never
  resends. Enabled focus uses `preventScroll` and panel-only reveal.
- Delivery, retry and release never create another intentional run. The original
  `RoutineControl` is forwarded unchanged and remains subject to current Engine
  revision/capacity/plan/permission refusal.

## Acceptance mapping

| Criterion | Connected implementation and regressions | Coding result / remaining proof |
| --- | --- | --- |
| A1 | New custody file and bridge, strict contract, pre-forward save, capacity/byte/uniqueness bounds, `O_NOFOLLOW`/0600/atomic rename, definite-preflight vs uncertainty. Contracts + resident disk tests + authored Electron lost-ACK/undelivered journeys. | Contract/disk/controller tests pass locally. Actual Electron capture ordering pending_host/unrun. |
| A2 | Discovery/inspection independent of pages/history, exact source/routine/revision/control/capturedAt, distinct Engine time. Renderer recovery controller/static tests, real-disk recreation test and authored keyless Electron reopen. | Local controller/renderer checks pass. Complete Electron/Engine quit and keyless UI inspection pending_host/unrun. |
| A3 | Ordered v14 comparison under worker receipt and routine serialization, exact accepted/absence dispositions, fixed 4096-byte wire/12-read+1-lookup bounds, zero commits/sends, correct historical and corruption refusals. `run-now-order.test.ts`, `run-now-compare-service.test.ts`, `proactive-integration.test.ts`. | Real Harness/SQLite comparison, ordering and keyless accounting pass locally. Complete native host/full Electron proof pending. |
| A4 | Accepted proof → delivered immutable receipt/v13 status/task path without replay; exact cleanup; conditional unchanged retry; guarded release; capture/reservation time distinction. `run-now-recovery.test.ts`, receipt tests and authored native Electron journeys. | Controller receipt-before-cleanup and conditional actions pass locally. Actual Electron v13/task/report/Back journey pending_host/unrun. |
| A5 | Committed lost-ACK and captured-undelivered restart journeys, cleanup failure retained status, ordering/focus guards, compact/media layouts and disconnect behavior. `tests/desktop/run-now-custody.spec.ts` and updated `run-receipt.spec.ts`. | Authored and typechecked; Docker/Electron unavailable in Coding. Host must run prior/new Electron files and the complete suite. |
| A6 | Default-discovered contract/disk/order/native/controller/UI tests; `docs/STATUS.md`, contracts, architecture, Desktop/Renderer/Engine/routines READMEs and this evidence record updated. | Local full offline gates passed; fresh preparation, exact SHA/diff host gates, COMPLETE isolated Electron and independent Review remain pending_host/unrun. |

## Supplied Electron validation and corrections

The host ran the complete isolated suite at `1aa0a223887dd7431c699d6998b6dbe92aca2f25`
and reported four failures. Offline gates had passed on that head. The failures
exposed three production defects and two incorrect authored expectations:

1. `routine-runs.spec.ts` (two cases) received `corrupt_store` from real legacy
   `proactive.runNow`. Engine comparison validated the task manifest with a local
   strict subset (`{active}`), while the real pinned manifest has
   `version/key/store/count/events/active`; this made accepted requests look
   corrupt. It now validates the task store's complete `ManifestSchema`. A new
   native regression reads a real manifest and requires exact accepted proof.
2. `routine-revision.spec.ts` waited synchronously for the run receipt. The
   receipt is created only after Main capture, Engine authorization/comparison and
   custody acknowledgement complete, so the assertion raced the real path. It now
   waits for the mounted receipt before reading its exact occurrence.
3. `run-receipt-races.spec.ts` lost the legacy **Retry original operation**
   affordance because the panel hid it whenever a custody client existed. Only
   custody-owned operations should suppress that control; legacy unknown replies
   must keep their explicit retry and focus. Restored with a focused regression.
4. `run-receipt.spec.ts` expected the retained region's unresolved copy after a
   real Engine disconnect, but the controller still reported completed discovery.
   Disconnect now invalidates the ready flag so the UI cannot imply an
   authoritative empty discovery; a controller regression covers it.

The authored `run-now-custody.spec.ts` journeys had two further defects. The
undelivered case compared provider calls after a successful retry even though a
Run now reservation need not dispatch a provider; it now waits for the exact
native occurrence and asserts capture/reservation separation. The guarded-release
case attempted Pause while the same unresolved operation correctly blocked
dependent lifecycle changes; it now pauses first, verifies the dependent Resume
refusal and restored read-only page, then performs guarded release and verifies
the plan and absence are unchanged.

Unknown/failed routine writes now restore a current read-only routine page instead
of leaving the invalidated page permanently unavailable; retained mutation custody
still blocks dependent writes and keeps its original operation alert.

### Focused host validation after those corrections

The host then reran the six named files at `72732dd36f686a8e8f40aa6686cfe0054d6ff3e8`:
**12 passed / 3 failed**. Two failures were real production issues and one was
another incorrect authored expectation:

1. The legacy `proactive.runNow` path compared its committed ACK but left the
   custody entry in place, so a second Run now for the same routine later failed
   with `run_now_conflict` (`routine-revision.spec.ts`). The legacy path now
   acknowledges the exact compared proof before returning its unchanged v7 ACK;
   a lost legacy reply still leaves custody recoverable. New real-disk
   regressions cover both the settled repeat and the unresolved conflict.
2. The current error was rendered twice (`ProactivePanel` and `RoutineCenter`),
   producing a strict-mode alert ambiguity. There is now one current alert; the
   retained operation message still blocks dependent changes.
3. The undelivered journey asserted that Main's `capturedAt` appears in the
   delivered receipt. The receipt intentionally shows only the Engine reservation
   time; capture time belongs to the retained-request view. The assertion now
   requires the two times to remain distinct rather than identical locations.

The remaining authored change is the routine-revision receipt wait: it now waits
for the mounted receipt content itself instead of a separate visibility step.

### Offline host failure after the focused correction

The next host run at `700f0f0bcefb979a0f2743d25fd756ad33a89926` passed docs and
typecheck and stopped at **984/985 core/integration tests**. The sole failure was
the pre-existing `apps/engine/src/workspace-tools.test.ts` replaced-root security
case, unrelated to Run now: it required the run-time identity check to observe the
rename while a read was still in flight. On the host the read completed against the
old directory first and returned the legitimate old-identity content; the tool then
correctly refused the replacement tree with `workspace_changed`.

A follow-up host run at `05de86c1ebd46ec7c2052e5e985a984022f1cf6d` failed the same
regression again, showing `file_unavailable`: the OS error occurred during open or
read, after the initial check, so it was not yet mapped. The read path now wraps the
entire read body and maps **only** OS-level errors (`ENOENT`/`ENOTDIR`) by re-running
the captured root identity check; a genuine missing file with an intact root still
reports `file_unavailable`, and policy codes (`file_too_large`, `not_utf8_text`,
`cancelled`, `limit_exceeded`) pass through untouched. A new default-discovered
regression covers both classifications and repeated replaced-root reads, in addition
to the retained original strict assertions: replacement content must never appear,
an in-flight error must be `workspace_changed`, and the following read must too.

## Independent Review corrections (head 21424df4)

The independent Review returned REWORK for substantiated defects. All are addressed:

- **Legacy ACK ordering (A1).** `routine_run_now` no longer removes custody before
  its reply is delivered, and source resolution now happens inside the per-routine
  custody queue (`legacyCapture`), so a release or comparison cannot overtake an
  older forward. A new receiver-side `legacy_ack` (exact control tuple) retires the
  entry only after the Renderer actually received the acknowledgement, and it joins
  the same per-routine ordering so it cannot race a newer forward. Preload sends it
  after the reply and ignores its own failure so custody stays recoverable. A
  regression holds A's forward and proves the ACK queues behind it, B stays
  independent, and a mismatched tuple retires nothing. A second regression
  withholds the legacy receiver ACK entirely after commit, recreates the custody
  controller and proves the exact tuple is still discoverable and reconcilable to
  accepted proof without a second forward.
- **Present null task manifest (A3).** Only an absent manifest proves absence; any
  present document is validated, so null/malformed evidence is `corrupt_store`. A
  native regression forces a present-null manifest and requires comparison to fail
  with no writes.
- **Verified-absent settlement (A4).** Session settlement no longer requires an
  accepted fact; it retires an exactly matching registered operation, and an
  unmatched tuple cannot touch another request. A regression covers release with no
  accepted fact and mismatched-tuple rejection.
- **Receipt retry and cleanup (A4).** An existing receipt is presentation only: the
  exact retry still runs comparison and acknowledgement, and only then reports
  success. A regression observes two captures, two acknowledgements and one
  successful cleanup.
- **Receipt replacement (A4).** Automatic recovery still never replaces a
  different receipt, but an explicit owner **View** now establishes a fresh exact
  receipt destination across two retained accepted requests.
- **Cleanup versus freshness (A5).** Cleanup failure publishes uncertainty only when
  this receipt is not already `ready`, so a remounted controller's newer v13 status
  and task binding survive a late failure. A regression holds the cleanup reply.
- **Stuck busy and fact resurrection (A5).** Read ownership releases its own busy
  flag even after navigation, and accepted facts are published only while the
  comparison is current; settlement is monotone per request, so a disposed
  comparison cannot resurrect a settled fact. Both are covered by regressions.
- **Recovery focus blur (A5).** The recovery view now retires focus ownership on a
  direct blur of the still-mounted initiator, matching the retained-edit inspector.
- **Post-success refresh (A5).** Custody settlement defers retiring the in-flight
  owner until the owning destination's ordinary routine/proposal refresh has run,
  and still settles when the view was unmounted.

Authored Electron coverage now also archives the source chat and selects an
unrelated ordinary chat before reopen (both restart journeys), walks the recovered
v13 status, exact task/result and Back path, retries the original request after a
real revision change (refused, custody retained, guarded release only), and holds a
Main-only acknowledgement failure to prove verified acceptance, blocked resend,
remount and full keyless restart. These are authored and typechecked here; actual
Electron execution remains pending_host/unrun.

## Second independent Review corrections (head fcc8fd02)

Review at `fcc8fd02e681603277932631631708c22ebed68c` returned REWORK again. Its
findings and the corrected implementation:

- **P1 preload awaited legacy_ack before returning the v7 reply (A1).** `runNow` now
  returns the unchanged v7 occurrence immediately; the Renderer retires custody with
  the narrow `proactive.runNowRequests.legacyAck` only after it holds the exact
  acknowledgement. (At this historical head that route was briefly also exposed at
  the top level; the current preload exposes it only on the custody client.) A lost
  Renderer delivery therefore keeps custody, and preload never removes it while the
  caller's promise is unresolved. Docs corrected accordingly.
- **P1 legacyAck bypassed conditional cleanup authority (A1).** It now requires the
  exact retained tuple **and** a fresh ordered comparison yielding accepted proof
  whose occurrence UUID matches the supplied acknowledgement; absent/uncertain/
  unavailable evidence removes nothing. New real-disk regressions cover absent
  evidence, wrong occurrence and ordering behind a held forward.
- **P2 settlement could defer forever after an unknown reply (A5).** Settlement
  defers only while that exact `run()` is still executing; otherwise it retires the
  matching pending operation immediately, rechecking ownership so a newer operation
  survives.
- **P2 a superseded capture returned before cleanup (A4).** Publication is fenced by
  presentation ownership, but durable comparison/cleanup still runs for the captured
  tuple, so a newer receipt is not replaced and custody is still settled.
- **P2 stale comparison/cleanup failure altered another receipt (A4/A5).** Both
  catches now publish only for the exact receipt destination and never downgrade that
  receipt's newer ready status. Regressions hold A's comparison while B becomes
  ready with a task binding.
- **P2 stale discovery reinstated a removed entry (A5).** Successful removal advances
  discover generation and records settlement even without an in-window operation;
  summaries are filtered against settled identities. A held-summary regression covers
  release after reopen.
- **P2 lost-ACK journey never activated Refresh (A4/A5).** The journey now clicks
  Refresh run status before Open requested run task and reinspects/re-compares after
  Back before acknowledging.
- **P2 undelivered journey stopped before task convergence (A6).** It now proves one
  exact run-now occurrence continues to one exact completed task with the frozen
  allowance and single catalog entry.

New coverage also includes genuine normal Run now with a real filesystem cleanup
persistence failure (latch, retained acceptance, blocked actions, keyless reread),
and mounted direct-blur success/failure focus for RunNowRecovery using the production
capture/effect code.

## Third host/Review round: workspace classification and rework verification

The host run at `87332d5da0457f43deb553d73766efa38091caed` failed one offline test:
`apps/engine/src/workspace-tools.test.ts` received `file_unavailable` instead of
`workspace_changed` for a replaced grant. The cause was classification by the
*transient OS code observed during the identity re-check*: when the renamed root was
momentarily absent, `lstat` itself raised `ENOENT`, so the mapping fell through. It
now classifies from **captured root identity** instead: missing, unreadable,
symlinked, dev/ino-changed or `realpath`-changed roots are `workspace_changed`,
independent of which OS call observed it. A new regression removes the root entirely
and repeats the read, then recreates a replacement tree at the same path; every
attempt reports `workspace_changed` and no replacement content is returned.

This classifier restores the existing documented policy's intended fixed code; it
introduces no new authority, relaxes no path or identity check, and does not change
`docs/SECURITY.md`, which is owner-only. (An earlier revision of this record edited
that protected file; the controller rejected the patch and the file has been restored
byte-identically. The behavioural note now lives only here and in the code.)

Rework discipline applied to the previous Review's findings, all verified through
connected production paths rather than by reading the diff:

- Preload returns the v7 occurrence without awaiting custody retirement
  (`runNow` is a single `proactiveCall`).
- `legacyAck` requires the exact retained tuple plus a fresh ordered comparison whose
  accepted proof matches the supplied occurrence UUID.
- The Renderer retires legacy custody only *after* the exact acknowledgement is
  retained in the window session, and not at all when its presentation was superseded
  (measured: 1 retirement with the receipt present; 0 for a superseded view).
- Settlement defers only while that exact `run()` is executing; otherwise it retires
  the matching pending operation immediately, rechecking ownership so a replacement
  survives.
- A superseded capture still settles: production diagnostics measured one
  reconciliation and one acknowledgement while the newer receipt stayed installed.
- Redirected reads release their own busy flag; verified-absent release settles its
  registered operation without an accepted fact; stale summaries cannot reinstate a
  released tuple; a disposed comparison cannot resurrect a settled fact.

## Fourth host/Review round (head 01c142a5)

The host's focused Electron rerun of `tests/desktop/run-now-custody.spec.ts` failed
three of six journeys, and Review returned REWORK with seven P2 findings. Each was
reproduced through the connected production path and corrected in source:

1. **Recovery removal discarded its settlement callback.** `retire()` deleted the
   registered settlement without invoking it, so the parent panel's pending write
   never finished; a released request stayed "retryable". `retire()` now settles an
   exactly matching registered operation *before* discarding it and still records
   removal when no operation exists. Reproduced with the production controller:
   absent release and accepted acknowledgement each produced `removed=1,
   settlementCallbacks=1`; a mismatched/replacement tuple produced `0`.
2. **Held replies republished after settlement.** Detail/comparison publication was
   fenced only by local generation. Both now include exact shared settlement: a held
   read or comparison arriving after its tuple settled publishes the removal (never
   proof, detail or the acceptance callback) and leaves the view idle. Measured:
   `proof=null, callbacks=0, phase=idle, busy=false` for both late paths.
3. **Legacy setup left custody behind.** `routine-revision.spec.ts` called the legacy
   bridge during setup without the receiver-side acknowledgement, so the later
   intentional Run now hit `run_now_conflict`. A shared spec helper
   (`tests/desktop/run-now-legacy.ts`) now retains the exact control tuple and
   acknowledges that delivered reply first; `routine-runs.spec.ts` uses the same
   helper. No other direct legacy setup caller remained.
4. **Bridge allowlist mismatch.** The top-level `proactive.legacyAck` duplicated the
   custody-client route and contradicted the narrow enumerated surface. The
   top-level route is removed from preload; the acknowledgement exists only as
   `runNowRequests.legacyAck`, and the Electron allowlist asserts that absence plus
   strict argument/schema rejection.
5. **Undelivered journey could not converge keyless.** The journey now keeps keyless
   inspection/comparison for absence, then uses an explicit configured continuation
   checkpoint to prove the original retry reaches exactly one completed task with the
   frozen allowance, real provider consumption and unchanged bindings. `source` is
   passed explicitly into every serialized callback.
6. **Cleanup-failure journey installed its fault too early.** The obstruction is now
   armed for the acknowledgement step only, so capture and forwarding are genuine;
   the real retained bytes are preserved and re-read, Main's own latch is observed
   through remount, reconnect and keyless reopen, and only the test obstruction is
   removed. A second journey covers genuine *recovery* cleanup failure the same way.
7. **Focus diagnostics never executed the layout callback.** The extracted callback
   is itself an arrow function; wrapping it in another arrow body never ran it. The
   diagnostic now invokes it directly with every referenced ref supplied and adds a
   positive control. New mounted Electron journeys
   (`tests/desktop/run-now-recovery-races.spec.ts`) hold successful *and* failed
   inspection/comparison replies through a direct blur, asserting body/owner focus is
   unchanged, the panel does not scroll and no later commit replays focus; a further
   case covers removal settlement and non-replay across remount.

## Fifth host/Review round (head 346a549d)

The focused Electron rerun passed the corrected journeys, and Review returned REWORK
with four P2 findings; each was reproduced through connected production code and
corrected in source:

1. **Shared settlement left stale recovery presentation.** `refresh()` filtered settled
   summaries but kept `state.entry`, `state.proof` and the phase, so a displayed
   accepted detail survived removal by the receipt's own cleanup path; held failures
   after removal left `phase=checking`; and a retry reply held past matching cleanup
   republished proof and invoked `onAccepted`. Reproduced with the production
   controller (`entry=true, proof=true, phase=accepted` after cleanup; `phase=checking`
   on held rejection; `callbacks=1, sharedFact=null` for the held retry). The controller
   now tracks its exact focused tuple, subscribes to the shared settlement record and
   immediately invalidates the matching entry, proof, action eligibility and pending
   phase; `refresh()` never keeps a settled detail; and read, comparison and retry
   outcomes are all fenced by exact settlement, resolving to the removal instead of a
   pending phase or a stale callback. Durable settlement after unmount and newer-request
   ownership are unchanged.
2. **Removal focus ignored the owner's position.** `state.removed` unconditionally
   focused discovery and revealed it, even after a deliberate move or direct blur while
   cleanup was pending. Focus and reveal now transfer only while the captured initiator
   still owns focus, or when its own focused control disappeared without later owner
   movement; the announcement is still consumed once and never replayed.
3. **The normal-cleanup journey read the obstructed journal.** It called the live-path
   reader after the obstruction made that path a directory (EISDIR). It now snapshots
   the genuine entry from the preserved byte-identical copy, asserts the fault's
   preserved bytes equal that snapshot, keeps the real persistence failure and Main
   latch assertions, restores only the obstruction, and compares the restored live
   bytes with the snapshot before the keyless reopen. A new default-discovered
   diagnostic (`apps/desktop/src/resident/run-now-custody-fault.test.ts`) covers the
   fault-helper and evidence-read ordering, including the EISDIR live read and the
   latched reads afterwards.
4. **The mounted focus journeys could not reach their prerequisites.** They now
   resolve the held exact inspection before any comparison or action, mount a real
   scrollable outer container with content taller than its viewport and assert both the
   outer offset and the panel's position, exercise a direct blur as well as a
   deliberate focus move, remount without an intervening tab click, and start a genuine
   connected parent Run now in an independent mounted panel before asserting that
   authoritative removal settles that operation and that a replacement write is still
   owned independently.

The P3 note was also corrected: current guidance names
`proactive.runNowRequests.legacyAck` and describes receiver-initiated retirement, with
the earlier top-level route marked as historical.

## Sixth Review round (head 77af0961)

Review at `77af0961` confirmed findings 1-3 and the API-documentation note as
corrected, and returned REWORK for two remaining P2 defects in the mounted regressions
plus a documentation count. Both were reproduced before correction:

1. **Parent-settlement journey inspected the wrong tuple.** The harness replaced the
   retained tuple with the writer's captured binding but only rerendered, so the
   recovery discovery effect never re-ran; `inspectAndResolve()` then clicked the old
   seeded control while the held read resolved the new tuple. Executing the production
   controller with that ordering reproduced `entries=[seed], phase=unavailable,
   entry=null`. Independently, resolving the original capture successfully let normal
   operation success clear ownership, so the assertion could not detect the earlier
   callback-loss defect. The journey now exposes the exact captured routine and control,
   explicitly refreshes discovery, awaits the captured binding, and inspects that exact
   entry. A new case drives a writer Run now that *already finished with an unknown
   reply* (no held completion can retire it) and asserts that recovery removal alone
   retires the retained operation before a replacement starts. A separate case keeps the
   held-completion/deferred-settlement variant, and remount/non-replay coverage remains.
   A controller-level regression models the same pending map and asserts that removal
   clears it while a mismatched tuple never does.
2. **Direct-blur coverage was ineffective.** The held read/compare cases only focused a
   foreign control and never blurred the still-mounted initiator; the removal cases
   blurred after `act()` had already unmounted the action control, so the active element
   was the body either way, and the blur assertion compared `body.textContent` with an
   empty string. The mounted cases now: focus the actual Inspect/Compare initiator and
   press Enter, assert it owns focus, blur it directly, assert `document.activeElement`
   *is* `document.body`, and then verify completion and later commits leave body focus,
   the outer scroll offset and the panel's bounding position unchanged. Removal is split
   into the two distinct behaviours — a deliberate move to a still-mounted owner control
   preserves focus/scroll, while the intentional removal of the initiating control (which
   unmounts when the action starts) restores discovery focus exactly once and is not
   replayed — with body identity asserted directly instead of via `textContent`.
3. **Documentation count.** The current Issue #119 prose now reports the actual
   **1,021** core/integration passes; historical counts stay attached to their own heads.

## Seventh host round (head afc7fdf8)

The focused Electron rerun of `tests/desktop/run-now-custody.spec.ts` failed two of six
journeys; both were reproduced and corrected in source and tests:

1. **Removal did not return focus to discovery** (`committed lost-ACK`, expected the
   discovery control to be focused after acknowledgement). Focus ownership was decided
   from a blur-event flag, so an initiator that React removed while still focused — with
   or without the blur Chromium dispatches on removal — was treated as a deliberate
   owner move. `captureFocus` now decides ownership from the DOM at commit time: an
   origin that is no longer connected had its own control intentionally taken away (so
   focus and reveal return to discovery once), while a connected-but-unfocused origin is
   a real owner blur and keeps the position. Two new modeled regressions cover
   removal-with-blur and removal-without-blur, and the existing deliberate-blur case
   still asserts no transfer.
2. **The guarded-release journey aborted on a journal read** with
   `ENOENT ... desktop-run-now-requests.json`. The spec helper threw that error straight
   through `expect.poll`, so a not-yet-written (or already removed) file failed the
   journey instead of being an intermediate state. `journal()` now reports absence as an
   empty journal so polling retries, while malformed content still throws as a genuine
   integrity failure. This matches how the other custody journeys poll the same file.

## Eighth Review round (head 10ebc2c1)

Review at `10ebc2c1` confirmed the mounted parent-settlement and direct-blur corrections
and returned REWORK for one substantiated P2 regression introduced by the previous focus
fix: removal-triggered blur stopped movement observation.

`captureFocus`'s blur handler called `source.dispose()`, which removes
`captureActionSource`'s document `focusin` listener without recording movement. Starting
acknowledgement/release clears proof and removes its focused action button, so Chromium
dispatches blur during that removal; the listener was already gone while cleanup stayed
pending. A subsequent deliberate owner move was therefore missed, and `finish()` accepted
the detached origin through `!origin.isConnected`, so the layout effect focused and
revealed discovery over the owner's chosen control. Executing the current production
capture and layout callbacks reproduced one focus transfer and one reveal for
removal-blur → detachment → owner focus → completion, while the no-removal-blur control
produced none.

The blur handler no longer disposes the source. Movement observation stays live until the
request is consumed or explicitly cancelled, and ownership is decided at commit time from
the DOM plus the recorded movement: a detached origin had its own control intentionally
taken away, so discovery may take focus **unless** the owner moved to another control in
the meantime; a still-connected but unfocused origin is a deliberate direct blur and keeps
the owner's position. The `removedFocus` fallback used when the detail vanishes without a
local action now captures ownership at that instant and applies the same rule, instead of
a bare boolean.

New default-discovered modeled regressions, all executing the production callbacks:

- removal-triggered blur → detachment → deliberate owner focus → completion keeps the
  owner control with no focus transfer and no reveal, and a later blur of that control
  does not replay the restoration;
- removal-triggered blur with no later owner movement still restores discovery exactly
  once (one-shot, never replayed);
- focused detail removed without a local action, followed by a deliberate owner move, is
  not overridden;
- the earlier removal-with-blur, removal-without-blur, direct-blur and held-completion
  cases continue to pass.

## Ninth host round (head aed95b49)

The complete isolated Electron suite failed three mounted cases in
`tests/desktop/routine-expired-races.spec.ts` (two late-conflict/late-unavailable
destination cases and the explicit routine-refresh failure case), each expecting
`Could not open saved destination. Refresh authoritative Engine state.` inside the
Routines region. The focused custody file passed 6/6.

Root cause was a pre-existing wiring defect, not the recovery controller: `RoutineCenter`
already accepts and renders `error` as its own alert (as `Inbox` and `TaskWorkspace` do),
but `ProactivePanel` never passed the shared `error` into it, while still rendering a
panel-level alert. On the Routines tab the refusal therefore existed only as the
panel-level paragraph outside the Routines region, so the region-scoped expectation could
never match. The panel now passes `error` to `RoutineCenter` and suppresses its own
duplicate alert while the Routines tab is shown, keeping exactly one alert per visible
surface. New default-discovered regressions
(`apps/renderer/src/features/routines/panel-alert-routing.test.ts`) assert the wiring in
both directions: the region receives the shared error, the panel does not duplicate it on
that tab, and `RoutineCenter` renders it as an alert. This changes no custody, settlement
or focus behavior.

## Bounds and failure semantics

| Item | Frozen value/behavior |
| --- | --- |
| Custody entries | At most 64 globally, one unresolved per routine |
| Custody file | 65,536 serialized UTF-8 bytes; version 1 only |
| Main custody envelope | 32,768 serialized UTF-8 bytes |
| Engine comparison envelope | 4,096 serialized UTF-8 bytes each direction |
| Engine comparison reads | At most 12 application/native-view reads + 1 handle lookup |
| Capture time | Main `capturedAt`; Engine reservation is later `scheduledAt` |
| Definite capture failure | `not_attempted`/`persisted:false` only from typed preflight before file/forward |
| Filesystem uncertainty | Preserve bytes, latch mutations closed until relaunch reread |
| Unknown acceptance | Keep tuple; no dependent send/replacement until ordered proof |
| Accepted cleanup failure | Retained accepted fact; local removal uncertain; no resend |
| Verified absence | Only explicit unchanged original retry or guarded release |

No raw OS/native/provider diagnostics or private paths cross the bridge. The file is
unencrypted private transport custody, not a queue, execution authority, permission
source or power-loss/exactly-once guarantee. Reading/releasing never approves,
resumes, cancels or undoes work.

## Tests and actual commands

New/extended default-discovered paths:

- `packages/contracts/src/run-now-requests.test.ts`: strict tuple/time/file/count,
  duplicate/overflow, both complete envelope limits, correlation/kind/tuple,
  dispositions, v1-v13 compatibility.
- `apps/desktop/src/resident/run-now-requests.test.ts`: real-disk lost-ACK recovery,
  recreation, independent routines, save/rename/read failure, malformed/truncated/
  unsupported/oversize data, capacity, changed reuse, latch and seal/drain.
- `apps/engine/src/run-now-order.test.ts` and
  `apps/engine/src/run-now-compare-service.test.ts`: receipt ordering after caller
  timeout, strict authorization before reads, real keyed control/occurrence/task
  integrity, wrong-source/revision/operation/corruption and historical/end/archive.
- `apps/engine/src/proactive-integration.test.ts` (new focused case): complete
  production private path read-count, zero commits/sends, original ACK/accounting
  and keyless reopen.
- `apps/renderer/src/features/routines/run-now-recovery.test.ts`,
  `RunNowRecovery.test.ts` and extended receipt tests: discovery/remount, accepted
  before cleanup, failure/uncertainty, conditional actions, stale-read fences,
  newer-receipt protection, exact settlement ownership and truthful static copy.
- `tests/desktop/run-now-custody.spec.ts` (new) and `run-receipt.spec.ts` (updated
  custody observer): authored genuine Electron committed-lost-ACK,
  captured-undelivered restart and current-revision-refusal/guarded-release
  journeys using the unchanged shared fixture. The lost-ACK journey now establishes
  the exact completed task/result before shutdown; the undelivered journey keeps
  keyless absence/inspection and then proves the original retry reaches one exact
  completed task under configured execution; both cleanup-failure journeys obstruct
  only the real acknowledgement persistence step and preserve the actual bytes.
- `tests/desktop/run-now-recovery-races.spec.ts` (new): mounted production panels with
  held inspection/comparison/action ports and a real scrollable outer container,
  asserting unchanged owner focus, unchanged outer offset and panel position, direct
  blur, no later focus replay for successful and failed completions, one-shot removal
  focus only while the initiator still owns it, remount without an intervening
  navigation, and settlement of a genuine connected parent operation in an independent
  mounted panel.
- `apps/desktop/src/resident/run-now-custody-fault.test.ts` (new): default-discovered
  coverage of the cleanup fault-helper and evidence-read ordering — preserved bytes
  equal the pre-obstruction journal, the live read fails with EISDIR while obstructed,
  the latch rejects every later read/action, and restoring only the obstruction makes
  the live bytes identical again for a fresh custody instance.
- `tests/desktop/run-now-legacy.ts` (new spec helper) with `routine-runs.spec.ts` and
  `routine-revision.spec.ts`: the legacy setup reply is retained and acknowledged
  through the guarded receiver method before any later intentional request.

Executed locally with the frozen preinstalled dependencies on Node 22.22.3:

- `pnpm typecheck` passed (all workspace packages and the Desktop spec project).
- `pnpm test` passed **1029 core/integration tests** and **24 script tests**, with
  one platform-only script skip.
- `pnpm build`, `pnpm smoke`, `pnpm bundle-check` and `pnpm run docs` passed.
- The focused Run now/custody suites passed **69/69** after the host-failure
  corrections, chained under `set -e`; the connected native comparison/accounting
  case passed separately.
  The [offline command record](offline-validation.json) also retains the supplied
  Electron failure identities and the correction list; those host results are
  historical and are not corrected-source Electron passes.

The [offline command record](offline-validation.json) binds current source, test
and documentation hashes to these process outcomes. Docker, Electron and actual
isolated display execution are unavailable in this Coding container and were not
attempted. The new Desktop specs are typechecked and
default-discovered but have not executed. Fresh dependency preparation, final exact
head/diff-bound full host gates, the COMPLETE OrbStack/Linux/Xvfb Electron suite and
fresh independent Review remain **pending_host/unrun**. No acceptance, performance,
power-loss or exactly-once claim is made.
