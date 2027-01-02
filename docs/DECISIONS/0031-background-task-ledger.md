# ADR-0031: Run delegated subagents as durable background tasks

> **Accepted** Track asynchronous subagents in a task-owned SQLite ledger and durably admit one completion report into their parent conversation.
>
> **Note (ADR-0041)**: LayerFS isolation, built-in roles, and plan-mode (`parentPlanning` / `allowInPlan`) references below were removed under [ADR-0041](0041-subagents-v2.md); the durable task ledger and parent report admission remain in place.

## Decision

The current [`task`](../../apps/core/src/modules/task/index.ts) tool creates task-owned child
conversations and awaits `submission.wait` inside the parent tool call. While the child runs, the
parent conversation stays blocked. To let the owner keep working while delegated subagents run,
add durable background task execution on top of Pi Durable 1.12.0 without adding any approval or
permission gates ([ADR-0014](0014-v2-architecture.md)).

### Storage and ledger schema

Store background task metadata in a module-owned SQLite database at `<dataDirectory>/modules/task/tasks.sqlite`
(under `ctx.directory` in [`runtime/module.ts`](../../apps/core/src/runtime/module.ts)), opened with
WAL mode and `busy_timeout=5000` like [`automations.sqlite`](../../apps/core/src/modules/automations/store.ts).
A Pi Durable `Doc` is a single JSON document committed on the Session line; it cannot serve indexed
cross-conversation status or recovery queries or atomic row-level transitions without scanning
conversations. SQLite keeps the ledger queryable and decouples task state from Pi Durable's schema.

Table `background_tasks` records: `id` (UUID primary key), `owner_conversation_id`, `parent_request_id`
(nullable active turn request ID captured at dispatch), `child_conversation_id`, `child_native_id`
(nullable integer Pi Durable `ConversationId`), `child_request_id` (UUID of the child's opening
submission), `kind` (`'explore' | 'general'`), `description`, `prompt`, `status`, `result_summary`,
`error`, `report_request_id` (unique deterministic UUIDv5 derived from `id`), `reported_at`,
`cleanup_pending` (`0 | 1`, default `0`), `created_at`, `started_at`, and `ended_at` (epoch ms from
`ctx.now()`). Index `(owner_conversation_id, created_at DESC)`, `(status, reported_at)`, and
`(cleanup_pending) WHERE cleanup_pending = 1`.

Statuses follow `queued -> running -> finished | failed | stopped` (with `queued -> stopped` allowed).
Terminal states (`finished`, `failed`, `stopped`) are immutable; transitions guard with
`WHERE status IN ('queued', 'running')` and return whether the caller won. Only the winning
transition proceeds to report; `stopped` tasks never report.

### Async dispatch, routing, and LayerFS scope

In [`task/index.ts`](../../apps/core/src/modules/task/index.ts), route `action: 'list' | 'get' | 'stop'`
before the existing `action` + `branch` LayerFS handling (`apply` / `discard`).
Add optional `background: true` to `task` for both single and batch (`tasks: [...]`) calls. When
omitted or `false`, synchronous behavior stays unchanged. A background batch creates one ledger row
per item (independent lifecycles and reports) and returns all task IDs. Split `background: true`
dispatch before LayerFS lease acquisition and the synchronous `callCtx.abortSignal` listener.

In historical `workspace.ts` (later removed when LayerFS isolation was superseded by
[ADR-0041](0041-subagents-v2.md)), `TurnWorkspaceManager` tied
LayerFS leases and `childMounts` to a single parent turn and released them in the tool call's
`finally` block ([ADR-0027](0027-layerfs-parallel-workspaces.md)). For this slice, allow
`background: true` only for owner conversations (rejecting `pulse`-origin parents), for `explore`
tasks, and for `general` tasks with no attached project. Reject invalid normalized inputs (such as
whitespace-only descriptions or prompts), pulse parents, background `mode: "dry_run"` (whether
top-level or per-item in a batch), and background project-bound `general` tasks (or any batch
containing one) before memoization or writing state until multi-turn LayerFS lease ownership exists.
On a per-item dispatch failure, conditionally fail and report that task while still returning sibling
IDs and states.

