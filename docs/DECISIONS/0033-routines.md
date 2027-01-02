# ADR-0033: Upgrade automations into event-driven, silent-capable, bounded routines

> **Accepted** Extend the `automations` module with a pluggable `EventSource` interface, pre-run event filtering and audit logging, structured agent `silent` outcomes, bounded lifecycle stop conditions, and M2/M3-aligned durability, provenance, and final-answer delivery.
>
> **Note (ADR-0041)**: The `code_dry_run` mode, `stagedBranch` run metadata, `mutatesState` tool flag, and plan-mode (`plan_ready`) references below were removed under [ADR-0041](0041-subagents-v2.md); routines retain `script_only` and `agent` modes and `routine_report_silent` termination.
>
> **Note (Issue #198)**: `routine_report_silent` is registered with `deferred: true` (excluded from ordinary conversations' eager `tools[]` and from `tool_search`) and attached automatically to routine runs upon routine-trigger admission.

## Context

Wivyn's existing [`automations`](../../apps/core/src/modules/automations/index.ts) module already
provides durable scheduled execution (`cron`, `interval`, `once`), three execution modes
(`script_only`, `agent`, `code_dry_run`), scheduler gating (quiet hours, active hours, `idleOnly`),
7-day missed-run catch-up, standing orders, and a SQLite run history in
`<dataDirectory>/modules/automations/automations.sqlite`
([`store.ts`](../../apps/core/src/modules/automations/store.ts)). Milestone M3
([ADR-0032](0032-feedback-provenance.md)) also switched `automations/runner.ts` onto
`conversations.admitRoutineTrigger` (`origin: 'routine'`, `wivyn.routine-trigger`).

Five gaps prevent `automations` from serving as reliable, low-noise personal agent routines:

1. **Time-only triggering**: [`schema.ts`](../../apps/core/src/modules/automations/schema.ts) only
   allows `schedule_kind IN ('cron', 'interval', 'once')`. Routines cannot react to external or
   local events (webhooks today; email or GitHub later), filter irrelevant events before spawning a
   run, or deduplicate repeated deliveries.
2. **No structured `silent` outcome for `agent` runs**: `script_only` settles as `silent` on exit 0
   with empty stdout and skips `runCompleted`, but `agent` and `code_dry_run` in
   [`runner.ts`](../../apps/core/src/modules/automations/runner.ts) treat every answered turn as
   `succeeded` and notify. Worse,
   [`notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts) subscribes to
   `conversations.onWorking` for every non-`pulse` conversation and emits `notifications.posted`
   (`completed` / `failed`) directly on turn settlement, which would still raise desktop
   notifications for silent routine runs and misreport `code_dry_run` turns that failed
   `dry_run_no_staged_branch`.
3. **Final-answer delivery gap**: [`runner.ts`](../../apps/core/src/modules/automations/runner.ts)
   still reads `result.reply` (which concatenates pre-tool-call narration across the turn) instead
   of strictly delivering M3's settled `result.finalAnswer`.
4. **No filter audit trail and naive crash recovery**: There is no record of why an event was
   allowed or dropped before running, and `recoverInterruptedRuns()` blindly fails every `running`
   row at startup instead of reconciling in-flight Pi Durable agent turns.
5. **Unbounded lifecycles**: Routines have no expiration timestamp (`expiresAt`), execution count
   ceiling (`maxRuns`), or event/outcome stop condition (`until`) that automatically disables the
   routine and records why it stopped.

Additionally, [`apps/core/src/modules/automations/schema.ts`](../../apps/core/src/modules/automations/schema.ts)
duplicates the Zod contract from
[`packages/protocol/src/modules/automations.ts`](../../packages/protocol/src/modules/automations.ts),
risking drift as the contract grows.

## Decision

Milestone M4 upgrades the existing `automations` module in place—reusing `automations.sqlite`,
Pi Durable execution on `BACKGROUND_CONTEXT`, M2's ledger and crash-recovery discipline
([ADR-0031](0031-background-task-ledger.md)), and M3's `routine` provenance and final-answer
delivery ([ADR-0032](0032-feedback-provenance.md)). No separate routine runtime, plugin manager,
SQLite database, or approval/permission layer is introduced ([ADR-0014](0014-v2-architecture.md)).
Existing `steer` / `followUp` naming remains unchanged, and no macOS UI code under
`apps/macos/Wivyn/` is modified.

### 1. Data model and protocol changes

#### SQLite storage (`automations.sqlite`)

All M4 state lives in `<dataDirectory>/modules/automations/automations.sqlite`. Existing tables
are extended with additive columns via idempotent startup migration (Section 9):

- **`automations` (added columns)**:
  - `trigger_kind TEXT NOT NULL DEFAULT 'schedule' CHECK(trigger_kind IN ('schedule', 'event'))`
  - `trigger_json TEXT` — JSON-serialized event trigger config (`{ source, eventTypes?, filter? }`)
    when `trigger_kind = 'event'`, `NULL` for scheduled routines.
  - `expires_at INTEGER` — nullable epoch ms wall-clock deadline.
  - `max_runs INTEGER` — nullable positive integer cap on executed runs.
  - `until_json TEXT` — nullable JSON-serialized `AutomationUntil` stop condition.
  - `run_count INTEGER NOT NULL DEFAULT 0` — executed runs (`succeeded | silent | failed`) since
    creation or last explicit re-enable.
  - `disabled_at INTEGER` — nullable epoch ms when the routine was disabled.
  - `disabled_reason TEXT` — nullable reason (e.g., `expired`, `max_runs_reached`,
    `until_event_matched: <source>:<type>`, `until_first_success`, `manual`).
  - Indexes: `(enabled, trigger_kind)` and partial index `(enabled, expires_at) WHERE expires_at IS NOT NULL`.
- **`automation_runs` (added columns)**:
  - `trigger_kind TEXT` — `'schedule' | 'event' | 'manual'` (`NULL` for pre-M4 rows).
  - `event_source TEXT`, `event_type TEXT`, `event_id TEXT` — triggering event coordinates (`NULL`
    when not event-triggered).
  - `request_id TEXT` — deterministic RFC 4122 UUIDv5 derived from `run.id` for `agent` and
    `code_dry_run` runs (enabling idempotent admission, M2-style crash reconciliation, and
    deterministic `notifications` event IDs).
  - `silent_reason TEXT` — structured reason recorded when `status = 'silent'` (`'empty_stdout'`
    for `script_only`, or the agent's `routine_report_silent` reason).
  - Index: `(status)` for startup recovery of `running` rows.
- **New table `automation_event_decisions`**:
  ```sql
  CREATE TABLE IF NOT EXISTS automation_event_decisions (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    event_type TEXT NOT NULL,
    event_id TEXT NOT NULL,
    subject TEXT,
    decision TEXT NOT NULL CHECK(decision IN ('allowed', 'dropped')),
    reason TEXT NOT NULL,
    run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
    payload_preview TEXT,
    decided_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS automation_event_decisions_by_automation
    ON automation_event_decisions(automation_id, decided_at DESC);
  CREATE INDEX IF NOT EXISTS automation_event_decisions_decided
    ON automation_event_decisions(decided_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS automation_event_decisions_dedup
    ON automation_event_decisions(automation_id, source, event_id)
    WHERE decision = 'allowed';
  ```
- **New table `event_source_cursors`**:
  ```sql
  CREATE TABLE IF NOT EXISTS event_source_cursors (
    source_id TEXT PRIMARY KEY,
    cursor TEXT,
    updated_at INTEGER NOT NULL
  );
  ```

#### Protocol contract (`packages/protocol/src/modules/automations.ts`)

Core's [`automations/schema.ts`](../../apps/core/src/modules/automations/schema.ts) drops its
duplicate contract copy and imports schemas and `automations` directly from `@wivyn/protocol`,
retaining only SQLite DDL and internal record helpers.

To remain backwards-compatible with existing clients and with the exhaustive Swift `switch`
statements in [`SettingsAutomations.swift`](../../apps/macos/Wivyn/SettingsAutomations.swift) and
[`SettingsAutomationsSheets.swift`](../../apps/macos/Wivyn/SettingsAutomationsSheets.swift):

- **Existing enums stay closed**: `AutomationModeSchema` (`script_only | agent | code_dry_run`),
  `AutomationRunStatusSchema` (`running | succeeded | silent | failed | skipped`), and
  `AutomationScheduleKindSchema` (`cron | interval | once`) are **not** altered.
- **New schemas** (all supported by [`packages/protocol/src/swift.ts`](../../packages/protocol/src/swift.ts)):
  - `EventFilterOpSchema`:
    `z.enum(['eq', 'neq', 'in', 'not_in', 'contains', 'not_contains', 'starts_with', 'ends_with', 'exists', 'not_exists', 'gt', 'gte', 'lt', 'lte'])`.
  - `EventFilterRuleSchema`:
    `z.strictObject({ field: z.string().min(1).max(200), op: EventFilterOpSchema, value: z.unknown().optional(), caseInsensitive: z.boolean().optional() })`.
  - `EventFilterSchema`:
    `z.strictObject({ mode: z.enum(['all', 'any']).optional(), rules: z.array(EventFilterRuleSchema).min(1).max(32) })`.
  - `AutomationTriggerSchema`: discriminated union on `kind`:
    - `{ kind: 'schedule' }`
    - `{ kind: 'event', source: string, eventTypes?: string[], filter?: EventFilter }`
  - `AutomationUntilSchema`: discriminated union on `kind`:
    - `{ kind: 'event', source: string, eventTypes?: string[], filter?: EventFilter }`
    - `{ kind: 'first_success' }`
  - `AutomationRunTriggerKindSchema`: `z.enum(['schedule', 'event', 'manual'])`.
  - `AutomationEventDecisionKindSchema`: `z.enum(['allowed', 'dropped'])`.
  - `AutomationEventDecisionSchema`: wire projection of `automation_event_decisions`.
  - `RoutineEventInputSchema`: input for `automations.ingestEvent` (`source`, `type`, `eventId`,
    optional `subject`, `occurredAt`, `payload`, `metadata`, `wait`).
- **Additive optional fields on existing schemas**:
  - `AutomationSchema`: adds optional `trigger`, `expiresAt`, `maxRuns`, `until`, `runCount`,
    `disabledAt`, and `disabledReason`. Existing `scheduleKind` remains non-optional
    `AutomationScheduleKind`; for `trigger.kind === 'event'`, Core persists `trigger_kind = 'event'`
    and keeps legacy compatibility values `scheduleKind: 'once'`, `runAt: null`, `nextRunAt: null`
    (never polled by `dueAutomations`).
  - `AutomationRunSchema`: adds optional `triggerKind`, `eventSource`, `eventType`, `eventId`,
    `requestId`, and `silentReason`.
  - `create.input`: makes `scheduleKind` `.optional()` (required at runtime when `trigger` is
    omitted or `trigger.kind === 'schedule'`; omitted cleanly when `trigger.kind === 'event'`), and
    adds optional `trigger`, `expiresAt`, `maxRuns`, `until`.
  - `update.input`: adds optional `trigger`, `expiresAt`, `maxRuns`, `until` (nullable where
    clearable).
  - `runs.input`: adds optional `status: AutomationRunStatusSchema.optional()`.
- **New methods on `automations`**:
  - `ingestEvent(RoutineEventInputSchema) -> { decisions: AutomationEventDecision[], runs: AutomationRun[] }`
  - `eventDecisions({ automationId?, source?, decision?, limit? }) -> { decisions: AutomationEventDecision[] }`
- **Existing events unchanged**: `changed` and `runCompleted` keep their names and semantics
  (`runCompleted` fires only for `succeeded` and `failed`).

#### Swift protocol regeneration (`Protocol.generated.swift`)

**Yes — M4 implementation MUST regenerate
[`apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift`](../../apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift)
via `pnpm swift`** (and update `docs/reference/protocol.md` via `pnpm docs:generate`).
[`packages/protocol/src/swift.test.ts`](../../packages/protocol/src/swift.test.ts) enforces exact
parity between `packages/protocol` and `Protocol.generated.swift` on every `pnpm test` run.

Because every added field is optional (generating `= nil` default arguments and `decodeIfPresent`
in Swift), `create.input.scheduleKind` changing to optional remains source-compatible with Swift
callers passing a non-optional `AutomationScheduleKind`, and no existing Swift enum gains new
cases, existing macOS UI files in `apps/macos/Wivyn/` require **zero modifications** and continue
to compile unchanged.

### 2. Pluggable `EventSource` interface and event ingestion

Consistent with Core's fixed-module invariant ([`extensions.md`](../architecture/extensions.md)),
`EventSource` is a typed Core TypeScript interface—not a dynamic runtime plugin manager:

```ts
export type RoutineEvent = {
  readonly source: string;        // e.g., 'webhook', 'email', 'github'
  readonly type: string;          // e.g., 'ci.failed', 'pull_request.opened', 'email.received'
  readonly eventId: string;       // source-stable idempotency key
  readonly subject?: string | null;
  readonly occurredAtMs: number;
  readonly payload: Record<string, unknown>;
  readonly metadata?: Record<string, string>;
};

export type EventIngestResult = {
  readonly decisions: readonly AutomationEventDecision[];
  readonly runs: readonly AutomationRun[];
};

export type EventSink = {
  ingest(event: RoutineEvent, options?: { wait?: boolean }): Promise<EventIngestResult>;
};

export type EventSourceContext = {
  readonly now: () => number;
  readonly sink: EventSink;
  getCursor(sourceId: string): string | null;
  setCursor(sourceId: string, cursor: string | null): void;
};

export interface EventSource {
  readonly id: string;
  readonly label: string;
  start(ctx: EventSourceContext): Promise<void> | void;
  stop(): Promise<void> | void;
  poll?(): Promise<void>;
}
```

#### Registration and built-in sources

- **Core contribution point**: `automations` declares `'automations.eventSource': EventSource` on
  `ContributionPoints` in [`runtime/module.ts`](../../apps/core/src/runtime/module.ts), and
  `AutomationsModuleOptions.eventSources` lets tests inject fake/mock sources directly. Future
  built-in modules (e.g., an email IMAP/JMAP poller or GitHub poller) contribute an `EventSource`
  using `getCursor` / `setCursor` for durable watermarks and emit normalized `RoutineEvent` values
  into `ctx.sink.ingest(...)` without touching the router, filter engine, audit store, or runner.
- **Built-in `webhook` source (`WebhookEventSource`)**:
  - Configured via an optional individual file `<home>/webhooks.json` (disabled by default; never
    committed; secrets stay inside Core and never cross IPC).
  - Binds strictly to loopback `127.0.0.1` (default port configured in `webhooks.json`; ephemeral
    port `0` supported in tests).
  - Accepts `POST /hooks/<route>` with a 64 KiB JSON body limit. When a route specifies a shared
    `secret`, verifies `X-Wivyn-Signature-256` or `X-Hub-Signature-256` HMAC-SHA256 using
    `crypto.timingSafeEqual` (returning `401` on mismatch; transport authenticity only, not an
    agent approval gate).
  - Derives `eventId` from `X-Wivyn-Event-Id`, `X-GitHub-Delivery`, or `Idempotency-Key` (falling
    back to deterministic SHA-256 of `(route, type, rawBody)` when absent), derives `type` from
    `X-Wivyn-Event-Type` / `X-GitHub-Event` / `body.type` / `<route>`, strips `Authorization`,
    `Cookie`, `*Signature*`, `*Token*`, and `*Secret*` headers before populating `metadata`, and
    dispatches `source: 'webhook'` through `sink.ingest(event, { wait: false })`, responding
    `202 Accepted` with the synchronous filter decision summary.
- **IPC / local ingestion (`automations.ingestEvent`)**:
  - Exposes the same `EventSink.ingest` path over the typed protocol so local scripts, hooks,
    bridges, and tests can emit events for `webhook` or any source ID without enabling an HTTP
    listener. `wait: true` awaits dispatched runs to settlement (useful in tests and synchronous
    callers); `wait: false` (default) returns filter decisions and newly created run records
    immediately while runs execute asynchronously.

### 3. Filter semantics and deduplication

Filters are pure, deterministic, zero-token predicates evaluated **before** any run is created or
any LLM token is spent:

- **Field path resolution**: `field` addresses the normalized `RoutineEvent` via dot-separated
  segments rooted at `type`, `subject`, `source`, `eventId`, `metadata.<key>`, or
  `payload.<a.b.c>` (rejecting prototype keys `__proto__`, `constructor`, `prototype`). Missing
  intermediate segments resolve to `undefined`.
- **Operators**:
  - `eq` / `neq`: primitive equality (`string | number | boolean`); `caseInsensitive` applies to
    strings.
  - `in` / `not_in`: membership against an array of primitives.
  - `contains` / `not_contains`: substring check on strings or element membership on arrays.
  - `starts_with` / `ends_with`: string prefix/suffix checks.
  - `exists` / `not_exists`: value is neither `undefined` nor `null` (or is).
  - `gt` / `gte` / `lt` / `lte`: finite numeric comparisons.
  - Arbitrary regular expressions are intentionally omitted in M4 to guarantee linear-time
    evaluation on untrusted payloads without introducing a native regex engine dependency.
- **Combination**: `mode: 'all'` (default, logical AND) short-circuits on the first failing rule
  and records that rule in the drop reason (e.g.,
  `filter_mismatch: payload.branch eq "main" (got "feat/wip")`); `mode: 'any'` (logical OR)
  short-circuits on the first matching rule.
- **Evaluation pipeline per incoming event**:
  1. **Boundary sweep for `until.kind === 'event'`**: Evaluate every enabled routine (scheduled or
     event-triggered) whose `until` matches `event.source`. If `expiresAt <= nowMs`, disable as
     `expired` first; otherwise, if `until` matches (`eventTypes` + `filter`), atomically disable
     the routine (`disabled_reason = 'until_event_matched: <source>:<type>'`), write an audit row
     in `automation_event_decisions` (`decision: 'dropped'`, `reason: 'until_event_matched: ...'`),
     emit `automations.changed`, and do not launch a run.
  2. **Candidate selection**: Select remaining enabled routines with `trigger_kind = 'event'` and
     matching `trigger.source === event.source`. (Already-disabled routines are ignored so they do
     not spam the decision log.)
  3. **Per-routine checks (serialized per `automationId`)**:
     - **Expiry / `maxRuns`**: If expired or `runCount >= maxRuns`, auto-disable and record
       `decision: 'dropped'` (`routine_expired` or `max_runs_reached`).
     - **`eventTypes`**: Exact match or prefix wildcard ending in `.*` (e.g., `pull_request.*`).
       Mismatch records `decision: 'dropped'` (`event_type_mismatch: <type>`).
     - **`filter`**: Mismatch records `decision: 'dropped'` (`filter_mismatch: <detail>`).
     - **Atomic deduplication**: Insert `decision: 'allowed'` into `automation_event_decisions`.
       The partial unique index on `(automation_id, source, event_id) WHERE decision = 'allowed'`
       makes concurrent duplicate deliveries race-free: the loser catches the constraint conflict
       and inserts an audit row with `decision: 'dropped'`, `reason: 'duplicate_event'`, creating
       no run.
     - **Scheduler gates (`checkGates`)**: Quiet hours, active hours, and `idleOnly` still apply.
       If blocked by a gate, the filter decision stays `allowed` and is linked to a `skipped` row
       in `automation_runs` (`reason: <gateReason>`), which does not consume `maxRuns` and does not
       notify.
     - **Execution**: Otherwise create the `running` row in `automation_runs`, link `run_id` on
       the `allowed` decision row, and execute the routine.
- **Payload passing into runs**:
  - **`agent` / `code_dry_run`**: `buildAgentPrompt` wraps the event in a bounded (<= 16 KiB)
    structured data block explicitly framed as external event data rather than owner instructions,
    followed by the routine's `prompt`.
  - **`script_only`**: Because `sanitizeScriptEnv` strips `^WIVYN_/i` environment variables, event
    JSON is delivered on **`stdin`** (bounded to 64 KiB) alongside non-secret metadata env vars
    (`ROUTINE_EVENT_SOURCE`, `ROUTINE_EVENT_TYPE`, `ROUTINE_EVENT_ID`, `ROUTINE_AUTOMATION_ID`,
    `ROUTINE_RUN_ID`), preserving secret stripping and avoiding OS env size limits.

### 4. Structured `silent` determination in `agent` mode

`agent` and `code_dry_run` routines must **not** rely on text heuristics or magic prose strings to
decide whether to stay silent. Instead, M4 uses Pi Durable's native structured tool-result and
turn-termination contract—the exact same primitives used by the historical
`plan_ready` tool (removed under [ADR-0041](0041-subagents-v2.md), `control: { terminate: true }`) and
[`extractStagedBranchFromTools`](../../apps/core/src/modules/automations/runner.ts)
(`result.toolResults[].details`):

1. **Dedicated tool `routine_report_silent`**:
   - Registered by `automations` (`rootOnly: true`, `effect: 'none'`, `mutatesState: true`,
     `deferred: false` so routine turns can call it in one step without a `tool_search` detour).
   - Parameters: `{ reason?: string }` (max 500 chars, optional concise explanation of why nothing
     new needs reporting).
   - **Provenance guard**: At execution time, checks the active turn on `call.conversationId` via
     `conversations`. If the active turn's origin is **not** `'routine'`, the tool returns
     `isError: true` (`routine_report_silent is only available during routine runs`) and **never**
     sets `control.terminate`, preventing owner turns or subagents from misusing it.
   - When valid, returns:
     ```ts
     {
       output: [{ type: 'text', text: 'Recorded silent routine outcome.' }],
       details: { silent: true, reason: trimmedReason ?? null },
       control: { terminate: true },
     }
     ```
     `control: { terminate: true }` stops the generation loop immediately so the model cannot both
     declare silence and emit a contradictory alert reply, saving tokens and eliminating ambiguity.
2. **Prompt instruction**: `buildAgentPrompt` appends a short `ROUTINE_SILENT_INSTRUCTION` block
   (matching `CODE_DRY_RUN_INSTRUCTION` so the routine's own prompt stays first on line 1)
   explaining that if nothing new is worth reporting to the owner, the agent should call
   `routine_report_silent({ reason })` instead of writing a prose reply.
3. **Runner settlement rules (`runner.ts`)**:
   - Inspects `result.toolResults` for a non-error `routine_report_silent` entry whose `details`
     parses against `RoutineSilentDetailsSchema` (`{ silent: true, reason: string | null }`).
     Because Pi Durable sets `record.answer` on the `pi.assistant` entry that emitted a
     `control: { terminate: true }` tool call while the corresponding `pi.tool-result` entry is
     appended immediately after it, `readConversationRequestResult`
     ([`projections.ts`](../../apps/core/src/modules/conversations/projections.ts)) includes any
     trailing `pi.tool-result` entries matching tool calls from `answerBound` (strictly before
     `nextBound`) so `result.toolResults` reliably carries `routine_report_silent`'s structured
     details.
   - For `agent` mode: if present (or if an injected test `agentHandler` returns `{ silent: true }`),
     finalize `automation_runs` with `status: 'silent'`, `summary: null`, `stdout: null`,
     `silentReason: reason ?? 'no_changes'`.
   - For `code_dry_run` mode:
     - If a staged LayerFS branch exists, the run actually produced staged edits and settles as
       `succeeded` (a staged branch is always reportable).
     - If no staged branch exists **and** `routine_report_silent` succeeded, settle as `silent`
       ("checked codebase, no fix needed").
     - If no staged branch exists and `routine_report_silent` was **not** called, preserve existing
       failure `dry_run_no_staged_branch`.
   - `script_only` keeps its existing behavior (exit 0 + empty stdout -> `status: 'silent'`,
     `silentReason: 'empty_stdout'`).
4. **End-to-end silence across all notification sinks**:
   - `automations`: `notifyCompleted` emits `automations.runCompleted` and invokes `onRunCompleted`
     listeners **only** when `status === 'succeeded' || status === 'failed'`—never for `silent` or
     `skipped`.
   - `channels` (Telegram): already subscribes to `automations.onRunCompleted`, so `silent` runs
     never forward to Telegram.
   - `notifications` ([`apps/core/src/modules/notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts)):
     - In `settled()`, skip turns whose `last.provenance?.kind === 'routine'`. This eliminates the
       race condition between Pi Durable turn settlement and `automations` classification and stops
       `notifications.posted` from firing on `silent` routine turns (or firing `completed` on a
       `code_dry_run` turn that failed `dry_run_no_staged_branch`).
     - In `ready()`, if `ctx.has('automations')`, subscribe to `automations.onRunCompleted` and
       emit `notifications.posted` (`kind: 'completed'` for `succeeded`, `kind: 'failed'` for
       `failed`, deterministic `eventId: '${kind}:${run.requestId}'`) only for non-silent runs with
       `run.conversationId` and `run.requestId`.

### 5. Routine provenance and final-answer delivery

Every `agent` and `code_dry_run` run—scheduled (`cron` / `interval` / `once`), manual (`runNow`),
or event-triggered (`webhook`, `ingestEvent`, or any `EventSource`)—uses the exact same M3
admission and delivery boundaries ([ADR-0032](0032-feedback-provenance.md)):

- **Admission**: Always call `conversations.admitRoutineTrigger` with `requestId` (deterministic
  UUIDv5 of `runId`) and `routine: { automationId, runId, name }`. This persists
  `origin: 'routine'` in `Admissions`, writes a `wivyn.routine-trigger` entry, emits wire
  `provenance: { kind: 'routine', automationId, runId, name }` (omitting legacy `source`), and
  keeps routine prompts out of owner search (`session_search`), evidence turns, mind introspection,
  compaction `[user]` labels, auto-titling, and `last_owner_at`.
- **Final-answer-only delivery**: On `result.status === 'answered'` (and non-silent), `runner.ts`
  delivers strictly `result.finalAnswer` (never `result.reply`), setting `summary` and `stdout`
  from `result.finalAnswer` alone (falling back to `summary: 'Completed'`, `stdout: null` if a
  non-silent turn produced no final assistant text). Pre-tool-call narration and superseded
  `onYield` candidate answers are never placed in `automation_runs.summary`, `stdout`,
  `automations.runCompleted`, or Telegram forwards.

### 6. Run history, filter audit log, and query interfaces

Every routine execution and every event filter evaluation is durably recorded and queryable:

- **Runs (`automation_runs`)**: Records start (`startedAt`), end (`finishedAt`), status
  (`running | succeeded | silent | failed | skipped`), trigger coordinates (`triggerKind`,
  `eventSource`, `eventType`, `eventId`), `requestId`, `conversationId`, `stagedBranch`, `reason`,
  `silentReason`, `summary`, `stdout`, and failure `error`.
  - Protocol query: `automations.runs({ automationId?, status?, limit? })`.
  - Deferred agent tool: `automation_runs({ automationId?, status?, limit? })`.
- **Filter decisions (`automation_event_decisions`)**: Records every `allowed` and `dropped`
  decision with `automationId`, `source`, `eventType`, `eventId`, `subject`, `decision`, `reason`,
  linked `runId` (when allowed), bounded `payloadPreview` (<= 2,000 chars, secrets stripped), and
  `decidedAt`.
  - Protocol query: `automations.eventDecisions({ automationId?, source?, decision?, limit? })`.
  - Deferred agent tool: `automation_event_decisions({ automationId?, source?, decision?, limit? })`.
- Existing `automation_create` and `automation_update` tools gain optional `trigger`, `expiresAt`,
  `maxRuns`, and `until` parameters so Wivyn can create and manage event-triggered and bounded
  routines directly.

### 7. Bounded routines (`expiresAt`, `maxRuns`, and `until`)

Routines support three composable, orthogonal stop boundaries:

1. **Wall-clock expiration (`expiresAt`)**: ISO-8601 timestamp (`expires_at` epoch ms). Creating or
   enabling a routine whose `expiresAt <= ctx.now()` fails with
   `ModuleError('automation_already_expired')`.
2. **Execution ceiling (`maxRuns`)**: Positive integer cap on executed runs (`succeeded`, `silent`,
   and `failed`). `skipped` gate deferrals do **not** increment `run_count` and do not burn the
   budget.
3. **Condition stop (`until`)**:
   - `{ kind: 'event', source, eventTypes?, filter? }`: Stops the routine (whether scheduled or
     event-triggered) when a matching event arrives from `source`.
   - `{ kind: 'first_success' }`: Stops the routine immediately after its first non-silent
     `succeeded` run.

**Automatic deactivation semantics**:

- Boundaries are enforced at four points: creation/`update({ enabled: true })`, every `drainDue`
  tick (via an explicit expiry sweep covering both scheduled and event-triggered routines), event
  ingestion (`sink.ingest`), and post-run finalization (`executeRecord`).
- When a boundary triggers, Core atomically sets `enabled = 0`, `next_run_at = NULL`,
  `disabled_at = nowMs`, and `disabled_reason = <reason>` (`expired`, `max_runs_reached`,
  `until_event_matched: <source>:<type>`, or `until_first_success`), and emits
  `automations.changed`.
- Explicit owner disable via `update({ id, enabled: false })` records `disabled_at = nowMs`,
  `disabled_reason = 'manual'`. Explicit owner re-enable via `update({ id, enabled: true })`
  validates `expiresAt`, clears `disabled_at` and `disabled_reason`, and resets `run_count = 0`
  when re-enabling after `max_runs_reached`.
- **Manual execution & single-flight lifecycle contract**:
  - `runNow(id)` permits manually disabled routines (`disabled_reason = 'manual'`) until an
    automatic stop boundary is reached; once `expiresAt`, `maxRuns`, or `until` (`first_success` or
    `event`) triggers—including from a manual run on a manually disabled routine—Core persists the
    automatic `disabled_reason` before rejecting further manual runs (`automation_expired`,
    `automation_max_runs_reached`, `automation_stopped_by_until`) and requires explicit
    re-enablement via `update({ id, enabled: true })`.
  - Single-flight concurrency is enforced by durable `automation_runs` rows (`status = 'running'`),
    not by holding an in-process lock across run execution. Consequently, `runNow(id)` rejects
    immediately with `ModuleError('automation_busy')` whenever a run for that routine is already
    `running` (preventing deadlocks when a routine's agent invokes `automation_run_now` on itself
    or forms a mutual invocation cycle, and when a recovered run is awaiting reconciliation).
  - Matching incoming events that arrive while a routine has an in-flight `running` row (live or
    recovered/unwatched) and remaining `maxRuns` budget are durably persisted in
    `automation_deferred_events` instead of being discarded, and are automatically drained and
    audited (`allowed` + run or `dropped` with exact stop reason) as soon as the in-flight run
    settles.
  - Event IDs are strictly bounded to `<= 300` characters across all sources without silent
    truncation (webhook returns `400 event_id_too_long`; IPC/store rejects oversized IDs).
  - `automations.ingestEvent` and `automations.runs` enforce both record limits and a serialized
    UTF-8 reply byte ceiling below `WIRE_LIMITS.replyBytes`, reporting accurate totals/`truncated`
    and allowing omitted results to be retrieved via `eventId` and `offset` pagination.

### 8. Reuse with M2 and M3

- **Reuse of M3 ([ADR-0032](0032-feedback-provenance.md))**: Direct reuse of
  `conversations.admitRoutineTrigger`, `wivyn.routine-trigger`, `Turn.provenance` (in
  `notifications`), and `RequestResult.finalAnswer` (in `runner.ts`), with zero new conversation
  entry kinds or provenance schemas.
- **Reuse of M2 ([ADR-0031](0031-background-task-ledger.md))**:
  - **Shared durability & recovery architecture**: `automations` adopts M2's ledger discipline:
    deterministic UUIDv5 `requestId` derived from `runId` (persisted on `automation_runs` before
    admission), atomic conditional updates (`WHERE id = ? AND status = 'running'`) so only one
    winner finalizes a run, increments `run_count`, and notifies, per-`automationId` in-process
    serialization, and non-blocking `ready()` reconciliation that awaits
    `conversations.recovered()` before draining schedules or starting `EventSource`s.
  - **Crash recovery of in-flight runs**: On startup, `script_only` `running` rows (`request_id IS NULL`)
    are marked `failed: interrupted_by_restart` immediately in `start()`. In `ready()` after
    `conversations.recovered()`, in-flight `agent` / `code_dry_run` `running` rows
    (`request_id IS NOT NULL`) are reconciled via `conversations.submission` / `requestResult`:
    already-settled turns finalize accurately (`succeeded` / `silent` / `failed`), still-active
    turns re-attach `submission.wait(BACKGROUND_CONTEXT)` when models are ready, and confirmed
    unsubmitted rows fail with `interrupted_before_start`.
  - **Why `automation_runs` is NOT merged into `tasks.sqlite`**: `tasks.sqlite`
    ([`apps/core/src/modules/task/ledger.ts`](../../apps/core/src/modules/task/ledger.ts)) is
    private to the `task` module and models parent-owned delegated subagents (`owner_conversation_id`,
    `child_conversation_id`, `kind IN ('explore', 'general')`, `wivyn.task-report` parent
    admission). `automations.sqlite` is private to `automations` and models zero-token scripts,
    schedules, event triggers, filter decisions, and boundedness. Keeping each module's ledger
    private respects Core's module isolation boundary while allowing routines to delegate
    background `task` subagents into `tasks.sqlite` cleanly and allowing M6 briefings to read both
    modules through their typed `ModuleApis`.

### 9. Migration and backwards compatibility

- **SQLite migration**: `openAutomationsStore` inspects `PRAGMA table_info(automations)` and
  `PRAGMA table_info(automation_runs)` on open and executes idempotent `ALTER TABLE ... ADD COLUMN`
  for any missing M4 columns, plus `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` for
  `automation_event_decisions`, `event_source_cursors`, and new indexes. Existing pre-M4 rows
  default to `trigger_kind = 'schedule'`, `run_count = 0`, and `NULL` for new optional columns.
  No data rewrite or downtime is required.
- **Wire & tool compatibility**: Existing `automations.create` / `update` / `list` / `runs` /
  `runNow` callers continue to work without supplying any new fields. Existing `Automation` and
  `AutomationRun` payloads remain valid supersets with optional fields omitted or populated as
  appropriate. Legacy `scheduleKind` stays populated on event-triggered routines so unmodified
  Swift UI builds decode and render without crashing or failing to compile.

### 10. Test plan

1. **Structured `silent` for `agent` and `code_dry_run`**:
   - Agent routine calls `routine_report_silent({ reason })` -> turn terminates cleanly, run
     records `status: 'silent'`, `silentReason`, `summary: null`, `stdout: null`; zero
     `automations.runCompleted` events, zero `notifications.posted` events, and zero Telegram
     forwards.
   - `routine_report_silent` called during an owner conversation turn -> returns `isError: true`
     and does **not** terminate the owner turn.
   - `code_dry_run` calling `routine_report_silent` with no staged branch -> `silent`; without
     `routine_report_silent` and no staged branch -> `failed: dry_run_no_staged_branch` (and
     `notifications.posted` emits `failed`, not `completed`).
   - Non-silent `agent` routine -> `status: 'succeeded'`, emits `automations.runCompleted`,
     forwards to Telegram (when enabled), and emits `notifications.posted` (`completed:<requestId>`).
2. **Routine provenance and final-answer-only delivery (scheduled + event-triggered)**:
   - Event-triggered `agent` run goes through `admitRoutineTrigger` (`wivyn.routine-trigger`,
     wire `provenance.kind === 'routine'`), stays isolated from `session_search`, `evidenceTurns`,
     compaction `[user]`, and auto-titling.
   - Turn with pre-tool-call narration + tool call + final answer (and turn with `onYield`
     superseded candidate + final answer) delivers **only** `result.finalAnswer` in `summary`,
     `stdout`, `runCompleted`, and Telegram forwarding.
3. **Pluggable `EventSource` and `webhook` ingress**:
   - Custom injected `EventSource` persists/reads cursors via `getCursor` / `setCursor` across
     restart and drives event-triggered routines through `sink.ingest`.
   - `WebhookEventSource` on loopback verifies valid HMAC-SHA256, rejects invalid signature (`401`)
     and oversized body (`413`), strips secret headers from `metadata`, and passes event JSON via
     `stdin` to `script_only` routines while keeping `sanitizeScriptEnv` intact.
4. **Filter semantics, deduplication, and audit query**:
   - Every operator (`eq`, `neq`, `in`, `not_in`, `contains`, `not_contains`, `starts_with`,
     `ends_with`, `exists`, `not_exists`, `gt`/`gte`/`lt`/`lte`), `mode: 'all' | 'any'`,
     `caseInsensitive`, `eventTypes` prefix wildcards, and prototype-key rejection.
   - Dropped events create zero runs and zero LLM calls while persisting `decision: 'dropped'` with
     exact reason, queryable via `automations.eventDecisions` and `automation_event_decisions`.
   - Concurrent duplicate `(automationId, source, eventId)` deliveries run exactly once; the
     duplicate is audited as `dropped: duplicate_event`.
   - Quiet hours / active hours / `idleOnly` gate on an allowed event creates a `skipped` run
     linked to the `allowed` decision without consuming `maxRuns`.
5. **Bounded routines (`expiresAt`, `maxRuns`, `until`)**:
   - `expiresAt` disables both scheduled and event-triggered routines once `now >= expiresAt` and
     records `disabledReason: 'expired'`; creating with past `expiresAt` is rejected.
   - `maxRuns` disables after N executed runs (`succeeded` / `silent` / `failed`), ignoring
     `skipped` runs, and records `disabledReason: 'max_runs_reached'`.
   - `until: { kind: 'event', ... }` disables a **scheduled** routine when the matching stop event
     arrives (`disabledReason: 'until_event_matched: ...'`) and prevents further ticks.
   - `until: { kind: 'first_success' }` keeps running across `silent` runs and disables immediately
     after the first `succeeded` run (`disabledReason: 'until_first_success'`).
   - Re-enabling via `update({ id, enabled: true })` clears `disabledAt`/`disabledReason` and
     resets `runCount` after `max_runs_reached`.
6. **Crash recovery and migration**:
   - Reopening an existing pre-M4 `automations.sqlite` upgrades cleanly in place with all prior
     automations, runs, and standing orders intact.
   - Kill-and-reopen mid-agent-run reconciles the `running` row via `(conversationId, requestId)`
     without duplicate admission or double `runCompleted`, while `script_only` `running` rows mark
     `interrupted_by_restart`.
7. **Protocol and Swift parity**:
   - `packages/protocol/src/swift.test.ts` passes after `pnpm swift`, and `pnpm run docs` passes
     after `pnpm docs:generate`.

### 11. Out of scope and deferred items

- **Approval flows, permission layers, and high-risk operation gates**: Explicitly forbidden by
  [ADR-0014](0014-v2-architecture.md).
- **macOS / frontend UI changes**: No edits under `apps/macos/Wivyn/`; only the generated
  `Protocol.generated.swift` stays synchronized.
- **Concrete email and GitHub `EventSource` adapters**: Deferred to a later slice/milestone once
  connector auth and OAuth (M8) are in place; M4 establishes the `EventSource` interface, cursor
  storage, and `webhook` + IPC ingestion.
- **Public internet webhook hosting / tunnels**: `WebhookEventSource` binds loopback only; remote
  exposure stays outside Core.
- **Per-routine delivery routing, digest batching, and proactive frequency budgets**: Deferred to
  M6 (proactivity & briefings).
- **Retiring legacy `Automation.scheduleKind` on event-triggered routines**: Deferred until the
  macOS UI rewrite consumes `Automation.trigger` directly.

## Consequences

- **Reliable low-noise routines**: Using `routine_report_silent` with `control: { terminate: true }`
  and delegating routine desktop notifications to `automations.onRunCompleted` guarantees silent
  agent runs produce zero false alerts across desktop notifications, IPC events, and Telegram,
  without brittle prose parsing.
- **Extensible event architecture without a plugin host**: Adding email, GitHub, or internal Core
  event producers later requires only implementing `EventSource` and emitting normalized
  `RoutineEvent` objects; filtering, deduplication, `until` termination, audit logging, and
  provenance stay centralized.
- **Zero macOS UI churn during transition**: Keeping existing `AutomationScheduleKind` /
  `AutomationRunStatus` / `AutomationMode` enums closed and adding optional fields lets
  `Protocol.generated.swift` regenerate cleanly while unmodified Swift views continue to build.
- **Clean M2/M3 layering**: Core preserves strict module-private SQLite ownership while sharing
  M2's crash-resilient ledger discipline and M3's verifiable `routine` provenance and
  `finalAnswer`-only delivery across both scheduled and event-driven routines.
