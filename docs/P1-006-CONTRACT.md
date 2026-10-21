# P1-006 frozen parallel contract

Stage 0 #63 for [parent #62](https://github.com/Yeman-sker/Wivyn/issues/62).
Stage 0/A/B/C are merged; normative for A #64, B #65, C #66 and D #67. No production activation is part of Stage 0. Decision:
[ADR-0007](DECISIONS/0007-proactive-task-delivery.md). Reproducible capability proof:
[evidence](evidence/p1-006-stage0/README.md).

## Authority, identities and boundaries

One Engine, one Harness, one SQLite, one exclusive owner lock. Only Engine uses
native IDs/Tx or writes SQLite. All public IDs are UUIDs. Native conversation,
entry, task IDs, permission fingerprints, credentials and filesystem identities
never cross Renderer DTOs. Engine ceilings retain at most 32 tool names (128
UTF-16 units each) and 64 exact permission identities (256 units each), unique
and validated at admission/dispatch; defaults never widen them. Public capability selection UUIDs/labels map to an
Engine-owned exact authority snapshot; labels do not grant authority.

`Routine` is a public long-lived identity plus strictly increasing safe integer
revision. A revision freezes originating registered user conversation, normalized
instruction, schedule/zone, budget and Engine ceiling. `RoutineProposal` is an
immutable pending exact preview with proposal UUID, target routine UUID, expected
revision (0 for new), SHA-256 canonical payload/ceiling digest and expiry. Engine
creates proposal and expiry, never trusts a renderer/model supplied expiry/digest.
Public view omits private fingerprints; digest covers them nonetheless. Expiry is
15 minutes from proposal persistence, valid only while now < expiresAt. One
pending proposal per Routine; at most 64 non-ended routines and 64 pending
proposals, no automatic eviction. Pending proposals are private writes too.

`routine_proposal_page` is the read-only discovery route for all currently pending,
unexpired proposals in the private Session (not merely the selected chat). It
returns `proposals`, a page of RoutineProposalSummary: proposalId/routineId,
conversationId, title, expectedRevision and expiresAt, without instruction,
capability list or digest. A window with no retained payload starts here; Inbox
may instead supply a `routine_proposal` target containing the proposalId.
`routine_proposal_get({proposalId})` returns `proposal_view` with the exact original
RoutineProposal and a separate current state: pending, confirmed, superseded or
expired. `ProactiveClient.pendingProposals`/`proposal` and Engine-only
`RoutineProposalReadPort` expose the same discovery/lookup seam. No original
renderer input, retry of routine_propose or selected conversation is required.
Unknown/unauthorized IDs return not_found (Engine port null).

These reads never recreate a proposal, refresh expiry/digest, confirm/enable a
Routine or create a private marker. Confirmed/superseded dispositions take
precedence over clock-derived expiry; otherwise now >= expiresAt yields expired.
The original preview stays immutable/addressable after expiry or replacement;
retained family records/catalog identities grow with history, not the live
pending cap. Discovery uses the same authenticated membership high-water cursor
as other pages, with current pending/expiry filtering and bounded scanning;
expired or concurrently confirmed entries can produce empty pages with next.
The original 64 pending limit counts only current pending/unexpired entries.
Routine edits supersede the previous pending proposal in the proposal write
commit; read-only expiry requires no cleanup write. First proposal persistence
and its sticky marker are atomic under the private coordinator.

The owner sees instruction, originating chat, precise time/zone, DST/missed-run
rules, selected capabilities, request/tool limits and duration. Only validated
private owner IPC confirms. A model may suggest a proposal, never confirm,
activate, resume or widen authority. Any definition/permission change requires a
new proposal and confirmation at the current revision. Confirmation is one native
commit comparing revision, expiry, digest and current grants. Same confirmation
UUID/digest converges to the original result even after expiry; changed content
conflicts. Each successful change creates a new revision; safe-integer overflow
fails conflict. Ended routines cannot resume; a new routine needs a new identity.

`Occurrence` identifies one scheduled slot of one revision, or one explicit
run-now request. A persists deterministic UUIDs (SHA-256 domain-separated key,
UUID version/variant bits set) for occurrence, task and task request, retaining
full key and payload hash to detect collisions. Scheduled key is
`routineId/revision/local-date/local-HH:mm/earlier` (once: normalized UTC instant).
Run-now key is `routineId/revision/requestId`. A retry must reuse all identities.
The hidden Task remains the existing ownerless native Conversation, disjoint
from user chats/forks; background output never enters automatic-memory evidence.