For each item in a `background: true` call:
1. Validate role, planning, and project rules before writing state.
2. Memoize per-item `taskId` and `childRequestId` via `api.memo` so a replayed parent tool call
   reuses the same task identity instead of spawning a duplicate worker.
3. Serialize competing dispatch, recovery, and stop attempts per `taskId` in-process.
4. Insert the `queued` row in `tasks.sqlite` (idempotent on `id`) with `parent_request_id` recorded
   from `activeTurnOf`. Inspect the loaded row: if it is already `running` or terminal (`finished`,
   `failed`, `stopped`), return its current state without creating or submitting a child.
5. Discover or create the child conversation: scan [`Registry`](../../apps/core/src/modules/conversations/registry.ts)
   for an entry carrying `backgroundTaskId === taskId` first so a replay or crash between child
   creation and ledger persistence rediscovers the existing child rather than creating a duplicate.
   Only if none exists, create the child outside the parent tool task's ownership tree via
   `ctx.harness().createConversation({ ownership: { kind: 'ownerless' }, init }, BACKGROUND_CONTEXT)`.
   In Pi Durable 1.12.0, `ownership: { kind: 'task', taskId }` holds the parent tool task in
   `completing` until child tasks finish, blocking the parent turn. Because `ownerless` conversations
   do not auto-copy `AgentDoc`, `init` explicitly copies the parent's `model`, `thinkingLevel`,
   filtered `tools`, `instructions`, and `cwd`; writes `SubagentDoc` (`role`, `parentConversationId`,
   `parentPlanning`) to preserve tool-wrapper enforcement; and registers the child in `Registry` and
   `Admissions` via `conversations.child` with `parent` linkage and optional `backgroundTaskId: taskId`
   persisted atomically in the same commit. Add optional `backgroundTaskId` to the `Registry` entry
   schema; its presence keeps background children out of parent foreground `working` state (`track`) and
   generic child admission recovery. [ADR-0041](0041-subagents-v2.md) governs parent cancellation
   for shared-workspace subagents.
6. Persist `child_conversation_id` and `child_native_id` to `tasks.sqlite`. Re-check that the row is
   still `queued | running` (blocking a race with `stop`) before calling `child.submit` with
   `child_request_id` without awaiting `submission.wait`. Mark `running`, attach an in-process
   completion watcher (which finalizes via conditional transition and reports only if it wins), and
   return the task ID(s) immediately.

### Status and stop

- **Query**: Add `task({ action: 'list' })` and `task({ action: 'get', taskId })` scoped to
  `owner_conversation_id`, allowed during planning (`allowInPlan`). Expose matching `listTasks`,
  `getTask`, and `stopTask` on `TaskApi`.
- **Stop** (crash-safe and race-safe): `task({ action: 'stop', taskId })` verifies ownership and
  serializes per `taskId`. On `queued | running`, atomically transition to `stopped` via conditional
  `UPDATE` (`WHERE id = ? AND status IN ('queued', 'running')`), setting `ended_at = now`,
  `reported_at = now` (stopped tasks do not report back because the caller requested the stop), and
  `cleanup_pending = 1`. Whether this call won the transition or observed a `stopped` row with
  `cleanup_pending = 1`, resolve the child (from the ledger or by scanning `Registry` for
  `backgroundTaskId`), abort its Pi Durable work and call
  `processes.killForChild(childConversationId)`, and clear `cleanup_pending = 0` **only** after
  abort and process kill succeed (or the child is confirmed absent). Transient errors leave
  `cleanup_pending = 1` so subsequent `stop` calls or restarts retry. Terminal rows with
  `cleanup_pending = 0` return idempotently. Aborting an `ownerless` child never affects the parent
  or sibling tasks.
- **No steer**: steering a running background task is intentionally not provided. To redirect work,
  the owner interjects in the parent conversation (sends a new message there); the parent decides what
  to do with the running tasks, for example `stop` one and dispatch another.

### Report-back and restart recovery

