# Durable background task and lifecycle module

## P1-006B successor (#65, merged; production binding in D)

`createTaskLifecycleService(TaskModulePorts, options?)` is the new exported,
inert factory. It implements frozen `admission`, `history`, `delivery` and
`budget` ports, plus owner operations and legacy-shaped create/list/get/cancel.
Call `initialize` for atomic upgrade without progress and `reconcile` only after
GLOBAL policy-safe native configuration. Native progress/closure/shutdown remain
explicit; `dispose` clears deadline guards. D now binds this successor in production; the historical factory below remains
only for legacy migration fixtures.

The successor uses one four-slot manifest and native Session family records,
32-entry catalogs, permanent request/native/occurrence indexes, results and a
replayable journal. It leaves v1 migration evidence untouched, does not raise the
old constant and passes the real 101 sequential completion regression. Empty
reads create no private marker. Archive never frees live work or removes an
identity. Attention closure persists dispatch-stop and requires bounded terminal
proof (including descendants), with separate Action inspection before releasing
its slot; uncertainty remains uncertainty. New attempts use new IDs and retryOf.

Budget defaults/limits, persisted counters/attempt receipts, since-upgrade scope,
absolute deadlines, rollback quarantine and physical-send/tool execute synthetic
adapters follow the frozen contract. They are NOT yet installed on production
network/tool calls. `admissionCeiling` defaults empty for manual tasks; D supplies
fresh owner-confirmed exact authority. `attentionSafe` is mandatory to close
Action-capable work, otherwise closure refuses. Both are Engine-only factory
options; no DTO/port changes were made.

[Evidence and acceptance mapping](../../../../docs/evidence/p1-006b/README.md),
[ordered D integration checklist](../../../../docs/evidence/p1-006b/INTEGRATION.md).
The controlled renderer `TaskHistory.tsx` exports PagedTaskCenter/TaskResultView;
parent supplies paging, state, mutations, new-attempt confirmation and explicit
new-chat reference callbacks. No root mount is included.