## Calendar and wake reconciliation

V1 supports once, daily and weekly sorted unique ISO weekday sets (Monday=1).
Daily/weekly wall time is minute precision HH:mm; each carries an explicit valid
IANA zone (UTC allowed, numeric offsets rejected). Once stores an absolute UTC
instant plus the display zone chosen in the preview. Dates use pinned Temporal
0.5.1 and host ICU; persist computed UTC slot with the revision and local key.
Do not reinterpret a reserved slot after a tzdata update; future unreserved slots
use the host rules and expose their next preview. No timezone auto-follow.

DST gap: no shifted execution; record a `dst_gap` missed aggregate for the absent
wall slot. Fold: the earlier UTC instant only. The second occurrence of the wall
time is never a second slot. Lord Howe's non-hour transition is included in the
fixtures; invalid zones fail input validation.

For every revision persist processed-through instant/local key and one unresolved
occurrence at most. Wake uses max(previous processed-through, observed wall clock)
for progress; rollback never lowers the watermark or repeats a key. A forward
jump/sleep/Quit is missed-run reconciliation, not simulated execution. No work
runs while process is stopped or machine asleep. A wake computes the latest due
slot after the watermark, coalesces all older due slots into one missed range
(first/last local keys plus count), and advances the watermark atomically with
its decision. Count overflow fails closed, never wraps. Traverse by local dates
and bounded calendar arithmetic, not one durable row/task per missed day.

Only the latest slot with 0 <= now - scheduledAt <= 3,600,000 ms may be admitted;
exactly 60 minutes is eligible, 60 minutes + 1 ms is missed. A one-time plan
beyond grace is terminal missed, never postponed to tomorrow. Gap slots record
missed even if no real instant exists. After a scheduled once settles or expires,
Routine ends; run-now does not consume its scheduled slot.

At most one unresolved occurrence per Routine and four global task slots.
Attention occupies a slot until verified closure. A wake examines at most 64
routines in persisted round-robin order (rotating starting key after every pass).
No free slot means one `blocked/capacity` occurrence, no Task/native submission,
no backlog queue. A retries that SAME latest candidate on wake/slot-release no
more often than every 30 seconds, at most 121 evaluations including the initial
one during the 60-minute grace; an earlier candidate remains the sole unresolved
instance and newer slots are coalesced missed until it resolves. At grace expiry
it becomes missed and releases only A's reservation. B's admitted task has its
own persisted execution deadline. Capacity is rechecked atomically by B.

Provider unavailable, MCP disconnected, or current authority insufficient means
blocked with the fixed reason, with the same grace/retry bounds. No enable,
Connect, reconnect or permission restoration occurs automatically. Explicit owner
pause/end cancels any not-yet-admitted occurrence as missed/paused. Resume skips
the paused interval, sets a new activation floor of now and schedules strictly
future slots; it never backfills paused dates. Pause/resume/end increments the
Routine revision, retaining the same definition/ceiling, and requires expected
revision plus durable request UUID. Repeated control IDs return their original
outcome. A run-now is permitted for active or paused, confirmed routines, at now,
with its own 60-minute admission grace and current ceiling/budget. It does not
resume the routine, reset its cadence or bypass the one-instance/four-slot rule.
An ended/unconfirmed routine rejects run-now. Later pause/end also cancels a
pending run-now; already admitted work follows task cancellation policy.

## Reservation, admission and owner races

A's first native commit reserves occurrence/task/request identities, frozen
normalized payload, ceiling, budget and sticky
privacy. No native submission is made in that commit. B `reserve` invokes
`OccurrenceAuthorityPort.verifyAndBind(tx, input)` INSIDE its native commit;
A rechecks revision/status/current grant, marks that occurrence admitted and
binds its task ID in that same Tx. That commit also writes B identity indexes,
immutable row, active slot, native Conversation/binding, deadline and privacy.
No network, progress API or nested commit is permitted inside it.

