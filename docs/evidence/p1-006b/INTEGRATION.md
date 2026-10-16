# Integrator handoff: P1-006B

Production dispatch metering and new UI registration remain **not connected**.
Do not enable A's scheduler until B's actual production gates and upgrade recovery
have passed the connected tests required by #67.

## Construction and owner policy

Import `createTaskLifecycleService` from `tasks/index.ts`. Construct exactly once
per existing Harness using frozen TaskModulePorts:

- `policy.registered(tx, origin)` verifies private owner access and the ordinary
  public conversation registry, excluding hidden/fork/task-owned native IDs.
- `policy.configuration(tx, origin, ceiling)` returns only CURRENT allowed exact
  tools/identities within that ceiling, explicit model/tools/extensions and null
  cwd. No grants, Connect, network, progress or nested commit inside this method.
  Revoked identities must not be replaced by matching display names.
- `authority.verifyAndBind(tx, occurrenceAdmission)` is A's same-Tx authority
  callback. Link via a closure if construction order requires it. The successful
  B admission commit is the owner-pause/revision/revocation linearization point.
- `coordinate` is the existing HTTP first-private-write/admission coordinator.

Factory options are Engine-only integration adapters, not new public DTOs:

- `admissionCeiling(tx, input)`: snapshot the freshly owner-confirmed exact manual
  task permissions, including a new `retryOf` attempt. Default is EMPTY tools and
  identities; configuration cannot widen that default. A supplies its immutable
  ceiling through the frozen OccurrenceAdmission port instead. Do not interpret
  an empty frozen ceiling as a wildcard or automatically add future MCP grants.
- `attentionSafe(tx, binding)`: inspect the existing owner Action service's native
  committed state and prove no unresolved approved/executing publication for that
  task. Resolve those Actions separately through their exact-preview owner flow.
  For an Action-capable task this callback is mandatory for closure/new attempt;
  absent/false => not_stopped. It must not execute an Action or nest a commit.
- `now`: deterministic test clock only. Production defaults use wall clock plus
  monotonic elapsed time and persisted last-observed timestamps.

Unknown optional infrastructure errors must map to fixed runtime_unavailable at
IPC/tool boundaries. Never forward native exceptions, internal IDs or fingerprints.

## Startup and shutdown order

1. Keep the current single lock/Engine/Harness/SQLite. Install global native
   provider/tool/compaction gates BEFORE Harness.open (paused by default).
2. Run `hasBackgroundTaskHistory` in every existing HTTP eligibility path. It now
   validates both v1 and v2 markers; retain first-private-write race protection
   for supplied Agents, dynamic requests and snapshot publication too.
3. Configure ALL ordinary/hidden handles and policy stores before any submit,
   Conversation.abort or waitForIdle can enable global scheduling. Keep existing
   automatic-memory exclusions/provenance and task Activity isolation.
4. Replace `createBackgroundTaskService` production wiring with the new factory.
   Do NOT run both writers on the same data after upgrade. `initialize()` performs
   atomic migration/clock/deadline quarantine without native progress. It is safe
   keyless and does not create an absent store. A failed migration fails boot
   closed; do not fall back to v1 or overwrite the damaged store.
5. `reconcile()` verifies all active native bindings/configurations, quarantines
   unsafe checkpoints and durably abort-marks unsafe work before allowing native
   progress. It then configures/reuses original submissions, never substitutes
   identities. D must have completed GLOBAL policy-safe setup before this call;
   it is not a substitute for global startup ordering.
6. Initialize C's durable event consumer; then enable A wake/admissions. A's
   `admission.reserve` NEVER submits; call `start(taskId)` only in the reviewed
   safe progress phase, or let an explicit reconcile recover the commit/ACK gap.
7. On Quit, seal wakes/new admission, call `dispose()` to clear bounded deadline
   timers, disconnect MCP and close the SAME Harness, then release the lock.

## Real dispatch hooks (mandatory, currently unconnected)

- Attribute native GenerationTask beforeRequest's abort signal to verified task
  identity; HookApi taskId is NOT a physical-send identity. Ordinary chat must be
  verified through its existing public registry/ledger before remaining unmetered.
- Wrap the supported provider API's injected fetch. EACH invocation, including
  Pi AI internal retry, gets a new dispatch UUID/payload digest and awaits
  `budget.reserve` immediately before real fetch. No unrelated await after charge.
  Redirects cannot bypass it; use manual validation/error handling. Opaque upstream
  gateway retries remain outside client request counts.
- Same reservation UUID is receipt lookup, including after stop/restart; NEVER
  use that receipt to authorize another send. Ambiguous commits burn conservatively
  and the next actual attempt needs a NEW UUID. No refunds.