Reproduce both old and new native/component regressions from the repository root:

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/tasks/*.test.ts apps/renderer/src/features/tasks/*.test.ts
```

## Historical production adapter (#55 / Track C)

Status: merged in PR #61 (Issue #56), connected to the existing Engine, private v6 IPC, TaskCenter and independent bounded Activity. See [integration evidence](../../../../docs/evidence/p1-005d/README.md). The handoff sequence below documents the integration contract.

`createBackgroundTaskService(ports)` owns one bounded Session `wivyn.tasks`
document on the existing Harness/SQLite. It creates a native ownerless, non-fork
Conversation for each public task, never inserts it in the user chat registry,
and writes the private conversation binding and index in one native transaction.
There is no scheduler, separate database, timer, daemon or model-write tool.

The public surface is `create`, conversation-bound `list/get/cancel`. The Engine
also gets startup `reconcile`, verified `observation`, and transaction-only `resolveNative` for binding
existing tool/Action permission checks to the originating user conversation.
`hasBackgroundTaskHistory` is the sticky fail-closed HTTP privacy check. Read it
before listening or enabling any native progress; a present empty document is
private too. Do not retire either document.

## Contract and lifecycle

- Caller retains public task UUID, origin conversation UUID and request UUID
  through unknown replies. Trimmed, nonempty content is immutable. Same task or
  origin/request identity with changed payload conflicts. Same retries are valid
  even at capacity. Unknown origin/task bindings never fall back to root.
- There are at most 64 lifetime records, with four queued/running/attention slots.
  Native Harness schedules up to those four independent task conversations;
  admission rejects a fifth rather than adding a new queue. Attention reserves
  a slot conservatively, including while an abort is awaiting confirmation.
- Content is at most 8,000 UTF-16 code units, answer 16,000, enabled tool names 32,
  opaque explicit permission identities 64 (256 code units each). Native task
  inspection is at most 512 records per task conversation. An overflowing scan
  fails closed rather than returning a partial status. These bounds are not a
  model token, total cost or native child-task execution budget.
- No expiry, deletion, eviction or automatic retention cleanup. A full registry
  rejects new identities without deleting in-flight or historical work. A future
  owner-reviewed retention design is needed before increasing these limits.
- `queued`: reservation has no native submission (including missing provider).
  `running`: native input is queued/placed, with no committed answer.
  `completed`: native input is `done`, bound user entry matches immutable content,
  and its same-conversation `pi.assistant` answer has `stopReason: stop`.
  Native `unanswered` produces `failed`; verified aborted generation plus owner
  cancellation produces `cancelled`. No provisional stream becomes an answer.
- A failed/aborted tool result can hide a partial effect and conservatively yields
  `needs_attention`. Startup detects unsafe `pi.tool` execute checkpoints before
  resuming. It durably marks native work for abort and freezes uncertain status.
  There is no automatic retry, reset or resume operation for an attention task.
  Owner investigation/resolution is a future private integration workflow.
- `cancelRequested` records intent before native abort. Ordinary cancellation
  awaits `Conversation.abort({background:true})`; readers remain available during
  that wait. Completed work stays completed. Unsafe in-flight effects stay
  `needs_attention` even after native abort; cancellation never promises rollback.
- Missing provider never enables global scheduling. Pending keyless cancellation
  durably abort-marks native tasks, remains requested, and confirms on configured
  restart. A keyless reservation with no submission cancels immediately.
- Switching chats or detaching UI has no effect on native execution. Full Engine
  exit stops execution; configured reopen reuses the same identity and committed
  results. Provider requests can repeat after interruption; no exactly-once claim.

## Mandatory Track D integration order

1. Keep the existing single Engine lock, storage and Harness. Install existing
   reviewed extensions before open. Do not instantiate this service for HTTP.
   Before HTTP recovery/listening, reject `hasBackgroundTaskHistory(harness)`;
   include the same sticky check for supplied Agents and dynamic HTTP requests.
   Serialize first-task creation with the existing HTTP privacy/admission queue.
2. Open Harness paused. Validate/configure **all ordinary conversation handles**
   without submitting or awaiting idle. Bind all current tool policy stores and
   install invocation gates before task recovery. `submit`, `abort` and idle waits
   all enable **global** scheduling in pinned Pi Durable 1.2.0.
3. Bind exactly one service to that Harness. `registered(tx, uuid)` must verify
   the private owner and the public user-chat registry, excluding hidden/forked/
   task-owned identities. It is a transaction-only read; no nested commits.
4. Implement `configuration(tx, origin, ceiling)` with current configured Agent
   tools, exact extensions, model and Engine-only permissions. `null` means no
   provider. Omitted tools/extensions, blanket defaults and non-null cwd reject.
   For new tasks ceiling is null; otherwise return only current permissions that
   fit the immutable ceiling. Snapshot permission identities must distinguish
   workspace identity, MCP server/tool identity and capability configuration,
   not merely the generic bridge tool name. Credentials never belong in them.
5. Keep execution-time checks at **every effect/dispatch boundary**. Use
   `resolveNative(tx, nativeId)` to identify a task (null means ordinary/non-task),
   intersect its stored permission ceiling with current origin grants, and reject
   unknown/cancel-requested/attention tasks. The factory cannot infer the meaning
   of opaque Engine policy IDs. Reconfiguring a handle alone cannot revoke a
   prepared historical tool phase's capabilities. Tool implementations must still
   enforce workspace restrictions, MCP replay restrictions and exact owner Action
   approval. Never register the hidden conversation as a user chat to bypass an
   existing Action provenance check; add an explicit verified task provenance path.
6. Await `service.reconcile()` **once** before any progress operation elsewhere.
   It verifies all bindings/configurations, quarantines unsafe checkpoints using
   native `abortTask` marks (which do not resume scheduling in 1.2.0), then enables
   configured work via native submit/resume/abort. On startup error close Harness
   and retain storage/lock policy; never continue partially initialized.
7. Resume/reconcile normal user submissions. Exclude hidden history from normal
   enumeration, automatic-memory provenance and HTTP. Activity task projection is
   D's responsibility and must keep public task IDs distinct from native Task IDs.
8. Export the pure contracts through the shared entrypoint and replace temporary
   relative source imports in module consumers. Add explicit module test globs;
   `cold-process.ts` is a synthetic fixture excluded from production entrypoints.
   Define strict private IPC envelopes, fixed errors and response-size budgets.
   Task lists contain bounded full content/answers; project/page summaries if the
   existing worker envelope cannot carry that worst-case budget.
9. Mount the controlled `TaskCenter` with a conversation-keyed lifetime. Parent
   retains create IDs and normalized payload across unknown replies, validates
   DTOs, owns pending/error state and refreshes authoritative results. Map unknown
   runtime errors to `runtime_unavailable`; never forward raw errors or native IDs.
   The component uses inherited desktop typography/colors, native labels/buttons,
   wrapping text and no motion. It has no transport, timer or localStorage.
10. Run new mounted Electron scenarios in `pnpm e2e:isolated`. Module component
    tests are static React/callback checks, not mounted desktop acceptance.

Run isolated tests from repository root:

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/tasks/*.test.ts apps/renderer/src/features/tasks/*.test.ts
```

See [evidence](../../../../docs/evidence/p1-005c/README.md) for actual verification,
acceptance mapping and the distinction between native subprocess recovery and
Engine ownership-lock reclamation.


Track D correctness fixes: reconcile with no task-history document initializes without creating one; existing empty documents remain sticky private. `resolveNative` refreshes/mutates the actual transaction row and rechecks current configuration. The Engine commits an attention/refusal before denying dispatch. A committed native tool receipt carrying an `isError` transcript result is also conservative attention, including MCP timeout/unavailable responses. Verified observation returns a handle only to Engine code; Renderer receives a public task Activity stream UUID. Shared contracts now import from the compiled package.


The historical adapter remains unchanged in behavior pending D's production
replacement. Native finality/inspection helpers are shared with the successor;
`hasBackgroundTaskHistory` validates both legacy and successor sticky markers.
Do not use both factories as concurrent writers after migration. Read the
[frozen contract](../../../../docs/P1-006-CONTRACT.md) and the successor handoff
above before integrating; the historical capacity statements describe only the
old factory, not the new storage module.


## D production successor binding (#67)

The production Engine now uses only `createTaskLifecycleService`; the legacy factory remains a migration fixture, never a concurrent writer. `initialize` upgrades before progress; `recover` retries stable committed starts without creating replacement IDs. A verifyAndBind/native admission are one transaction. Configuration validation happens before native table writes, preserving pinned 1.2.0 no-read-after-write semantics. Optional reviewed manual admission resolves exact ceilings in that transaction after idempotency lookup; its public review digest participates in immutable definition comparison. The nullable defaulted reviewDigest field accepts pre-integration records without treating them as reviewed. Identical legacy v6 retries return the unchanged existing task without replacing its review/ceiling. Providerless new admissions retain the exact existing ceiling for later provider recovery.

Actual injected provider fetches, including internal retries, reserve persisted model attempts immediately before sending. Final guarded execute reserves with actual native ToolTask ID and args hash; current grants/status/deadline remain live checks. Related pending/approved/executing/uncertain Actions in the verified native scope block owner attention closure; no callback can approve or replay them. The Engine wake provides deadline checks and stable starts; close disposes guards before Harness shutdown. Default test discovery includes this module and real A+B/production/101-completion regressions. [Evidence](../../../../docs/evidence/p1-006d/README.md).


PR #72: `schedulingReady` means all startup scopes have been safely reconciled,
not that any old scope has runnable authority. Known per-task policy failures
remain frozen/abort-marked; subsequent safe admissions/recover and Inbox delivery
remain available. Process lifecycle checks at production implementation/fetch
boundaries follow asynchronous budget commits and retain conservative charges.

## Issue #97: exact-detail owner closure and separate continuation

The Renderer now reaches the existing closure/admission operations directly from
an independent saved Inbox task detail, without finding a history row. Engine
lifecycle semantics are unchanged: closure stops dispatch, requires bounded native
stopped proof and resolved related Actions, retains reason/uncertainty/archive and
all original identities, records one convergent timestamp and releases only that
slot. New-attempt review uses current authority, fresh task/request IDs, original
origin and `retryOf`; it never resumes old uncertain execution.

Native regressions now retain an unrelated occupied task through closure, compare
historical evidence and repeated timestamps, and inspect saved linkage across
reopen. Production private-service regressions exercise real Action refusal,
occupied capacity, wrong-binding rejection and Renderer read-only reconciliation
when a real committed closure's reply is lost in a test adapter. No Engine runtime,
private protocol, storage or safety-policy change is required. [Authored coverage
and local execution limits](../../../../docs/evidence/issue-97/README.md) distinguish
these unexecuted dependency-backed tests from the available pure controller checks.


The connected Action regression also validates the shared strict private request
schema before delegation: reconciliation after panel remount must send only the
conversation/task binding to task_detail, while explicit closure retry keeps its
original request UUID. Genuine refusal retains occupancy until authorized Action
denial and Engine stopped proof; a lost successful ACK still reconciles by reading.
The [strict-binding correction record](../../../../docs/evidence/issue-97/README.md#strict-reconciliation-binding-and-supplied-101102-validation)
separates current local controller execution from this unexecuted updated native test.


The attention lifecycle regression observes the unrelated held task's configured
recovery request before measuring no-replay behavior. It checks exact request
counts independently for the uncertain original, unrelated task and admitted but
unstarted new attempt, and samples the keyless baseline only after full configured
Harness shutdown. Closure still releases exactly its slot while preserving
unrelated occupancy and all original evidence. The [recovery observation record](../../../../docs/evidence/issue-97/README.md#configured-recovery-observation-and-keyless-reopen-baseline)
documents the supplied failed native assertion and locally unavailable corrected
native execution; it grants no runtime or stopped-proof change.

## Read-only reviewed-admission comparison (Issue #99)

`compare` shares the lifecycle admission queue but calls only keyed native
snapshots and conversation lookup. It checks source registration, both permanent
public indexes, record/native binding/reverse index, fixed catalog positions,
manual provenance, exact normalized instructions/budget/retryOf and the persisted
ordered public capability-review digest. It never calls `refresh`, `start`,
`publish`, allowance reservation, scheduling or current discovery. Missing proof
cannot match; missing required records/indexes fail closed. The conservative
bound is 14 application document/view snapshot reads and two native handle lookups
including production source validation; no catalog traversal or new manifest is
needed. Disposable `viewState` mounts validate matching native IDs and absent
owner/parent metadata for both source and hidden task, without traversing entries.
Pi 1.2.0 omits these optional fields on ordinary views; undefined and explicit null
represent absence. Present ownership/fork metadata, including malformed falsy
values, is denied. Missing conversation metadata or an ID mismatch cannot prove
ordinary provenance. An active manifest reference prevents absent success even
when public indexes and the task record are missing. Legacy/null proof remains readable by older clients but cannot prove a reviewed confirmation.
See [v12](../../../../docs/CONTRACTS.md#private-task-confirmation-custody-v12-issue-99)
and [coverage/execution limits](../../../../docs/evidence/issue-99/README.md).

Issue #101 adds shared Renderer configuration before manual/new-attempt review.
The Engine remains unchanged: exact public UUID/label pairs resolve only at new
admission, ordered review comparison recognizes existing immutable admission,
and physical provider/tool gates enforce chosen bounds and persisted consumption.
New connected production tests configure workspace-only versus omitted Web,
empty ceilings, nondefault request/tool exhaustion and exact deadline refusal,
then compare accounting across reopen and same-identity retry. Existing dispatch,
conservative reservation, stopped-proof, Action and unsafe-replay assertions remain.
[The acceptance map](../../../../docs/evidence/issue-101/README.md) distinguishes
authored native/Electron regressions from locally executed dependency-free checks.


The Issue #101 omitted-capability regression distinguishes native unavailable-name
refusal from failed or uncertain tool execution. A model can commit its answer
after the native `not available` response without creating a ToolTask or consuming
a guarded implementation allowance. Shared `refreshTask` retains that completed
answer; genuine failed/aborted ToolTasks and committed error results keep their
existing attention semantics. A new native service regression checks zero effects
and ToolTasks plus completed projection through reopen, while the connected
production test verifies omitted schemas, the exact refusal and physical accounting.
See the [supplied failure and revised coverage](../../../../docs/evidence/issue-101/README.md#supplied-native-failure-and-unavailable-tool-regression-correction).