The admission commit is the pause/edit/revocation linearization point. If owner
pause/edit wins, B cannot admit the old pending occurrence. If admission wins,
subsequent routine changes cannot mutate the committed task's content, deadline
or ceiling; owner can separately cancel the task. Current permission revocation
still forbids subsequent dispatch regardless of admission ordering. A's
`verifyAndBind` accepts a paused routine only for a previously reserved explicit
run-now not superseded by a later pause/end/control revision.

Crash before A reserve: deterministic slot recomputed. After A reserve/before B:
reconcile by occurrence ID, then retry the identical payload if still authorized
and in grace. After B commit/before submit or ACK: lookup request/task/occurrence
identities; never mint a replacement. Native submit uses the same request UUID.
No second native Conversation. After native answer/before projection: B recovers
committed answer and writes stable result/event in one commit. Changed reuse is
conflict; unknown identity is never a root fallback. Missing/corrupt mapping,
row, page or binding fails closed rather than silently treating it as absent.

## Task lifecycle, storage upgrade and compatibility

B owns `wivyn.tasks` migration and hidden bindings. Adopt a new bounded manifest
with migration format version, four active task UUIDs, catalog count/tail and
sticky private marker; Session family members hold complete per-task rows,
request lookup keyed by origin UUID/request UUID, and native-ID reverse lookup.
Native bindings, original normalized content, ceilings, cancel flag and original
uncertainty are immutable evidence. Append-only catalog pages contain 32 task
UUIDs maximum, directly addressed by page number. Each row/result is directly
addressable. Identity records never expire or disappear on archive. Catalog/event counts use
safe integers; overflow or allocation failure refuses new writes, never wraps or
evicts identities. Bounded per-operation reads do not certify bounded total RSS:
native history/document caches can grow as history is accessed.

The preflight uses 16-member pages to force boundaries. The installed API supports
family `tx.doc(token,key,seed)` and `snapshot(token,key,context)`; **it does not
expose document scans on Harness/Tx**. Do not call Storage or raw SQLite. Read
absence via snapshot before a migration commit; `tx.doc` creates absent docs.
A corrupt present legacy store must fail validation. If absent, a read/migration
preflight must not create a marker. A present empty legacy doc remains private.

At most 64 old v1 rows migrate in ONE native commit with all indexes/pages and
migration-complete marker. Validate all duplicate identities, bindings and bounds
first. Preserve old `wivyn.tasks` unchanged as migration evidence/sticky marker;
after complete, only the new store is authoritative. Repeated migration does
nothing; a thrown callback rolls back every row/index/marker together. Upgrade
must not submit/recreate conversations. Missing historical timestamps and sources
are null/unknown, not migration time. B verifies legacy pending bindings and
native unsafe checkpoints before scheduling, preserving queued/running/cancelled/
attention states and native submissions/committed answers. Legacy past physical attempts cannot be
reconstructed from native task checkpoints. Terminal rows have execution=null.
For a legacy nonterminal row B atomically persists a one-time default future
allowance/deadline at migration with execution.scope=since_upgrade and startsAt
set to that migration instant. This is explicitly a ceiling on NEW dispatches
since upgrade; historical usage is unknown, never reported as zero lifetime use.
Subsequent restart never resets that allowance or deadline. Preserve existing
safe recovery/cancellation/quarantine semantics and old permission ceilings;
unsafe checkpoints still require attention, never automatic MCP replay. New rows
use scope=since_admission. Stage 0 storage proof preserves rows, not production
upgrade recovery wiring; B/D must test this exact future-allowance policy.

B new admissions default to 8 physical model sends, 16 tool executions and a
10-minute duration; maxima 32/128/60 minutes, minima 1/0/1 second. Old v6 creates
receive these defaults when D integrates B. Budget begins at B reservation commit
and absolute deadline never extends on retry/restart. Routine admission also
cannot occur after its separate scheduled-slot grace.

Legacy v1-v5 HTTP/private operations and existing task DTOs remain unchanged.
v6 `task_get`/`cancel` still resolve every old/new public binding; `task_create`
keeps UUID/content retry semantics and uses the new active limit, not a lifetime
64 cutoff. v6 `task_list` returns the full per-conversation legacy-shaped list
only when total matching rows <=64, INCLUDING archived rows; otherwise returns
existing v6 `capacity`, never a partial list. The fixed owner explanation is
“Task history requires the paginated Tasks view.” D switches the TaskCenter to
v7 paging in the same integration. No new error is added to v6's schema. Empty
lists remain empty; IPC versions do not silently route into one another.