When a task wins a conditional transition to `finished` or `failed`, render a deterministic report
solely from persisted row fields (`id`, `kind`, `description`, `status`, bounded `result_summary` or
`error`, `child_conversation_id`), capping the entire rendered report at 4,000 characters (matching
`SubmissionSchema` in [`schemas.ts`](../../packages/protocol/src/modules/conversations/schemas.ts)).

The delivery guarantee is **exactly-once durable admission** of the report into the parent through
the `Admissions` ledger. Because `conversations.submit` does not expose Pi Durable's `onAbort`
option (which defaults to `'withdraw'`, dropping queued `followUp` inputs on parent abort), add an
internal `ConversationsApi` method (not exposed via protocol) for internal report admission: after
awaiting startup recovery, it checks whether `report_request_id` is already admitted and submitted
(avoiding duplicate `working` notifications on retries, and throwing `ModuleError('request_id_conflict')`
without overwriting the first report if a prior ledger row exists with different content, origin, or
report metadata), and then calls Pi Durable's `conversation.admit(tx, draft)` with `whenBusy: 'followUp'`,
`onAbort: 'keep'`, and a custom input entry
`entry: { kind: 'wivyn.task-report', data: { taskId, status, kind, description } }` **inside the
same commit** that writes the `Admissions` entry with `origin: 'backgroundTask'` and persisted
`report` metadata (`{ taskId, status, kind, description }`, preceding any table write in `tx`).
For seamless upgrades from earlier versions that admitted reports without `origin`/`report` and with
the legacy single-line `Kind:` header, `task` provides both:
1. A synchronous on-demand `'conversations.legacyReport'` lookup backed by `tasks.sqlite`'s unique
   `report_request_id` index so `dequeue`, snapshots, `messagesOf`, evidence/runs, forks, and
   submission conflict checks immediately classify unmigrated legacy reports (including inherited
   entries in pre-upgrade forks where historical forks omitted `mode`) even while startup cleanup is
   still pending or migration encounters a transient error.
2. Persistent reconciliation in `prepareRecovery()` and `reconcileAll()` (with independent bounded
   retry on transient migration errors) plus `admitInternalReport`, upgrading `Admissions` metadata
   in place across both the original owner conversation and existing pre-upgrade forks (verifying
   inherited entry provenance) without resubmitting. To keep persistent FTS search consistent across
   upgrades, `openSearchIndex` versions its derived `index.sqlite` schema (`PRAGMA user_version`) to
   rebuild pre-upgrade indexes once, and legacy migration additionally invalidates affected
   conversations in the search index. Because admission
and submission commit atomically, a crash can never leave an unsubmitted report entry for generic
recovery to resubmit without `onAbort: 'keep'` or the custom entry metadata. Set `reported_at` in
`tasks.sqlite` only after the commit succeeds (or is confirmed already present). If the parent is
archived or missing (`conversation_archived`, `unknown_conversation`), set `reported_at` (recording
a note in `error` if unset) so recovery does not loop. If models are not ready
(`agent_not_configured`, `runtime_unavailable`), leave `reported_at` null and retry when models
become ready.

### Report identity in model context and projections

Pi Durable places custom input entries as `kind: 'wivyn.task-report'` (instead of `pi.user`) while
still presenting the input content as a model user message. To distinguish reports from owner input
across both model context and Core/UI consumers:

- **Model context**: `renderBackgroundTaskReport` formats a deterministic header
  `[Background task <status> · <id> · <description>]` followed by
  `Source: background task report (not from the owner)` so the model (and compaction summaries)
  never confuse a report for owner speech.
