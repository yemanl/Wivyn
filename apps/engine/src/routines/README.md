# Routines module — P1-006A / Issue #64

Independent module on merged Stage 0 PR #68 (`f51d7d3`). Normative semantics and
ports: [frozen contract](../../../../docs/P1-006-CONTRACT.md). D now binds this module in production; see the integration section below.

`createRoutineService(RoutineModulePorts, { now? })` exports owner-only `propose`,
`confirm`, `pause`, `resume`, `end`, `runNow`, read-only proposal discovery/detail,
Routine/Occurrence pages, explicit `reconcile(UTC milliseconds)` and transaction-only
`verifyAndBind`. Factory construction creates no timers, documents or progress.
The optional clock defaults to wall UTC and is injected in deterministic fixtures.
D owns bounded timer/wake/slot-release hints and invokes reconcile; a timer is
never a source of truth. The module neither submits nor configures native tasks.

## Native storage and admission

The single existing Harness owns Session manifest `wivyn.routines` and family
`wivyn.routines.record`. The family uses JSON strings with strict, validated
per-key schemas (not raw SQL or a second database):

- `proposal/<UUID>`: exact immutable preview, Engine ceiling, input hash,
  disposition and original confirmation result. Fifteen-minute expiry is not
  refreshed by reads or same-input retries. Replacing/editing supersedes pending
  proposals; confirmed results remain addressable after expiry.
- `routine/<UUID>`: current revision/definition, original preview and ceiling,
  monotone progress floor, at most one unresolved occurrence and catalog count.
- `occurrence/<UUID>`: full domain key, deterministic occurrence/task/request IDs,
  frozen instruction/schedule/ceiling/budget/hash, evaluated-at/retry count and
  missed-range first/last/count. Public DTOs omit private identity material.
- `control/<request UUID>`: immutable operation/input hash and original reply for
  pause/resume/end/run-now retries. Reusing a request for another operation or
  Routine conflicts. Confirmation uses the proposal UUID plus digest/revision;
  the frozen confirmation DTO has no separate request UUID.
- `catalog/<filter>/<page>`: append-only pages of at most 32 UUIDs for routines,
  proposals and each Routine's occurrences. Reads scan at most 32 entries and
  can return an empty filtered page with `next`.
- `events/<page>`: fixed pages of at most 32 immutable durable facts with stable UUIDs,
  monotone sequence and manifest high-water; source reads visit at most 32 events across at most two directly keyed pages.
  No listener is needed and no events retire. C persists its consumed-through.

A private write and the sticky manifest share one native commit inside
`ports.coordinate`. Read absence never creates a document. Present empty or
corrupt manifests remain private/fail closed through `hasRoutineHistory(harness)`.
D must include this check in existing HTTP startup/dynamic/first-write policy;
this module does not change that policy's production wiring.

A scheduled decision reserves all IDs, frozen payload, catalog membership,
watermark and events atomically. A then reconciles B by occurrence UUID before
retrying the identical admission, including after grace. B **must** call
`verifyAndBind(tx, input)` in the same native transaction as its identity indexes,
active-slot reservation and hidden Conversation creation. This callback performs
no nested commit, network call or native progress. Owner controls/edit and B's
callback serialize at the native commit. Already-admitted content is immutable;
B/D still enforce current permission intersection at every actual dispatch.
Do not return a successful B reservation without that callback.

`ports.ceiling(tx, preview)` is a trusted Engine policy resolver. It MUST validate
registered ordinary private owner origin (exclude HTTP/unknown/hidden/fork),
resolve public capability UUIDs to exact service/tool/config identities and return
only the selected currently valid ceiling. New proposal resolution receives a
zero digest; Engine subsequently computes the digest including the ceiling and
expiry. Confirmation/admission re-resolve the preview and require every original
identity to remain current, then retain ONLY the original ceiling. Later-added
permissions are never copied. Reject changed/revoked identity with policy_denied;
provider/connection availability belongs to B's frozen admission port. There is
no Connect/reconnect/enable API in this module. Memory/Skills/routine tools are
refused in ceilings; D/B must also exclude nested capabilities at dispatch.

## Time, capacity and recovery