Needs-attention closure first persists dispatch-stopped, abort marks all live
native tasks, then (only after policy-safe global resume) verifies native scope
and all descendants terminal with bounded scans. More than the existing 512
native inspection bound is an explicit refusal, not proof of stopped work.
No stopped proof => `not_stopped`, slot stays occupied. An executing/approved
Action must be separately inspected/resolved; closure cannot execute it. Closure
records time and original attention reason, leaves status `needs_attention`, and
releases its active slot only with stopped proof. No success rewrite. Repeated
closure request converges. Reattempt is a NEW task/request UUID with `retryOf`,
normal current owner confirmation and new ceiling/budget; it never replays the
old uncertain MCP/Action intent. Archive changes display only, cannot release a
live slot, revoke a grant or erase native history.

## Real dispatch and budget accounting

Installed generation `beforeRequest` runs on native retry and request recovery;
its HookApi taskId is a native generation identity, not a physical-send identity.
Its `context.abortSignal` is the signal passed to provider `streamSimple`.
D maps that signal to verified native conversation/task attribution in an
Engine-only WeakMap and wraps the existing provider API, injecting `fetch` into
Pi AI options. Each invocation of that fetch gets a fresh public-private
reservation UUID and durably charges before delegating to the real fetch.
Pi AI retries HTTP inside one stream call; the wrapper covers each. Provider
redirect/retry transport must not bypass this gate: D uses manual redirect/error
handling or rejects redirects; opaque gateway upstream retries are outside the
client request count. Ordinary chat is unmetered by these task limits; missing
attribution for a task fails closed, never becomes ordinary chat. D must verify
registry/public binding before classifying an attribution as ordinary.

Generation logical rounds, durable attempt checkpoint numbers and native Task IDs
are diagnostic correlation only. Never use one of them as the budget receipt key
across recovery. Each new physical attempt burns a new ordinal. Exact repeated
reservation UUID is idempotent only for identical kind/task/payload, not permission
to issue another send. Per-task receipts/counters are bounded by maximum attempts;
failed predispatch charges remain burned. Cancellation/grant/deadline checks and
increment occur on the native transaction line immediately before dispatch;
no await of unrelated work between successful charge and invocation. No refunds.

Tools must meter in the guarded `tool.execute` wrapper in `agent.ts` after native
binding/current policy resolution and BEFORE implementation. `beforeTool` alone
is insufficient: Pi safe execute recovery bypasses it (proved). Each tool
execution, nested execution and MCP discovery bridge invocation consumes one
unit. `mcp_list_tools` counts as one tool execution; underlying bounded discovery
RPCs are separately bounded by existing MCP configuration, not additional model
calls. `mcp_call` counts as one and retains unsafe replay policy. Recovered safe
reads consume another unit. Owner Action approval/publication is its existing
private exact-preview operation, not an automatically retried model tool; current
Action bounds (128 lifetime proposals, bounded approvals) remain unchanged.
Tasks receive no memory, Skills, extraction, plan-creation or nested routine tools.

For metered tasks D forbids compaction model calls, deferred/polling providers and
other unmetered transports. Pi 1.2.0 compaction has no generation beforeRequest
attribution; decline task compaction through CompactionTask.beforeCompact (proved),
while preserving ordinary conversation policy. Host Harness settings are global,
NOT AgentChange fields; per-task provider wrapper still denies unattributed calls.
Context overflow fails rather than launching unmetered summarization. Before
shipping D must prove its global settings/gates do not stop ordinary chat recovery.
Provider unknown API is blocked for task execution pending equivalent proof.

Persisted `deadline` checked at every model/tool attempt with `now >= deadline`
denied. Also install a bounded live AbortController/timer capped by deadline,
combine with native cancellation, rehydrate it before resume, and recheck deadline
on wake; timeout is cooperative, cannot roll back or forcibly stop a blocked OS
syscall or remote effect. Persist last observed time in the task and compare
max(lastObserved, wallNow) to prevent backward wall clock from extending an
observed deadline; use monotonic elapsed time while alive. Across a shutdown
with a rolled-back OS clock, exact elapsed real time is unknowable: quarantine
if boot wallNow < lastObserved; never silently extend. Budget denial durably
freezes task dispatch and triggers abort/attention if effects may be uncertain.
Limits are request/execution ceilings, not tokens, fees or refunds.