- **Protocol, transcript, queue, and live activity**:
  [`TranscriptItemSchema`](../../packages/protocol/src/modules/conversations/transcript.ts),
  [`TurnSchema`](../../packages/protocol/src/modules/conversations/transcript.ts), and
  [`QueuedInputSchema`](../../packages/protocol/src/modules/conversations/schemas.ts) carry an
  optional additive `source: { kind: 'backgroundTask', taskId, status }` field (`TranscriptItem`
  keeps `role: 'owner' | 'wivyn'` for wire compatibility with strict decoders), and `TurnSchema`
  also exposes an optional additive `placed: boolean` field so clients identify unplaced tail turns
  explicitly rather than slicing by admission order (preventing duplicate placed steers or omitted
  queued reports). Both history and
  live turn projection in [`transcript.ts`](../../apps/core/src/modules/conversations/transcript.ts)
  populate `source` on turns and message items (including paginated snapshots, unplaced tail turns,
  and upgraded legacy reports) and attribute subsequent assistant/tool output to the report's
  `requestId`; clients must inspect `source` rather than text heuristics and exclude reports from
  owner queue management, owner transcript grouping (`TranscriptBlock.report`), plan-start
  detection, and owner failed-turn retry. Core's `conversations.dequeue` refuses
  background task reports (including unmigrated legacy reports via on-demand ledger lookup) with
  `ModuleError('cannot_dequeue_report')` without removing them from `pi.inbox`.
  [`ActivityProjectionSchema`](../../packages/protocol/src/modules/activity.ts) adds an
  optional `activeRequestId` derived from Pi Durable's `live.run.inputs` independently of the
  bounded 16-request history window so provisional streaming text attaches to the actively executing
  request even with 17+ queued admissions (and native clients suppress ambiguous provisional
  attribution if `activeRequestId` is absent with multiple pending turns).
- **Non-owner consumers and placed-entry ordering**: `messagesOf` (used by search) skips
  `wivyn.task-report` entries and legacy-upgraded report entries while keeping Wivyn's assistant
  replies indexed. `buildEvidenceTurns`, `buildSettledRuns`, `fork`, and `rewind` derive history
  boundaries and inherited/undone request sets from **placed entry order** (handling unplaced
  requests separately) rather than admission order so a later owner `steer` placed before a queued
  `followUp` report never corrupts memory attribution, fork inheritance, or rewind targets.
  `buildEvidenceTurns` and `buildSettledRuns` check `origin: 'backgroundTask'` (and persisted
  `report` metadata, preserved across forks) and emit `owner: ''` so memory evidence and pulse
  introspection never attribute background task reports as owner speech.

In [`conversations/recovery.ts`](../../apps/core/src/modules/conversations/recovery.ts), skip
`Registry` entries carrying `backgroundTaskId` during generic child admission recovery so it never
resubmits a `failed` or `stopped` background child; the `task` module alone reconciles background
children.

To prevent a crashed `stopped` child (`cleanup_pending = 1`) from resuming before restart cleanup,
`task` opens `tasks.sqlite` in `start()` and contributes a non-resuming pre-resume barrier to
`'conversations.preResume'`, which runs before any scheduling-enabled operation or `'conversations.recovery'`
hook may proceed. While scheduling is paused, both `task` pre-resume cleanup and Pulse exploration
startup cleanup share `abortConversationWhilePaused()` (using `inspect`, `abortSubmission`, and
`abortTask`, none of which enable scheduling), plus `processes.killForChild()`, clearing
`cleanup_pending` only once all steps succeed (or the child is confirmed absent). Every scheduling-enabled
entry point — Pulse startup (`exploration.start()`, `forgetting.recover()`, `queue.start()`), interactive
forgetting (`pulse.forget`), `conversations.cancel`, `conversations.appendExploration`,
`conversations.admitInternalReport`, and ordinary `conversations.submit` — is gated behind this shared
recovery barrier. In particular, ordinary `conversations.submit` awaits successful recovery **before**
persisting a new admission to `Admissions` or emitting working notifications (while still recognizing
already-admitted-and-submitted requests idempotently), so a submission rejected with
`runtime_unavailable` during failed cleanup is never left in `Admissions` to be replayed later. Any
pre-resume cleanup failure propagates out of `'conversations.preResume'` so scheduling remains paused
while `conversations` retries recovery on a bounded backoff timer (and `task` refuses to start live
watchers or submit work while any `cleanup_pending = 1` row remains).