- In guarded actual `tool.execute`, resolve current native binding, call
  `budget.allowed(tx, nativeConversationId, toolName)`, COMMIT its null denial,
  then reject OUTSIDE that native commit. That preliminary success is not a
  dispatch authorization: owner revocation can commit before the reservation.
  Immediately before implementation, `await budget.reserve({ taskId,
  nativeConversationId: native.conversationId, nativeTaskId: native.taskId,
  dispatchId: randomUUID(), payloadHash, kind: 'tool_call', now })` with the
  actual ToolTask identity. B resolves the exact tool from its native assistant
  entry or nested input and rechecks its current ceiling in the charge transaction.
  A generation ID cannot stand in for a ToolTask. On rejection, do not enter the
  implementation; stopped state is already committed. Native abort runs without
  joining the rejecting execute invocation; attention closure still requires
  terminal proof. Every nested execution/MCP discovery bridge invocation needs
  its own fresh reservation. Safe execute recovery uses this same gate, even
  though it bypasses beforeTool.
- `resolveNative` retains the old verified binding shape and refuses stopped task
  dispatch. Prefer the explicit `allowed` commit/result seam to persist denial;
  never treat a refused hidden task as an ordinary chat or roll back its freeze.
- Task provider transport, deferred/polling paths, compaction and unattributed
  model work remain forbidden until equivalently metered. Install the proven
  CompactionTask.beforeCompact decline for tasks while preserving ordinary chat.
- Combine the current native/provider abort signal with cooperative deadline/
  cancellation control. Call `recheckDeadlines()` on wake; it inspects only the
  four active slots, persists monotone observed time and aborts expired work. B installs a bounded live deadline timer when starting a
  task and durably stops/abort-marks on expiry; it cannot forcibly undo external
  effects. Rehydrate before resume, recheck on wake, quarantine backward boot time.

`dispatch.test.ts` is a runnable adapter example with actual Pi hooks/provider;
use its invariants, not its synthetic credentials/provider or tool registrations.

## Public methods, A/C and UI

| Need | B method | D responsibility |
| --- | --- | --- |
| A reserve/reconcile/free slots | `admission.reserve/reconcile/capacity` | Preserve deterministic IDs/hash and immutable ceiling; bind A authority in same Tx |
| New owner/manual attempt | `admit(TaskAdmission)` then safe `start` | NEW IDs for retry, retryOf, current permissions/budget owner confirmation |
| v6 compatibility | `create/list/get/cancel`, `observation/resolveNative` | Map safe errors to existing v6 codes; capacity explanation: “Task history requires the paginated Tasks view.” |
| v7 summary paging | `history.page` | Validate full envelope bytes; follow next even on empty page; refresh first page on mutation |
| v7 detail/result | `history.task/result` | Private owner IPC; use public binding/result UUID; no raw native data |
| Archive/restore | `archive` | Desired-state display mutation, never free a live slot |
| End attention | `closeAttention` | Persist closure request UUID across not_stopped/unknown replies; inspect effects/Actions; safe global reconciliation then retry (retain the request UUID when available) |
| Inbox facts | `delivery.events/task/result` | C persists consumed-through/event mapping; Activity/notifications are hints |
| History/result UI | `PagedTaskCenter`, `TaskResultView` | Mount via private v7 client; pass controlled state/callbacks and current selection |
| Result follow-up | `TaskResultView.onReference` | Display untrusted copied context, NEW ordinary chat request UUID, current ordinary chat grants; no fabricated prior message or automatic-memory learning |

A supplies `occurrence.status = reserved | blocked` with `occurrence.taskId = null`
and a stable proposed `input.taskId`. B invokes A's `verifyAndBind(tx, admission)`
in the same native commit as its task, binding/index and slot writes; A binds to
`admission.input.taskId` there. Neither side pre-announces admission. On capacity
release or lost ACK, keep all immutable IDs/instructions/slot/revision/ceiling/
budget/hash identical. Only occurrence status/reason may reflect a later block.
Use `admission.reconcile(occurrenceId)` after ambiguous replies before retry;
B's exact retry also converges after reopen without invoking authority twice.

All operations use existing schema bounds. New admission/result/attention replies
are summary-only; full text is fetched separately. The old list includes archived
rows only while the origin count <=64 and otherwise returns capacity, never a
truncated full-list claim. A dedicated origin catalog keeps that lookup bounded.

## Required connected acceptance for D

Run the real production migration with legacy Tasks, ordinary conversations,
Actions/MCP and privacy initialization together; test boot failure and first-write
HTTP races. Verify the actual supported provider's physical retries, restart,
tool/nested/discovery dispatch, compaction denial and unaffected ordinary chat.
Mount v7 Tasks/Result, new-task confirmation and result reference in actual
Electron tests, with 101-task history/old-request retry and C delivery recovery.
Exercise Action closure with a real approved/executing intent and no replay.
Register any new global fixtures/tests and update shared STATUS/ROADMAP/security/
architecture only in D's owned scope. macOS unattended E2E uses only
`pnpm e2e:isolated`; Docker failure is a blocker, never a native fallback.