## Results, pagination, inbox and notifications

A result UUID is stable per task final committed answer. `TaskLifecycle.execution` shows confirmed budget, used requests/tools, absolute
deadline, accounting scope/startsAt and stopped flag; terminal legacy accounting
is null and unknown past usage of upgraded active tasks is explicitly disclosed. `TaskResult` includes
public task/origin/request, optional Routine/Occurrence pair, bounded answer,
committedAt nullable, up to 32 verified Web/Action references and sourcesKnown.
Only actual committed provider/native evidence creates references; absent old
metadata is unknown. Never derive truth from Activity. A result reference into a
registered ordinary chat creates a NEW ordinary request, bound to the displayed
result and new request UUID; repeated identical reference converges, changed
payload conflicts. The owner sees copied result text as untrusted context.
Ordinary chat current grants apply, never the background ceiling. Background
answer alone does not supply automatic-memory evidence.

`task_page` returns `tasks` with dedicated **TaskSummary** entries: public
Task/conversation/request IDs, status/cancel flag/fixed reason, an instruction
preview <=240 UTF-16 units, lifecycle/result reference metadata and execution
accounting. It contains neither full content nor answer nor a nested TaskView.
The preview is the first at most 240 units of normalized instruction; when the
cut splits a surrogate pair, drop the trailing high surrogate. It is untrusted
plain text, never a committed answer. `TaskHistoryPort.page` and
`ProactiveClient.tasks` use this DTO. A's admission/reconcile ports and C's
DeliverySourcePort.task also return summary only. `task_admit`, `task_archive`
and `task_close_attention` return `task_summary`, not a full detail reply.
Only `task_detail` -> `task`/TaskLifecycle and `result_get` -> `result`/TaskResult
fetch full task instructions/committed answer on demand by public identity.
These v7 changes do not change existing v6 reply shapes.

Max-page tests parse the complete 32-entry envelope including a 512-character
cursor before measuring UTF-8 JSON bytes. Control characters/lone surrogates
(6-byte JSON escapes), quotes/backslashes, CJK and supplementary Unicode are
covered. The previous full-detail page exceeds 4,000,000 bytes and is rejected
by the summary schema; the fix does not raise transport limits. D still checks
actual serialized byte budgets before sending every envelope.

Public pages default 16, maximum 32; opaque cursor <=512 characters. Engine
encodes format/store identity, filter digest, membership high-water, position
and expiry (15 minutes), authenticated with HMAC-SHA256 using a durable Engine-only
random manifest key. Validate signature and all fields on every read. Unknown format/tamper/filter
change => cursor_invalid; expired => cursor_expired. Position must be within
high-water, monotone, integral and aligned with catalog addressing. Capture
membership high-water on first page; concurrently appended rows appear only in
a new pagination session. No offset scan over whole history, no full-history
array to sort/filter. Scan at most 32 catalog entries per call, so filtered pages
MAY be empty with a non-null next. Consumers must follow next, not stop at empty.
Mutable status/read/archive fields are current values; membership is a frozen
high-water, not an MVCC snapshot. Archive changes can move an item between
filters during traversal; UI refreshes first page on mutation. Document this in
the client; never claim a full point-in-time snapshot of mutable values.

A/B append immutable journal events atomically with the corresponding committed
state. Each source has monotone sequence, stable event UUID (entity identity plus
transition/revision), fixed-size pages and a bounded head/tail manifest. C reads
`DeliverySourcePort.events({source,after,limit})`; after is an exclusive per-source
high-water, items in ascending sequence, limit<=32, through is last included
sequence (unchanged on empty), more indicates remaining. A wake signal is merely
a hint. C persists per-source consumed-through, unique event->InboxItem mapping,
read/hidden flags and generic notification attempt metadata in one commit. A
consumer crash before commit repeats the page; after commit it cannot duplicate
the item even with no Renderer/Activity listener. No event retirement in V1;
journals/indexes/native history grow on disk, never claim infinite storage.