In [`runtime/runtime.ts`](../../apps/core/src/runtime/runtime.ts), modules run `ready()` sequentially
in [`modules/index.ts`](../../apps/core/src/modules/index.ts) install order (`task` runs before
`conversations`), and `conversations.ready()` starts serialized recovery (`ensureRecovered()`)
without awaiting it. When models are unavailable at startup, recovery runs pre-resume hooks and
defers `harness().resume()` until `models.onChange` observes readiness `'ready'`, at which point
`conversations` reconfigures conversations and runs deferred recovery so already-admitted reports
(even with `reported_at` already set) resume and settle without waiting for another submission.
Internal `conversations.recovered(): Promise<void>` resolves once the initial startup recovery pass
settles, while `ensureRecovered()` and `onRecovered()` coordinate retried and deferred recovery.
`task.ready()` must **not** await `conversations.recovered()` (which would deadlock startup);
instead startup, `models.onChange`, and `onRecovered` reconciliation await `conversations.recovered()`
and reconcile `tasks.sqlite` with per-task locks and per-task error isolation:
- `stopped` with `cleanup_pending = 1`: retry cleanup (using non-resuming `abortSubmission` /
  `abortTask` while paused, or `child.abort` once running) and clear `cleanup_pending` only on
  success or confirmed absence.
- `queued` without `child_native_id`: scan `Registry` for `backgroundTaskId`; if found, save its IDs
  and reconcile below; only on confirmed absence (`undefined`) conditionally fail
  (`interrupted_before_start`) and report.
- `queued` or `running` with `child_native_id`: reacquire the `Submission` via
  `conversations.submission(childConversationId, childRequestId)` (leaving transient lookup errors
  unsettled rather than treating them as absence; submitting once if `queued`, unsubmitted, and
  models are ready). If settled, finalize via conditional transition from
  `conversations.requestResult` and report (if models are ready). If `queued` or `placed` and models
  are ready, mark `running` and re-attach `submission.wait(BACKGROUND_CONTEXT)`; when models are not
  ready, defer attaching watchers so `submission.wait()` does not enable scheduling. On confirmed
  missing submission, fail and report.
- `finished` or `failed` with `reported_at IS NULL`: when models are ready, re-run idempotent report
  admission.
- Module `stop()` aborts in-flight waits and bounds lock draining with a short timeout, keeping
  `cleanup_pending = 1` for any unfinished cleanup.

### Boundary with Pi Durable 1.12.0

Pi Durable owns durable conversations (`ownerless` for background, `task`-owned for synchronous),
execution checkpoints, crash resume (`Harness.resume`, `Harness.submission`, `Submission.wait`),
`requestId` deduplication (`submissionByRequest`), `whenBusy`/`whenIdle`/`onAbort` routing,
`Conversation.abort`, and conversation-scoped `SubagentDoc`. Wivyn owns `tasks.sqlite`, the status
machine, `Registry` `backgroundTaskId` tagging, internal parent report admission, tool filtering,
and process cleanup.

## Consequences

- **Queued report after parent abort**: Using `onAbort: 'keep'` prevents an aborted or failed parent
  turn from withdrawing a queued report, preserving it durably in `pi.inbox`; however, if the parent
  is aborted while the report is idle-queued, Pi Durable waits for the parent's next owner input to
  place the kept report rather than waking an idle parent on its own.
- **Attribution limitation**: Background children may outlive the dispatching parent turn, while
  `activeTurnOf` resolves the parent's current pending request. This slice records `parent_request_id`
  at dispatch and leaves attribution of post-turn background effects (such as `changes` tracking) as
  a known limitation. Background task reports themselves carry a typed `wivyn.task-report` entry and
  optional protocol `source: { kind: 'backgroundTask', taskId, status }` on transcript message items
  (keeping `role: 'owner'` for strict client compatibility while letting UI clients and non-owner
  Core consumers distinguish reports from owner messages without text parsing).
- **Synchronous vs background split**: Synchronous `task` keeps `ownership: { kind: 'task', taskId }`
  and full LayerFS support; background `task` uses `ownerless` children and excludes project-bound
  `general` tasks in this slice.
- **Out of scope**: Protocol/UI contracts, concurrency-limit tuning, durable
  LayerFS leases for background `dry_run`, redesigning `changes` attribution, and resuming terminal
  tasks.