Pinned Temporal 0.5.1 / host ICU calculates local dates and earlier fold instants.
Gaps produce missed `dst_gap`; their later disambiguation timestamp is only a
progress marker, never an execution time. Future preview skips gaps. Long sleeps
use arithmetic daily/weekday counts and bounded boundary-date work, producing at
most an older missed aggregate and a latest candidate per wake, never daily rows
or tasks. An aggregate excludes the latest candidate in both count and last key.
Older gaps within a coalesced missed range are included in its missed count.

Grace includes exactly 60 minutes. A blocked candidate keeps its identity, retries
at most every 30 seconds / 121 evaluations, and becomes missed after grace. One
unresolved occurrence per Routine; B atomically enforces four global task slots,
including attention. A examines at most 64 live Routine IDs in rotating order.
Pause/end/edit cancels pending reservations; admitted tasks are separately owned
by B and remain tracked even after plan end. Paused intervals are skipped on
resume. Run-now works for active/paused confirmed plans, uses a durable control ID,
does not resume or consume the scheduled slot, and requires D's explicit wake.
A scheduled once ends after settlement/miss, including a once skipped while paused.

An admission ACK can be lost after B's commit: A's admitted marker was in that
same transaction, and the next reconciliation finds B's same task. Missing B
mapping for an admitted occurrence is corruption, never a replacement task.
Native task effects/provider calls are **not** promised exactly once. These tests
use graceful Harness close/reopen and transaction fault injection, not SIGKILL,
power loss or ownership-lock reclamation.

## Paging and delivery

Cursors contain format/store/filter, membership high-water, position and original
15-minute expiry; HMAC-SHA256 uses a durable random manifest secret. Tampering,
filter switches, out-of-range positions and expired cursors reject. Mutable
status/expiry fields are current, not a point-in-time snapshot. Appended membership
appears in a fresh traversal. Follow `next` even on an empty page; refresh from
page one after mutation. No full-history sort/scan occurs.

`events({ source: 'routines', after, limit })` implements A's part of
`DeliverySourcePort`: exclusive sequence, ascending facts, last included through,
unchanged through on empty, limit 1..32. Facts target `routine_proposal` or
`routine`; they never invent task results or approvals. D composes this with B's
task/result reads and routes the source discriminator. Event IDs include entity,
transition and committed sequence; rollback/repeated owner requests append no
second fact. History/catalog/events grow on disk; no retention or RSS guarantee.

## Proposal tool and Renderer

`createRoutineExtension(Pick<RoutineService, 'propose'>, originResolver)` installs
only `propose_routine`. The trusted resolver checks the actual native conversation
on EVERY invocation; never accept a public origin from model arguments. IDs are
derived from verified origin/native ToolTask, so safe native execute recovery
returns the same pending preview, without renewing expiry. The extension has no
confirm/resume/control/Connect/authorization tool. Install only for ordinary
private chats, never task or extraction agents. D owns production registration.

Controlled `RoutineCenter` and `RoutineEditor` live in renderer features/routines.
Their [README](../../../renderer/src/features/routines/README.md) describes parent
ownership, accessibility and transport seams. These are unmounted components.