Inbox target tags are explicit public `result`, `attention`, `action_approval`,
`routine_proposal` and `routine` identities. `action_approval.proposalId` resolves
ONLY through the existing Action preview/decision flow; `routine_proposal.proposalId`
resolves ONLY through routine_proposal_get and Routine confirmation. The ambiguous
new-v7 `approval` tag is rejected. Even equal UUIDs cannot cross these navigation
authorities;
clicking navigates after Engine authorization, never approves or retries.
Read/hidden changes are idempotent desired-state writes, affect no lifecycle or
privacy. First actual Routine/Task/result/Inbox/settings private write and sticky
marker are atomic under the existing HTTP first-private-write coordinator.
Reading empty stores creates no marker. Present legacy markers remain private.
Validate all markers before HTTP configure/recovery/listen, supplied Agents,
dynamic requests and post-snapshot; a first write races neither admission nor
read publication. Archive/disable/hide/remove config never clears privacy.

Notifications default OFF, generic title/body only through NotificationAdapter.
C persists attempt-claimed before best-effort OS send then records sent/failed;
crash between claim and send may drop it, between send and receipt leaves unknown.
Do not resend a claimed event automatically, so no exactly-once/delivery promise.
Owner can still see Inbox. Main click handler only opens authorized target.
Resident defaults OFF; close window normally quits. Explicit ON preserves Main
and the SAME Engine, without another lock/writer. Complete Quit seals wakes/new
admissions, disconnects MCP, closes Harness then releases lock. No startup agent,
OS daemon, auto-connect, sleep wake guarantee or native OS certification.

## DTOs, safe errors and seams

Canonical strict schemas: `packages/contracts/src/routines.ts`,
`task-lifecycle.ts`, `inbox.ts`, `proactive.ts`. Export through package index.
Strings/arrays have explicit bounds; unknown fields reject. Public dates UTC
ISO milliseconds, missing old metadata nullable. v7 envelopes use schemaVersion=7,
correlation UUID and fixed operation; 64,000 UTF-8 request bytes and 4,000,000
reply bytes maximum checked before parse/forward by D, no raw JSON escape hatch.
All old v1-v6 schemas/clients stay exported and regression-tested.

Safe errors: invalid_input (schema/size), not_found (unknown/unauthorized identity),
conflict (revision/digest/retry mismatch), capacity (bounded slots/store),
policy_denied, runtime_unavailable (sanitized infrastructure failure), corrupt_store
(fail closed), cursor_invalid/expired, proposal_expired, provider_unavailable,
connection_required, budget_exhausted, deadline_exceeded, not_stopped and
upgrade_required (v7 client migration only). Never expose native exceptions,
absolute paths or provider details. Admission/dispatch failures must not claim
no side effect if it is uncertain. D correlates expected reply kind to operation
and UUID; a valid but mismatched/out-of-order reply never settles another request.

Engine ports are in `apps/engine/src/proactive-contracts/ports.ts`. They are
compile-time handoffs, not claims of implemented services. Native storage/dispatch
and date proofs beside them are executable and imported by default tests;
no production entrypoint imports preflight. Factories create no timers or
progress; D explicitly reconciles and wakes after privacy and policy initialization.

| Track | Owned paths / export | Inputs and outputs / synthetic seam |
| --- | --- | --- |
| A #64 | `apps/engine/src/routines/**`, `apps/renderer/src/features/routines/**`, `docs/evidence/p1-006a/**`; `createRoutineService(RoutineModulePorts)` | Implements RoutineModule/RoutineProposalReadPort plus owner methods in ProactiveClient and OccurrenceAuthorityPort; calls RoutineTaskPort; deterministic clock passed to reconcile; owns routine events |
| B #65 | `apps/engine/src/tasks/**`, `apps/renderer/src/features/tasks/**`, `docs/evidence/p1-006b/**`; `createTaskLifecycleService(TaskModulePorts)` | Implements TaskAdmissionPort/RoutineTaskPort, TaskHistoryPort, DispatchBudgetPort and task/result methods; TaskPolicyPort is synthetic current grant/provider; supplies task events and result reads |
| C #66 | `apps/engine/src/inbox/**`, `apps/renderer/src/features/inbox/**`, `apps/desktop/src/resident/**`, `docs/evidence/p1-006c/**`; `createInboxService(InboxModulePorts)` | Implements InboxModule plus resident settings; consumes synthetic DeliverySourcePort and NotificationAdapter/ResidentAdapter; no Agent/SQL dependency in renderer/Main |
| Stage 0 #63 | Four shared DTO files + exports, `apps/engine/src/proactive-contracts/**`, ADR/CONTRACT/evidence, necessary dependency pins and test discovery | Owns frozen shared files; module PRs propose changes for review, never edit contracts/lockfile or sibling code unilaterally |
| D #67 | `agent.ts`, `desktop.ts`, IPC aggregation/Main/Preload, renderer root, provider/tool entrypoints, global scripts/config, `tests/desktop/**`, STATUS/ROADMAP/security/architecture | B migration/budget first; A scheduling second; C delivery/resident third; real v7 registration, owner confirmation, result reference and complete Electron recovery tests |

A/B/C require only merged Stage 0 and installed pinned dependencies; synthetic
ports replace siblings, no cherry-picks, shared root edits or A importing B/C
implementations. Their module index exports factory/types and README describes
exact test seam. D composes factories via frozen ports (closures can break
construction cycles), never rewrites a reviewed module.

D startup: install extensions/gates before Harness.open (paused by default),
validate sticky privacy, configure ALL ordinary and hidden handles without
submit/abort/idle, migrate/verify/quarantine/abort-mark unsafe work, initialize
budget and event consumers, then reconcile B, enable A wake, reconcile C and
normal admissions. `root`, `snapshot`, `configure` and `abortTask` do not resume;
`submit`, `Conversation.abort`, `waitForIdle` do enable global scheduling. Any
failure closes Harness and keeps fail-closed ownership policy. The preflight
proves paused opens/configuration and charge-preserving recovery; D must exercise
the full multi-feature startup sequence and HTTP race with actual production wiring.


## D production read/review additions

D registers the frozen strict v7 operations and adds controlled read-only `routine_get`, `routine_capabilities` and `inbox_get`, with `routine`, `capabilities` and `inbox_item` replies. Saved-ID reads do not mutate private markers, confirmation, read state or expiry. Inbox destination resolution checks current Engine result/task/routine/proposal/Action bindings rather than list membership.

V7 `task_admit` additionally requires the owner's reviewed public capability selections. A digest of that immutable review joins the existing task/request definition hash; new admissions resolve the exact Engine ceiling in B's native transaction. Existing identical retries converge without requiring a revoked grant to be re-enabled. Legacy v1–v6 TaskCreate/TaskView formats stay unchanged. Main-only host/lifecycle envelopes and `desktopStatus` report actual platform state independently of desired settings. See [production transport](CONTRACTS.md#private-proactive-v7-p1-006d) and [review-branch evidence](evidence/p1-006d/README.md).

## Additive exact occurrence read and Run now receipt (Issue #115)

Private schema v13 freezes `occurrence_get` with the sole strict UUID triple
`{conversationId,routineId,occurrenceId}` and success kind `occurrence_get`, value
`{conversationId,occurrence:Occurrence}`. Both complete serialized UTF-8 envelopes
are limited to 4,096 bytes; existing fixed proactive errors apply. Production
`ProactiveClient.occurrence` reaches only this read. V1–v12 and all existing native
formats/cursors retain their shapes. Full boundary checks and authorization are
specified in [the v13 transport contract](CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115).

Engine reauthorizes current ordinary registry/native ownerless-unforked identity
and matching ledger on every call. Only directly addressed native routine and
occurrence records are read; the occurrence's frozen source must match its
routine's immutable source and requested conversation. A historical occurrence
need not have the routine's current revision. Archive/end and removed execution
capabilities do not prevent an otherwise authorized read. Unknown/unauthorized
bindings return not_found; corrupt present state is preserved and fails closed.
The ceiling is 8 application snapshot/native-view reads plus 1 handle lookup,
with no catalog/entry traversal, task refresh, commit, marker creation, wake,
admission, submission or dispatch.

Run-now control receipts remain original mutation acknowledgements even after
the occurrence advances; they are never current-status lookups. Renderer retains
one current receipt per source panel session independently of page membership,
validates the acknowledgement against its captured routine/revision/run-now
operation and keeps newer exact status separate. Explicit Open uses the saved
non-null task binding and existing task outcome/attention/Action semantics.
Unacknowledged operations retain only existing in-window original retry custody;
no complete-app-loss journal or new execution permission is introduced.