## Verification and Integrator checklist

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/routines/*.test.ts apps/renderer/src/features/routines/*.test.ts
```

D must: add these globs to default test discovery; install the proposal extension
before Harness open; validate privacy before any recovery/progress; compose B
and A through closures and the frozen authority callback; provide the current
origin/capability resolver and existing HTTP coordinator; wake after confirm,
control/run-now, B slot release, startup and process resume; seal wake sources
before Quit; compose C durable source reads; register validated owner-only v7
IPC; mount controlled components and preserve request IDs/payloads through
uncertain replies; refresh pages after mutation; prove actual dispatch revocation,
first-write HTTP races and full new Electron journeys. Do not ship the test B
adapter. Production integration/global documentation remain D's responsibility.

Actual command logs, acceptance mapping and limitations:
[track evidence](../../../../docs/evidence/p1-006a/README.md).


## D production binding (#67)

Production `agent.ts` now imports this service on the existing Harness. B reserve calls `verifyAndBind` inside the native admission transaction; commit precedes safe start. The shared first-private-write coordinator protects proposal/settings/task writes from unauthenticated HTTP races. The Engine wake supplies real elapsed UTC instants, deadlines and capacity recovery; module date/DST/watermark logic is unchanged. Exact capability UUID/label mappings come from current Engine permissions and freeze fingerprints in each reviewed revision. HTTP/hidden/reference/unknown origins cannot invoke the private proposal tool.

The mounted Electron panel composes existing controlled components and can revise a pending or confirmed definition through a fresh preview. All routine/component suites are in default `pnpm test`. [Real A+B and Electron evidence](../../../../docs/evidence/p1-006d/README.md) supersedes the standalone-only activation status above.

## Active-only history (Issue #93)

`routinesFiltered({activeOnly?, cursor?, limit?})` shares the existing `page`
scanner and reads physical `catalog/routines/<page>` entries, returning only
current `status === 'active'` rows when requested. It examines at most `limit`
positions (default 16, maximum 32) and never scans ahead to fill matches. Empty
continuation pages are valid. Status changes behind a cursor and new membership
may require an explicit first-page refresh; active does not promise dispatch.

The new signed cursor is version 2 / store `routines-filtered`, with a distinct
filter identity, activeOnly, membership high-water, position and original
15-minute expiry. It reuses the native manifest signing key, binding the store
without adding state. Changed filters, cross-store signatures, expired/tampered
cursors and legacy/new misuse reject. Legacy version-1 routine/proposal/occurrence
cursors and physical catalog paths retain their behavior. Empty reads create no
document or privacy marker; corruption remains preserved/unavailable.

Default native tests create over 64 retained routines through real exact
proposal/confirm/control operations, instrument row/catalog reads, and cover
current lifecycle, high-water, reopen and cursor compatibility. Production
message-port and actual-window journeys are mapped in
[Issue #93 evidence](../../../../docs/evidence/issue-93/README.md).


Without a native manifest/signing key, filtered reads reject every supplied cursor
with `cursor_invalid`; cursorless reads still return an empty marker-free page.
No empty-key cursor is accepted across fresh stores, and legacy readers retain
their existing behavior. Native and production private-service regressions use
correctly shaped empty-key HMAC tokens against two fresh stores and assert zero
commits and no routine manifest.

## Saved occurrence task inspection (Issue #107)

The Renderer now opens the occurrence's saved public task UUID using its
validated routine's immutable source conversation. Historical revisions remain
inspectable after later plan changes; no Engine lookup/index, admission,
scheduling or settled-state semantics change. The connected production native
regression covers scheduled/run-now admission, exact task/request/result and
routine/occurrence association, revision change, first-page/archive exclusion,
wrong-binding rejection and graceful keyless reopen without additional terminal
provider sends. [Feature evidence](../../../../docs/evidence/issue-107/README.md)
separates those executed checks from pending actual Electron/independent Review.

## Confirmed-routine capability repair (Issue #109)

The Renderer can now explicitly remove unavailable saved UUID/label pairs before
submitting a narrowed or empty fresh preview through the existing service. Engine
exact-pair/current-authority resolution, immutable proposal/digest/expiry, original
origin/expected revision and separate confirmation remain unchanged. Confirmation
activates a modified paused routine. Already-admitted tasks keep original bindings,
content, ceilings, limits, consumption and deadlines; current dispatch revocation
still applies and later grants cannot widen them.

Three connected `routine repair` regressions in
[proactive-integration.test.ts](../proactive-integration.test.ts) use real
Harness/SQLite/current authority and the production repair controller. They cover
selected native workspace execution, omitted/empty refusal, physical sends,
allowance/result identity across keyless reopen, stale pair/revision/confirmation
refusal and actual admitted routine-row immutability before later revoked dispatch.
No Engine product policy or persistence changes. The
[feature evidence](../../../../docs/evidence/issue-109/README.md) distinguishes
executed offline native checks from pending actual Electron/final Review.


The due-confirmation regression repairs a paused one-time routine to an instant
already within grace and confirms through production private dispatch. Without
Run now it observes one scheduled native task, the repaired revision/allowance,
one physical send, and the same authoritative result after keyless reopen. This
preserves existing scheduler behavior and supports the Renderer disclosure that
confirmation may enable eligible due work immediately.

## Expired first-time review recovery (Issue #111)

The Renderer now explicitly copies an exact expired first-time preview after fresh
proposal and absent-routine reads. Engine behavior is unchanged: same-ID proposal
retry returns its immutable original, expired confirmation refuses, and a fresh
UUID at expected revision zero resolves current authority and creates a new
15-minute preview. Concurrent confirmed-routine creation conflicts; only separate
exact confirmation activates scheduling. No automatic renewal or permission repair.

New deterministic native tests exercise the exact deadline, read-only original
inspection/discovery exclusion, immutable retry, replacement digest/deadline,
authority refusal, concurrent revision conflict and graceful reopen. The connected
production test uses a spec-owned stopped-Engine Harness setup, then production
Inbox reauthorization, Renderer recovery controllers, native confirmation/Run now
and real committed task/result identity across keyless reopen with no terminal
redispatch. [Actual checks and pending host evidence](../../../../docs/evidence/issue-111/README.md)
separate native passes from unrun actual Electron and independent Review.

## Exact owner-entered allowance (Issue #113)

Renderer review now validates retained raw allowance text before creating a fresh
proposal; numeric Engine validation and enforcement remain unchanged. Four new
connected `routine raw` regressions use the production repair controller, real
proposal/separate confirmation/occurrence admission and Harness/SQLite to prove
physical request exhaustion, zero-tool refusal, actual tool exhaustion and an
original 1001 ms deadline with zero expired dispatch. Later confirmed allowance
changes and keyless reopen preserve the earlier task's accounting and deadline.
Existing successful repair and expired-review native tests now enter distinct
owner limits and retain their committed result identities across reopen.
[Evidence and host limits](../../../../docs/evidence/issue-113/README.md) distinguish
executed native tests from pending_host/unrun actual Electron and independent Review.

## Direct occurrence status (Issue #115)

`occurrence(input)` serializes a read of only the directly keyed routine and
occurrence records after the production `registeredRead` provenance callback.
It requires exact source/association/key integrity, permits historical revisions,
and returns public conversation attribution with the saved occurrence. It does
not read catalogs, create manifests/documents, reconcile or invoke B. Native tests
instrument the complete production authorization/read path and prove zero commits,
marker-free absence, frozen-source corruption refusal, a genuine 33rd occurrence,
original mutation retry and keyless task/result recovery. The
[v13 contract](../../../../docs/CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115)
sets 8 reads plus 1 handle lookup; [feature evidence](../../../../docs/evidence/issue-115/README.md)
separates offline native execution from pending Electron/Review.

## Confirmed-revision retained-draft recovery (Issue #117)

The Renderer now inspects the existing exact routine read and explicitly adopts
one newer non-ended revision after a definite proposal conflict, preserving its
edited definition and raw allowance. Engine product behavior is unchanged. Existing
optimistic revision/current authority checks still refuse another lifecycle change
before proposal or exact confirmation; ended plans cannot be revived. No new
operation or storage state is needed.

Two connected production-controller/Harness/SQLite tests in the existing proactive
integration suite cover Pause conflict, read-only exact inspection, retained invalid
text, explicit adoption, fresh preview, separate confirmation, actual selected
workspace execution and keyless identity/accounting recovery. Earlier admitted
work remains unchanged; existing repair/raw-budget tests retain omitted/later-grant,
revocation, native binding, physical-send/tool/deadline coverage. [Actual offline
checks and pending Electron/Review evidence](../../../../docs/evidence/issue-117/README.md)
separate Coding readiness from acceptance.

## Run now custody comparison (Issue #119)

`compareRunNow(input)` is an additive private read over the existing native
control/occurrence records and B task identities/record/binding. It requires current
ordinary source authorization, exact `control/<requestId>` operation hash, derived
occurrence/revision/kind/reserved acknowledgement and frozen provenance. Present
occurrence/task evidence without its required proof, changed operation reuse,
wrong source/revision, malformed rows or contradictory task associations fail
closed. Only an absent task manifest proves no stale active slot; any present
document is validated, so a null or malformed manifest is corrupt evidence rather
than absence. A later revision, pause/end or archive does not invalidate an
otherwise authorized historical accepted read.

The path performs no catalog scan, task refresh, commit, marker/document creation,
wake, admission or dispatch. It is bounded to 12 application/native-view reads plus
one native handle lookup. Worker v14 dispatch and receipt-time ordering live beside
this module; the strict envelope is 4,096 bytes. Main owns the separate custody file,
conditional retry/acknowledgement/release and capture time. See the
[v14 contract](../../../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119)
and [evidence](../../../../docs/evidence/issue-119/README.md).
