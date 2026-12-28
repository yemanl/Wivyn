# ADR-0035: Unify proactive outreach, quiet hours, routine delivery routing, and structured briefings in a `proactivity` module

> **Accepted** Introduce a Core `proactivity` module backed by `proactivity.sqlite` as the single source of truth for IANA-timezone quiet hours, hourly/daily proactive frequency budgets, per-topic/per-routine overrides, digest batching, change-detected cross-module briefings, and a unified outreach gate + ledger—directly replacing `pulse` `quiet_hours`, cross-database SQLite reads in `automations`, and uncoordinated notification/Telegram forwarding paths without compatibility bridges.

## Context

Wivyn already has durable background subagents (M2, [ADR-0031](0031-background-task-ledger.md)), five-kind input provenance and final-answer delivery (M3, [ADR-0032](0032-feedback-provenance.md)), event-driven silent-capable routines (M4, [ADR-0033](0033-routines.md)), and journaled typed memory with first-class `workstream` records (M5, [ADR-0034](0034-typed-memory.md)). However, proactive outreach across Core is currently fragmented across five independent paths with duplicated quiet-hours logic, a module-isolation violation, no frequency budgets, no digest batching, and no cross-module briefings:

1. **Fragmented proactive outreach paths with no unified gate, budget, or durable ledger**:
   - **Desktop notifications (`notifications`)**: [`apps/core/src/modules/notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts) (lines 63–85, 177–230) subscribes directly to `conversations.onWorking` and `automations.onRunCompleted`. Every `backgroundTask`-provenance settled turn (admitted by [`apps/core/src/modules/task/background.ts`](../../apps/core/src/modules/task/background.ts), lines 261–297) and every non-silent routine run posts `notifications.posted` unconditionally with no quiet-hours check in Core, no hourly/daily cap, and only an in-memory `announcedRequests` set (line 24) that resets on restart. In addition, line 212 (`if (!run.conversationId || !run.requestId) return;`) silently drops desktop notifications for alerting `script_only` routines.
   - **Telegram forwarding (`channels`)**: [`apps/core/src/modules/channels/index.ts`](../../apps/core/src/modules/channels/index.ts) (lines 311–325, 427–431) subscribes independently to `automations.onRunCompleted` and forwards every `succeeded` / `failed` routine run whenever `forwardAutomations` is true, bypassing quiet hours, budgets, deduplication, and per-routine routing. Meanwhile, `forwardReminders` is persisted in [`apps/core/src/modules/channels/schema.ts`](../../apps/core/src/modules/channels/schema.ts) (lines 23, 126) and [`packages/protocol/src/modules/channels.ts`](../../packages/protocol/src/modules/channels.ts) (lines 15, 52) but is never wired to reminder firing. The `telegram_send` tool ([`apps/core/src/modules/channels/commands.ts`](../../apps/core/src/modules/channels/commands.ts), lines 81–160) sends directly regardless of caller provenance, allowing non-owner turns to bypass outreach policy.
   - **Reminders (`pulse/reminders.ts`)**: [`apps/core/src/modules/pulse/reminders.ts`](../../apps/core/src/modules/pulse/reminders.ts) (lines 177–203) checks a `pulse.sqlite`-local `quiet_hours` table and emits `pulse.reminder` directly without a proactive ledger, frequency budget, or Telegram delivery.
   - **Waking presence (`pulse/presence.ts`)**: [`apps/core/src/modules/pulse/presence.ts`](../../apps/core/src/modules/pulse/presence.ts) (lines 14, 199–205) and [`apps/core/src/modules/pulse/index.ts`](../../apps/core/src/modules/pulse/index.ts) (lines 174–175) emit `pulse.presence` unconditionally whenever sleep phase 4 commits new presence text, and [`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts) (lines 128–137) serves unshown presence without checking quiet hours, budgets, or topic mutes. (Note: [`apps/core/src/modules/pulse/digests.ts`](../../apps/core/src/modules/pulse/digests.ts) is the Mind Merkle tamper-detection verifier, unrelated to proactive briefings or digest batching.)
2. **Duplicated, host-timezone-only quiet hours and a cross-SQLite isolation violation**:
   - `quiet_hours` lives in `pulse.sqlite` ([`apps/core/src/modules/pulse/reminders.ts`](../../apps/core/src/modules/pulse/reminders.ts), lines 6–44, 74–97; listed in `PULSE_RUNTIME_TABLES` at [`apps/core/src/runtime/mind-seed.ts`](../../apps/core/src/runtime/mind-seed.ts), line 24) and is exposed only via the `pulse.quietHours` IPC method ([`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts), lines 309–312; [`packages/protocol/src/modules/pulse.ts`](../../packages/protocol/src/modules/pulse.ts), lines 21–28, 81–84). `PulseApi` ([`apps/core/src/modules/pulse/types.ts`](../../apps/core/src/modules/pulse/types.ts), lines 4–16) does not even expose `quietHours()`.
   - Because `PulseApi` lacks `quietHours()`, `readPulseQuietHours` in [`apps/core/src/modules/automations/runner-helpers.ts`](../../apps/core/src/modules/automations/runner-helpers.ts) (lines 385–415) falls back to directly opening `pulse/pulse.sqlite` read-only via `new DatabaseSync(...)`—violating Core's strict module-private SQLite ownership boundary.
   - Both [`apps/core/src/modules/pulse/reminders.ts`](../../apps/core/src/modules/pulse/reminders.ts) (lines 36–44) and [`apps/core/src/modules/automations/cron.ts`](../../apps/core/src/modules/automations/cron.ts) (lines 444–447) duplicate `isInQuietHours` using `new Date(nowMs).getHours()`, with no persisted IANA timezone.
3. **Missing per-routine delivery routing and digest batching**:
   - [ADR-0033](0033-routines.md) (Section 11) explicitly deferred per-routine delivery routing (`immediate | digest | muted`), digest batching, and proactive frequency budgets to Milestone M6. Currently `automations` ([`apps/core/src/modules/automations/schema.ts`](../../apps/core/src/modules/automations/schema.ts), lines 82–114; [`packages/protocol/src/modules/automations.ts`](../../packages/protocol/src/modules/automations.ts), lines 96–140) has no delivery mode, channel/target routing, or topic classification.
4. **Missing cross-module briefings and read-only `ModuleApis` for delta aggregation**:
   - [ADR-0033](0033-routines.md) (Section 8) envisioned M6 briefings reading `task` and `automations` (and now M5 `memory`) strictly through typed `ModuleApis`. Currently:
     - `TaskApi.listTasks` ([`apps/core/src/modules/task/index.ts`](../../apps/core/src/modules/task/index.ts), line 39) requires a single `ownerConversationId` and cannot query cross-conversation task transitions.
     - `AutomationsApi` ([`apps/core/src/modules/automations/index.ts`](../../apps/core/src/modules/automations/index.ts), lines 53–86) lacks `get(id)` and timestamp `sinceMs` filtering on `runs(...)` and `eventDecisions(...)`.
     - `MemoryApi` ([`apps/core/src/modules/memory/types.ts`](../../apps/core/src/modules/memory/types.ts), lines 26–61) exposes relevance-ranked `recall(...)` with coarse `YYYY-MM-DD` dates, but cannot enumerate `workstream` records or recent typed facts by epoch-ms watermark.

**Architectural constraints**: Consistent with [ADR-0014](0014-v2-architecture.md), [ADR-0034](0034-typed-memory.md), and the owner's direct-refactor policy, M6 introduces **no** approval flows or permission layers, **no** plugin manager, **no** compatibility bridges or dual quiet-hours stores, and **no** third-party dependencies. Only Core owns SQLite, and every cross-module read or write passes strictly through typed `ModuleApis`.

## Decision

Milestone M6 adds a fixed built-in **`proactivity`** module backed by **`proactivity.sqlite`**, unifies quiet hours (with IANA timezone), frequency budgets, overrides, digest batching, change-detected briefings, and proactive delivery gating inside it, and directly deletes legacy duplicate paths across `pulse`, `automations`, `notifications`, and `channels`.

### 1. Module architecture and SQLite storage (`proactivity.sqlite`)

`proactivity` (`apps/core/src/modules/proactivity/`) is registered as a built-in module in [`apps/core/src/modules/index.ts`](../../apps/core/src/modules/index.ts) (`BUILT_IN_MODULE_NAMES` and `builtInModules()`), marked `rootOnly: true` so subagents never mutate owner outreach preferences or trigger briefings. All cross-module subscriptions and recovery hooks wire up in `ready()` so behavior never depends on install order.

**Storage boundary**: `proactivity` owns `<dataDirectory>/modules/proactivity/proactivity.sqlite` (`ctx.directory`, WAL mode, `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`). Operational proactivity state is deliberately kept **outside** `pulse.sqlite` and the four-store Mind journal ([ADR-0022](0022-mind.md)): preferences, frequency budgets, digest queues, briefings, and outreach audit rows are operational delivery state, not cognitive beliefs that should be rewound by `pulse.revert` or `pulse.revertSleep`. Likewise, M6 digest batching (`digest_items`) is completely separate from [`apps/core/src/modules/pulse/digests.ts`](../../apps/core/src/modules/pulse/digests.ts), which remains the Mind Merkle tamper-detection verifier.

#### Authoritative SQL schema (`proactivity.sqlite`)

```sql
CREATE TABLE IF NOT EXISTS proactivity_preferences (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  quiet_enabled INTEGER NOT NULL DEFAULT 1,
  quiet_start_minute INTEGER NOT NULL DEFAULT 1380
    CHECK(quiet_start_minute BETWEEN 0 AND 1439),
  quiet_end_minute INTEGER NOT NULL DEFAULT 480
    CHECK(quiet_end_minute BETWEEN 0 AND 1439),
  timezone TEXT NOT NULL,
  max_per_hour INTEGER NOT NULL DEFAULT 4 CHECK(max_per_hour BETWEEN 0 AND 100),
  max_per_day INTEGER NOT NULL DEFAULT 16 CHECK(max_per_day BETWEEN 0 AND 500),
  default_delivery TEXT NOT NULL DEFAULT 'desktop'
    CHECK(default_delivery IN ('desktop', 'telegram', 'both')),
  briefing_morning_enabled INTEGER NOT NULL DEFAULT 1,
  briefing_morning_minute INTEGER NOT NULL DEFAULT 510
    CHECK(briefing_morning_minute BETWEEN 0 AND 1439),
  briefing_evening_enabled INTEGER NOT NULL DEFAULT 0,
  briefing_evening_minute INTEGER NOT NULL DEFAULT 1140
    CHECK(briefing_evening_minute BETWEEN 0 AND 1439),
  briefing_delivery TEXT NOT NULL DEFAULT 'default'
    CHECK(briefing_delivery IN ('default', 'desktop', 'telegram', 'both')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proactivity_overrides (
  scope_kind TEXT NOT NULL CHECK(scope_kind IN ('topic', 'routine')),
  scope_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('allow', 'digest', 'muted')),
  delivery_channel TEXT
    CHECK(delivery_channel IS NULL OR delivery_channel IN ('desktop', 'telegram', 'both')),
  muted_until INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(scope_kind, scope_id)
);

CREATE TABLE IF NOT EXISTS briefings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('morning', 'evening', 'on_demand')),
  slot_key TEXT,
  window_start_at INTEGER NOT NULL,
  window_end_at INTEGER NOT NULL,
  outcome TEXT NOT NULL
    CHECK(outcome IN ('delivered', 'silent_no_changes', 'deferred', 'failed')),
  digest_item_count INTEGER NOT NULL DEFAULT 0,
  task_change_count INTEGER NOT NULL DEFAULT 0,
  routine_change_count INTEGER NOT NULL DEFAULT 0,
  memory_change_count INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT,
  sections_json TEXT CHECK(sections_json IS NULL OR json_valid(sections_json)),
  rendered_text TEXT,
  delivery_channels_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(delivery_channels_json)),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS briefings_slot_key
  ON briefings(slot_key) WHERE slot_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS briefings_created
  ON briefings(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS digest_items (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'task', 'system')),
  source_id TEXT NOT NULL,
  automation_id TEXT,
  topic TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  conversation_id TEXT,
  request_id TEXT,
  delivery_channel TEXT NOT NULL DEFAULT 'desktop'
    CHECK(delivery_channel IN ('desktop', 'telegram', 'both')),
  delivery_target TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'included', 'expired', 'dropped')),
  briefing_id TEXT REFERENCES briefings(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  included_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS digest_items_dedup
  ON digest_items(dedup_key);
CREATE INDEX IF NOT EXISTS digest_items_status_created
  ON digest_items(status, created_at ASC);
CREATE INDEX IF NOT EXISTS digest_items_briefing
  ON digest_items(briefing_id) WHERE briefing_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS briefing_cursors (
  key TEXT PRIMARY KEY,
  last_briefing_id TEXT REFERENCES briefings(id) ON DELETE SET NULL,
  last_delivered_fingerprint TEXT,
  last_checked_at INTEGER NOT NULL,
  last_delivered_at INTEGER,
  task_watermark_ms INTEGER NOT NULL DEFAULT 0,
  task_watermark_id TEXT NOT NULL DEFAULT '',
  routine_run_watermark_ms INTEGER NOT NULL DEFAULT 0,
  routine_run_watermark_id TEXT NOT NULL DEFAULT '',
  routine_decision_watermark_ms INTEGER NOT NULL DEFAULT 0,
  routine_decision_watermark_id TEXT NOT NULL DEFAULT '',
  memory_record_watermark_ms INTEGER NOT NULL DEFAULT 0,
  memory_record_watermark_path TEXT NOT NULL DEFAULT '',
  memory_fact_watermark_ms INTEGER NOT NULL DEFAULT 0,
  memory_fact_watermark_id TEXT NOT NULL DEFAULT '',
  snapshot_hashes_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot_hashes_json)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS proactive_ledger (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'briefing', 'task', 'system')),
  source_id TEXT NOT NULL,
  topic TEXT,
  urgency TEXT NOT NULL CHECK(urgency IN ('urgent', 'normal', 'digest')),
  decision TEXT NOT NULL CHECK(decision IN (
    'pending', 'delivered', 'buffered_digest', 'deferred_quiet',
    'suppressed_muted', 'suppressed_budget', 'suppressed_dedup',
    'suppressed_no_channel', 'failed'
  )),
  reason TEXT NOT NULL,
  channels_attempted_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(channels_attempted_json)),
  channels_delivered_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(channels_delivered_json)),
  counts_toward_budget INTEGER NOT NULL DEFAULT 0 CHECK(counts_toward_budget IN (0, 1)),
  conversation_id TEXT,
  request_id TEXT,
  title TEXT NOT NULL,
  body_preview TEXT,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS proactive_ledger_terminal_dedup
  ON proactive_ledger(dedup_key)
  WHERE decision IN ('pending', 'delivered', 'buffered_digest');
CREATE INDEX IF NOT EXISTS proactive_ledger_budget
  ON proactive_ledger(counts_toward_budget, created_at DESC);
CREATE INDEX IF NOT EXISTS proactive_ledger_source
  ON proactive_ledger(source_kind, created_at DESC);

CREATE TABLE IF NOT EXISTS proactive_dispatches (
  ledger_id TEXT PRIMARY KEY REFERENCES proactive_ledger(id) ON DELETE CASCADE,
  dedup_key TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK(source_kind IN ('routine', 'reminder', 'presence', 'briefing', 'task', 'system')),
  source_id TEXT NOT NULL,
  desktop_pending INTEGER NOT NULL DEFAULT 0 CHECK(desktop_pending IN (0, 1)),
  desktop_delivered INTEGER NOT NULL DEFAULT 0 CHECK(desktop_delivered IN (0, 1)),
  desktop_payload_json TEXT CHECK(desktop_payload_json IS NULL OR json_valid(desktop_payload_json)),
  telegram_pending_chats_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(telegram_pending_chats_json)),
  telegram_delivered_chats_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(telegram_delivered_chats_json)),
  telegram_payload_json TEXT CHECK(telegram_payload_json IS NULL OR json_valid(telegram_payload_json)),
  counts_toward_budget INTEGER NOT NULL DEFAULT 0 CHECK(counts_toward_budget IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS briefing_pending_commits (
  briefing_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL REFERENCES proactive_ledger(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at INTEGER NOT NULL
);
```

### 2. Preferences model, defaults, and single source of truth for quiet hours

#### 2.1 Preferences and defaults

On first startup, `proactivity` initializes `proactivity_preferences (id = 1)` with:

| Setting | Default | Notes |
| --- | --- | --- |
| `quietHours.enabled` | `true` | Active overnight by default |
| `quietHours.startMinute` | `1380` (23:00) | Inclusive minute of local day (`0..1439`) |
| `quietHours.endMinute` | `480` (08:00) | Exclusive minute of local day (`0..1439`) |
| `quietHours.timezone` | Host IANA zone (`Intl.DateTimeFormat().resolvedOptions().timeZone \|\| 'UTC'`) | Validated on every write with `Intl.DateTimeFormat`; invalid strings throw `ModuleError('invalid_timezone')` |
| `maxPerHour` | `4` | Rolling 60-minute cap on budget-counted proactive deliveries (`0..100`) |
| `maxPerDay` | `16` | Calendar-day cap evaluated from local midnight in `quietHours.timezone` (`0..500`) |
| `defaultDelivery` | `'desktop'` | `'desktop' \| 'telegram' \| 'both'` |
| `briefings.morningEnabled` | `true` | Scheduled daily morning slot |
| `briefings.morningMinute` | `510` (08:30) | Evaluated in `quietHours.timezone` |
| `briefings.eveningEnabled` | `false` | Opt-in evening slot |
| `briefings.eveningMinute` | `1140` (19:00) | Evaluated in `quietHours.timezone` |
| `briefings.delivery` | `'default'` | `'default'` inherits `defaultDelivery`; or explicit `'desktop' \| 'telegram' \| 'both'` |

**Timezone evaluation (zero new dependencies)**: All quiet-hours checks, daily budget start-of-day boundaries, and morning/evening briefing slot calculations use Node's built-in `Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(...)` (normalizing `hour === 24` to `0`).
- Quiet hours are active when `enabled === true && startMinute !== endMinute` and either `startMinute < endMinute ? (m >= startMinute && m < endMinute) : (m >= startMinute || m < endMinute)`.
- Daily budget counts `proactive_ledger` rows with `counts_toward_budget = 1 AND created_at >= startOfDayMsInTimeZone(nowMs, prefs.timezone)` rather than storing a fixed date column, so changing `timezone` immediately reflects the new local day accurately.

#### 2.2 Topic and routine overrides

`proactivity_overrides` stores per-topic (`scope_kind = 'topic'`, normalized slug `^[a-z0-9][a-z0-9._-]{0,63}$`, covering built-in topics `'reminders'`, `'presence'`, `'tasks'`, `'briefings'` and user/routine tags like `'github'`, `'ci'`, `'email'`) and per-routine (`scope_kind = 'routine'`, `scope_id = automationId`) rules:
- `mode`: `'allow'` (deliver immediately subject to quiet/budget), `'digest'` (batch into `digest_items`), or `'muted'` (hard suppress).
- `deliveryChannel`: optional channel override (`'desktop' | 'telegram' | 'both' | null`).
- `mutedUntil`: optional ISO-8601 expiry timestamp (`muted_until` epoch ms) for temporary snoozes ("mute CI for 2 hours"). Expired overrides (`muted_until <= nowMs`) are ignored during evaluation and pruned lazily.

**Resolution precedence** (most specific wins):
1. Active `routine` override (`scope_kind = 'routine'`, `scope_id = automationId`)—overrides both topic rules and the routine's own `delivery` field.
2. Active `topic` override (`scope_kind = 'topic'`, `scope_id = topic`)—`'muted'` silences all items in the topic; `'digest'` downgrades immediate items to digest without un-muting a routine whose own `delivery` is `'muted'`; `'allow'` falls through to the routine's own `delivery` field.
3. The routine's own `delivery` / `deliveryChannel` / `deliveryTarget` (or default `'immediate'` for non-routine sources).
4. Global `proactivity_preferences` (`defaultDelivery`, `quietHours`, `maxPerHour`, `maxPerDay`).

#### 2.3 Single source of truth for quiet hours (no compatibility layer)

`proactivity_preferences` in `proactivity.sqlite` is the **sole** quiet-hours store in Core. Per the owner's direct-refactor policy, `pulse`'s legacy `quiet_hours` table and protocol endpoint are deleted outright rather than bridged or synced:

- **`pulse` reminders ([`apps/core/src/modules/pulse/reminders.ts`](../../apps/core/src/modules/pulse/reminders.ts))**: Delete the `quiet_hours` table, `DEFAULT_QUIET_HOURS`, `isInQuietHours`, `getQuietHours`, and `setQuietHours`, and remove `'quiet_hours'` from `PULSE_RUNTIME_TABLES` in [`apps/core/src/runtime/mind-seed.ts`](../../apps/core/src/runtime/mind-seed.ts) (line 24). `reminders.scan()` delegates every due pending reminder to `ctx.use('proactivity').submit(...)`: reminders with `respectQuietHours === false` submit as `urgency: 'urgent'` (piercing quiet hours and budget); reminders with `respectQuietHours === true` submit as `urgency: 'normal'` with `deferInsteadOfDigestOnQuiet: true` so they remain `pending` in `pulse.sqlite` until quiet hours end.
- **`automations` scheduling gate ([`apps/core/src/modules/automations/runner.ts`](../../apps/core/src/modules/automations/runner.ts), lines 198–207)**: Delete `readPulseQuietHours` (and its direct read-only `DatabaseSync` open of `pulse.sqlite`) from [`apps/core/src/modules/automations/runner-helpers.ts`](../../apps/core/src/modules/automations/runner-helpers.ts) (lines 5, 20–24, 385–415) and delete the duplicate `isInQuietHours` from [`apps/core/src/modules/automations/cron.ts`](../../apps/core/src/modules/automations/cron.ts) (lines 444–447). `checkTimeGates` calls `ctx.use('proactivity').isInQuietHours(nowMs)` strictly via typed `ModuleApis` when `ctx.has('proactivity')` (using test-injected `options.isInQuietHours` or `false` only in isolated unit tests without `proactivity`). Execution gating (`respectQuietHours: true`) continues to record `status: 'skipped', reason: 'quiet_hours'` without consuming `maxRuns` or LLM tokens.
- **Protocol `pulse.quietHours` ([`packages/protocol/src/modules/pulse.ts`](../../packages/protocol/src/modules/pulse.ts), lines 21–28, 81–84; [`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts), lines 309–312)**: Delete `pulse.quietHours` and `QuietHoursSchema` from `pulse`; clients read and update quiet hours exclusively via `proactivity.preferences` and `proactivity.updatePreferences` (which include `timezone`).

### 3. Agent tools and prompt section

`proactivity` registers four root-only tools and one concise system prompt section:

1. **`proactivity_get`** (`deferred: false`, `effect: 'none'`): Returns current preferences (quiet hours + IANA timezone, hourly/daily budgets, default delivery, briefing schedule), active topic/routine overrides, current budget usage (`hourUsed`, `dayUsed`, `inQuietHours`), and `pendingDigestCount`.
2. **`proactivity_update`** (`deferred: false`, `effect: 'none'`, `mutatesState: true`): Atomically patches any subset of global preferences (`quietHours`, `maxPerHour`, `maxPerDay`, `defaultDelivery`, `briefings`) and/or upserts/removes overrides (`setOverrides`, `removeOverrides`). Because it is non-deferred, a casual owner remark such as *"don't bother me after 11pm"* or *"mute GitHub notifications until tomorrow"* persists and takes effect immediately in a single tool call.
   - **M3 provenance write gate** (not an approval flow): Verifies `conversations.provenanceOf(call.conversationId, call.taskId)` equals `'owner'` (root owner turn, never `delegation`, `routine`, `backgroundTask`, `pulse`, or `internalFeedback`). Non-owner turns receive `isError: true` (`owner_provenance_required`) so untrusted webhook/routine inputs cannot disable quiet hours or mute alerts.
3. **`briefing_generate`** (`deferred: false`, `effect: 'none'`, `mutatesState: true`): Generates an on-demand structured briefing (`{ force?: boolean, deliver?: boolean }`). Defaults to `force: false` (honoring change detection) and `deliver: false` when called in an interactive owner turn so the agent can present the briefing inline without sending a duplicate desktop/Telegram ping; passing `deliver: true` pushes it through the gate.
4. **`proactivity_ledger`** (`deferred: true`, `effect: 'none'`): Inspects recent `proactive_ledger` decisions or `digest_items` (`{ view?: 'ledger' | 'digest', sourceKind?, decision?, limit? }`) so Wivyn can answer *"why didn't you notify me about X?"* deterministically.

**Prompt section (`section('proactivity', ...)`, bounded <= 400 chars)**: Summarizes active quiet hours (with timezone), hourly/daily budget limits, and default delivery channel, and instructs Wivyn to call `proactivity_update` immediately whenever the owner states quiet hours, frequency limits, topic/routine mutes, or delivery channel preferences rather than storing them only as prose memory.

### 4. Per-routine delivery routing (`automations`)

Extend the `automations` table ([`apps/core/src/modules/automations/schema.ts`](../../apps/core/src/modules/automations/schema.ts), lines 82–114), store, protocol ([`packages/protocol/src/modules/automations.ts`](../../packages/protocol/src/modules/automations.ts)), and tools (`automation_create`, `automation_update` in [`apps/core/src/modules/automations/tools.ts`](../../apps/core/src/modules/automations/tools.ts)) with five clean routing columns (added idempotently via `ALTER TABLE` on existing `automations.sqlite`):

```sql
delivery TEXT NOT NULL DEFAULT 'immediate'
  CHECK(delivery IN ('immediate', 'digest', 'muted')),
delivery_channel TEXT NOT NULL DEFAULT 'default'
  CHECK(delivery_channel IN ('default', 'desktop', 'telegram', 'both')),
delivery_target TEXT,
topic TEXT,
urgency TEXT NOT NULL DEFAULT 'normal'
  CHECK(urgency IN ('urgent', 'normal'))
```

- **`delivery`**:
  - `'immediate'` (default): Non-silent completed runs (`succeeded` / `failed`) request immediate delivery through the `proactivity` gate; if blocked by quiet hours or budget (and `urgency !== 'urgent'`), they degrade cleanly into `digest_items`.
  - `'digest'`: Non-silent completed runs never emit immediate desktop `notifications.posted` or Telegram messages; they are queued cleanly into `digest_items` for the next structured briefing.
  - `'muted'`: Completed runs are still audited in `automation_runs`, but produce zero desktop notifications, zero Telegram messages, and zero digest items (recorded as `suppressed_muted` in `proactive_ledger`).
- **`deliveryChannel` & `deliveryTarget`**: `'default'` inherits `proactivity_preferences.default_delivery` (or a matching override). Explicit `'desktop' | 'telegram' | 'both'` overrides the global channel. Optional `deliveryTarget` (e.g., a specific paired Telegram `chatId`) narrows Telegram dispatch to that paired chat (validated against `channels`' `allowedChatIds`; never sent to unpaired chats).
- **`topic`**: Optional normalized lowercase slug (`<= 64` chars) linking the routine to topic-level overrides in `proactivity_overrides`.
- **`urgency`**: Defaults to `'normal'`. Explicit `'urgent'` applies only when effective delivery mode is `'immediate'` (an explicit `muted` or `digest` mode always takes precedence).
- **Execution gate vs. delivery routing**: `automations.respectQuietHours` gates *execution* (preventing token/CPU spend during quiet hours), whereas `proactivity` gates *outreach*. A routine configured with `respectQuietHours: false` and `delivery: 'digest'` runs overnight to collect findings silently and rolls them into the morning briefing with zero disturbance.

### 5. Digest items and batching

`digest_items` provides durable, deduplicated buffering for non-urgent proactive outputs across both desktop and Telegram:

- **What enters `digest_items`**:
  1. Routine runs with `delivery = 'digest'` or a matching `routine`/`topic` `'digest'` override (`reason: 'delivery_digest' | 'routine_override' | 'topic_override'`).
  2. Immediate `normal`-urgency routine runs, waking presence items, or background-task notifications downgraded during quiet hours (`reason: 'quiet_hours'`) or when hourly/daily budgets are exhausted (`reason: 'budget_exhausted'`).
  3. Non-urgent reminders (`respectQuietHours: true`) when explicitly overridden to `'digest'` or when hitting hourly/daily budget outside quiet hours.
- **Deduplication and retention**:
  - `UNIQUE(dedup_key)` guarantees crash recovery or duplicate listeners never buffer the same event twice.
  - Before assembling a briefing, pending `digest_items` older than `DIGEST_MAX_AGE_MS` (7 days) transition to `status = 'expired'`.
  - Each delivered briefing includes up to `50` pending digest items (grouped by `topic` / `source_kind`), atomically marking them `status = 'included', briefing_id = ?, included_at = ?` inside the same SQLite transaction that records the briefing and advances cursors—guaranteeing each item is delivered at most once.

### 6. Cross-module structured briefings and change detection

#### 6.1 Schedule and triggers

- **Scheduled slots (`morning` / `evening`)**: `proactivity` runs a lightweight unref'd polling timer (`30_000` ms, plus `drainDue()` for deterministic tests). In `prefs.timezone`, once local time reaches `morningMinute` (or `eveningMinute`), Core checks `briefings.slot_key` (`'morning:YYYY-MM-DD'` / `'evening:YYYY-MM-DD'`). A missed slot catches up only within a `4`-hour window on the same local calendar day so waking a machine late at night never fires a stale morning briefing.
- **On-demand**: Triggered via `briefing_generate` tool or `proactivity.generateBriefing` RPC (`kind: 'on_demand'`, `slot_key: null`).

#### 6.2 Structured data assembly (strictly via typed `ModuleApis`)

`proactivity` NEVER opens another module's SQLite file. It reads `briefing_cursors (key = 'default')` and gathers four bounded sections strictly through typed `ModuleApis` (gracefully skipping optional modules when `!ctx.has(...)`):

1. **Digest items (`proactivity.sqlite`)**: All `digest_items WHERE status = 'pending'` (up to 50).
2. **Background tasks (`ctx.use('task').listTasksForBriefing`)**: Tasks with `COALESCE(ended_at, started_at, created_at) > task_watermark_ms` plus active (`queued` / `running`) tasks. Only newly terminal tasks (`finished`, `failed`, `stopped`) or tasks whose status changed relative to `snapshot_hashes.tasks[taskId]` count as changes; unchanged long-running tasks do not re-trigger briefings.
3. **Routines and filter decisions (`ctx.use('automations').runs` & `.eventDecisions` & `.list`)**:
   - Runs with `COALESCE(finished_at, started_at) > routine_run_watermark_ms`, event decisions with `decided_at > routine_decision_watermark_ms`, and routine states for deactivation transitions (`disabledReason` changes vs. `snapshot_hashes.routines[automationId]`).
   - **Strict silence preservation**: `silent` runs, `skipped` runs, and `dropped` event decisions are recorded as context counters only—they **never** constitute an actionable change on their own. Furthermore, `succeeded` runs already immediately delivered (`proactive_ledger` row with `dedup_key = 'routine:<automationId>:<runId>' AND decision = 'delivered'`) do not alone trigger a briefing, avoiding duplicate alerts. Actionable routine changes are: undelivered `succeeded` runs, `failed` runs, and newly deactivated bounded routines (`expired`, `max_runs_reached`, `until_*`).
4. **Typed memory workstreams and recent facts (`ctx.use('memory').listRecords` & `.listRecentFacts`)**:
   - `workstream` records whose `updatedAt > memory_record_watermark_ms` and whose `(lifecycleStatus, goal, summary)` hash changed relative to `snapshot_hashes.workstreams[path]`.
   - Active/superseded/forgotten facts across `workstream`, `world`, `user_profile`, and `behavior` with `updatedAt > memory_fact_watermark_ms`.

#### 6.3 Change detection, cursor advancement, and silence invariant

- Compute `actionableDelta` from the four sections above and hash its canonical JSON into `fingerprint` (SHA-256).
- **Silence when unchanged**: If `actionableDelta` is empty (`digestCount + taskChangeCount + routineChangeCount + memoryChangeCount === 0`)—or if `!force` and `fingerprint === cursor.last_delivered_fingerprint`:
  - Persist a `briefings` row with `outcome = 'silent_no_changes'`, `sections_json = NULL`, `rendered_text = NULL`, `delivery_channels_json = '[]'` (with `slot_key` set for scheduled slots so the slot is not re-evaluated).
  - Advance `last_checked_at = now` and advance noise-only watermarks (`routine_decision_watermark_ms`), without losing unseen actionable changes.
  - **Emit zero desktop notifications, zero `proactivity.briefing` alerts, and zero Telegram messages.** Core never emits `"(no change)"` or empty filler briefings.
- **Deterministic ASC pagination, recipient-scoped rendering, and recoverable delivery**:
  - Cross-module reads paginate in deterministic chronological `ASC` order using composite `(timestamp, id/path)` cursors so bounded batches and same-millisecond writes never skip unseen actionable changes. Hard-muted routines/topics (including deactivations and `tasks` topic mutes) and runs already handled by the gate or `digest_items` (including overflowed or expired entries) are strictly excluded. Silent checks still persist routine reactivation transitions (`disabledReason`/`disabledAt` cleared).
  - Outbound delivery scopes each item to the intersection of the briefing's approved recipients and the item's effective `delivery_channel` / `delivery_target`: desktop-only items never leak to Telegram, Telegram-only items never leak to desktop, and chat-targeted items (`delivery_target`) reach only that paired chat.
  - Each recipient's `renderedText` is fitted incrementally within <= 4,000 chars (after secret/PII redaction) so no accepted item is silently truncated. Only items actually rendered into a succeeded recipient payload are marked `included` or used to advance source watermarks and snapshot hashes.
  - **Recoverable post-delivery commit**: Before awaiting external delivery, Core persists `briefing_pending_commits` alongside the gate's `pending` outbox row. Core awaits actual delivery completion **before** inserting `outcome = 'delivered'`, consuming `slot_key`, marking `digest_items` as `'included'`, or advancing `briefing_cursors`. If every channel fails, Core records `outcome = 'failed'` with `slot_key = NULL` and leaves `digest_items` pending and cursors untouched for retry; if Core crashes mid-dispatch, startup recovery replays only undelivered channels/chats and reconciles any pending briefing commit without duplicating succeeded deliveries.
  - If a scheduled briefing is deferred by quiet hours (`decision: 'deferred_quiet'`), Core leaves `digest_items` pending, leaves cursors unchanged, and does not consume `slot_key`, allowing automatic retry once quiet hours end within the 4-hour catch-up window.

### 7. Unified proactivity gate decision pipeline and ledger

Every proactive outreach event in Core passes through `proactivity.submit(candidate)`. Policy evaluation, budget accounting, deduplication, `digest_items` insertion, and `proactive_ledger` recording execute **synchronously inside a single SQLite transaction** (eliminating race conditions across concurrent producers and supporting synchronous callers like `pulse` `reminders.scan()` and `presence.notify()`), while external network dispatch (Telegram via `channels.sendToOwner`) runs asynchronously in a tracked promise (awaitable via `proactivity.flushDeliveries()` in tests and shutdown).

#### 7.1 Deterministic gate evaluation order

1. **Secret/PII guard**: Sanitize/block secret material in `title` and `body` via [`guardMemoryTextFields`](../../apps/core/src/runtime/mind-secrets.ts) before storing `body_preview` (<= 500 chars) or dispatching externally.
2. **Durable deduplication**: If `proactive_ledger` already contains `dedup_key` with `decision IN ('delivered', 'buffered_digest')`, return `suppressed_dedup` with zero side effects.
3. **Override and delivery-mode resolution**: Resolve effective mode (`immediate | digest | muted`) using Section 2.2 precedence.
   - **`muted`**: Hard suppression—even `urgent` candidates are silenced when the owner explicitly muted that routine or topic. Record `suppressed_muted` (`counts_toward_budget = 0`) and stop.
   - **`digest`** (or `candidate.urgency === 'digest'`): Insert into `digest_items` (`INSERT OR IGNORE`), record `buffered_digest` (`counts_toward_budget = 0`), and stop.
4. **Urgency branch**:
   - **`urgent`** (e.g., explicit owner-set reminder with `respectQuietHours = false`, or routine explicitly configured `delivery: 'immediate', urgency: 'urgent'`): **Pierces quiet hours and pierces hourly/daily frequency budgets**, and sets `counts_toward_budget = 0` so explicit alarms neither fail due to budget exhaustion nor starve normal proactive messages. Proceeds directly to Step 6.
   - **`normal`**: Proceeds to Step 5.
5. **Quiet hours and frequency budgets (`normal` urgency only)**:
   - **Quiet hours**: If `isInQuietHours(nowMs, prefs.quietHours)` in `prefs.timezone`:
     - If `candidate.deferInsteadOfDigestOnQuiet === true` (reminders with `respectQuietHours: true`, scheduled briefings): return `deferred_quiet` (recording at most one `deferred_quiet` ledger row per `(dedup_key, quietWindowStart)` so periodic scans do not spam the ledger). Caller keeps the item pending until quiet hours end.
     - Otherwise (immediate routine runs, waking presence, background task alerts): downgrade cleanly to digest—insert into `digest_items` (`reason: 'quiet_hours'`) and record `buffered_digest` (`counts_toward_budget = 0`).
   - **Frequency budgets** (skipped for slot-bounded `sourceKind === 'briefing'`):
     - Count `proactive_ledger` rows with `counts_toward_budget = 1` in the rolling last hour (`created_at > nowMs - 3_600_000`) and since local midnight (`created_at >= startOfDayMsInTimeZone(nowMs, prefs.timezone)`).
     - If `hourUsed >= prefs.maxPerHour || dayUsed >= prefs.maxPerDay`: downgrade cleanly to digest—insert into `digest_items` (`reason: 'budget_exhausted'`) and record `buffered_digest` (`counts_toward_budget = 0`).
6. **Channel resolution and recoverable two-phase dispatch**:
   - Resolve channel(s): routine override `deliveryChannel` -> topic override `deliveryChannel` -> `candidate.channelOverride` (if not `'default'`) -> `prefs.defaultDelivery` (or `prefs.briefings.delivery` for briefings), intersected with any caller channel restriction (e.g. `['telegram']` for `telegram_send`). Effective `delivery_channel` and `delivery_target` are persisted on `digest_items` in every buffering branch.
   - Drop `'telegram'` if `!ctx.has('channels')` or Telegram is disabled/unpaired (or if `deliveryTarget` is not paired). If no deliverable channel remains, record `suppressed_no_channel` (`counts_toward_budget = 0`) and stop.
   - **Phase 1 (durable pending commit)**: Commit `proactive_ledger` with `decision = 'pending'`, `channels_attempted_json`, `channels_delivered_json = '[]'`, `counts_toward_budget = 0`, together with a `proactive_dispatches` outbox row holding desktop/per-chat Telegram targets, sanitized payloads, and budget reservation.
   - **Phase 2 (dispatch & confirmation)**:
     - **Desktop**: `notifications.post(...)` for `routine`, `task`, `briefing`, `system`; caller-emitted `pulse.reminder` and `pulse.presence` receive sanitized `sanitizedTitle`/`sanitizedBody` and invoke `confirmDesktopDelivery(ledgerId, true)` only after emission succeeds.
     - **Telegram**: Dispatch pending chats sequentially via `channels.sendToOwner(textForChat, { chatId })`, recording each succeeded chat immediately in `proactive_dispatches` so partial failures never discard already-delivered chats or duplicate them on retry.
     - Once all pending channels finish, atomically transition `proactive_ledger` to `decision = 'delivered'` (charging `counts_toward_budget`) and delete the outbox row—or transition to `decision = 'failed'` (`counts_toward_budget = 0`) if zero channels succeeded. On crash/restart, `proactivity.ready()` replays only remaining pending dispatches and reconciles unhandled terminal routine runs and pending briefing commits.

#### 7.2 End-to-end producer routing matrix

| Producer | Previous path | M6 path through `proactivity` |
| --- | --- | --- |
| Routine runs (`agent`, `code_dry_run`, `script_only`) | `notifications` & `channels` both subscribed directly to `automations.onRunCompleted`; `script_only` dropped on desktop | `proactivity` is the **sole** subscriber to `automations.onRunCompleted`; applies routine `delivery` / `deliveryChannel` / `deliveryTarget` / `topic` / `urgency` + gate; routes desktop via `notifications.post` (including `script_only`) and Telegram via `channels.sendToOwner`, or buffers to `digest_items` |
| Reminders (`pulse/reminders.ts`) | `scan()` read `pulse.sqlite` `quiet_hours`, emitted `pulse.reminder`; never sent to Telegram | `scan()` calls `proactivity.submit(...)`: `respectQuietHours=false` -> `urgent`, `respectQuietHours=true` -> `normal` + `deferInsteadOfDigestOnQuiet`; marks `'fired'` unless `deferred_quiet`; emits `pulse.reminder` if `'desktop'` approved and forwards Telegram if `'telegram'` approved |
| Waking presence (`pulse/presence.ts`) | `presence.notify()` emitted `pulse.presence` unconditionally; `pulse.presence` RPC ungated | `presence.notify()` calls `proactivity.submit(sourceKind: 'presence', topic: 'presence', urgency: 'normal', dedupKey: 'presence:<composedAt>')`; emits `pulse.presence` only if `'desktop'` approved; `pulse.presence` RPC checks `proactivity.canSurfacePresence(composedAt)` (clearing with `text: null` bypasses gate) |
| Background task reports (`task` -> `notifications`) | `notifications` posted `notifications.posted` unconditionally when `backgroundTask` turn settled | Conversation admission (`conversations.admitInternalReport`, [ADR-0031](0031-background-task-ledger.md)) stays immediate; when a `provenance.kind === 'backgroundTask'` turn settles, `notifications` delegates external outreach to `proactivity.submit(sourceKind: 'task', topic: 'tasks', urgency: 'normal')` |
| Structured briefings (`proactivity`) | None | Assembled via typed `ModuleApis` (`task`, `automations`, `memory`) + `digest_items`; silent on no change; delivered via gate to desktop (`notifications.posted` + `proactivity.briefing`) and/or Telegram |
| Agent `telegram_send` tool (`channels/commands.ts`) | Sent directly regardless of provenance | `owner` provenance sends directly; non-`owner` provenance (`routine`, `backgroundTask`, `pulse`) routes through `proactivity.submit` with `channelOverride: 'telegram'` so routines cannot bypass quiet hours, mutes, or budgets |
| Interactive owner turns (`notifications`: `owner` `completed`/`failed`, `waiting_ask`, `plan_ready`) | Emitted by `notifications` | Remain immediate interactive signals in `notifications` (never consume proactive frequency budgets) |

### 8. Cross-module typed `ModuleApis` additions

All cross-module communication uses `ModuleApis` in [`apps/core/src/runtime/module.ts`](../../apps/core/src/runtime/module.ts) with zero cross-SQLite reads:

1. **`ProactivityApi`** (new, declared by `proactivity`):
   - `getPreferences(): ProactivityPreferences`
   - `getQuietHours(): QuietHoursConfig`
   - `isInQuietHours(nowMs?: number): boolean`
   - `updatePreferences(patch: ProactivityPreferencesPatch): ProactivityPreferences`
   - `setOverride(input: SetOverrideInput): ProactivityOverride`
   - `removeOverride(scopeKind: 'topic' | 'routine', scopeId: string): boolean`
   - `submit(candidate: ProactiveCandidate): ProactiveSubmitResult` (commits gate decision synchronously; returns `{ decision, reason, ledgerId, approvedChannels, delivery: Promise<void> }`)
   - `canSurfacePresence(composedAtMs: number): boolean`
   - `generateBriefing(options?: { kind?: 'morning' | 'evening' | 'on_demand'; force?: boolean; deliver?: boolean }): Promise<Briefing>`
   - `drainDue(): Promise<Briefing[]>`
   - `flushDeliveries(): Promise<void>`
2. **`TaskApi`** ([`apps/core/src/modules/task/index.ts`](../../apps/core/src/modules/task/index.ts), lines 35–44):
   - Add read-only `listTasksForBriefing(options?: { sinceMs?: number; includeActive?: boolean; limit?: number }): BackgroundTaskRecord[]` backed by a cross-conversation query on `tasks.sqlite` ordered by `COALESCE(ended_at, started_at, created_at) DESC, id ASC`.
3. **`AutomationsApi`** ([`apps/core/src/modules/automations/index.ts`](../../apps/core/src/modules/automations/index.ts), lines 53–86):
   - Add read-only `get(id: string): Automation | undefined`.
   - Extend `runs(options?)` with optional `sinceMs?: number` (matching `(finished_at IS NOT NULL AND finished_at > ?) OR (finished_at IS NULL AND started_at > ?)`).
   - Extend `eventDecisions(options?)` with optional `sinceMs?: number` (matching `decided_at > ?`).
4. **`MemoryApi`** ([`apps/core/src/modules/memory/types.ts`](../../apps/core/src/modules/memory/types.ts), lines 26–61):
   - Add read-only `listRecords(options?: { type?: TypedMemoryType; lifecycleStatuses?: readonly WorkstreamLifecycleStatus[]; updatedAfterMs?: number; limit?: number }): TypedRecordView[]`.
   - Add read-only `listRecentFacts(options?: { types?: readonly TypedMemoryType[]; statuses?: readonly TypedFactStatus[]; updatedAfterMs?: number; limit?: number }): TypedFactView[]`.
5. **`NotificationsApi`** (new, declared by [`apps/core/src/modules/notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts)):
   - `post(notice: Notice): void` — used by `proactivity` to emit approved desktop `notifications.posted` events.
6. **`ChannelsApi`** ([`apps/core/src/modules/channels/index.ts`](../../apps/core/src/modules/channels/index.ts), lines 42–45):
   - Extend `sendToOwner(text: string, options?: { chatId?: string | null }): Promise<{ sentCount: number; chatIds: string[] }>` (validating optional `chatId` against `allowedChatIds`).

### 9. Protocol changes and Swift parity (`packages/protocol`)

All new and updated Zod schemas adhere strictly to [`packages/protocol/src/swift.ts`](../../packages/protocol/src/swift.ts), and implementation must run `pnpm swift` to keep `apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift` synchronized and verify `packages/protocol/src/swift.test.ts` passes:

1. **New contract `packages/protocol/src/modules/proactivity.ts`** (exported from [`packages/protocol/src/modules/index.ts`](../../packages/protocol/src/modules/index.ts)):
   - Schemas: `QuietHoursConfigSchema` (with `timezone`), `DeliveryChannelSchema`, `BriefingDeliveryChannelSchema`, `OverrideScopeKindSchema`, `OverrideModeSchema`, `ProactivityUrgencySchema`, `ProactivityDecisionSchema`, `ProactivitySourceKindSchema`, `ProactivityPreferencesSchema`, `ProactivityOverrideSchema`, `DigestItemSchema`, `BriefingKindSchema`, `BriefingOutcomeSchema`, `BriefingSectionsSchema`, `BriefingSchema`, `ProactiveLedgerEntrySchema`.
   - Methods: `proactivity.preferences`, `proactivity.updatePreferences`, `proactivity.setOverride`, `proactivity.removeOverride`, `proactivity.generateBriefing`, `proactivity.briefings`, `proactivity.digestItems`, `proactivity.ledger`.
   - Events: `changed`, `briefing` (`BriefingSchema`), `dispatched` (`ProactiveLedgerEntrySchema`).
2. **Updated [`packages/protocol/src/modules/automations.ts`](../../packages/protocol/src/modules/automations.ts)**:
   - Add `AutomationDeliverySchema` (`'immediate' | 'digest' | 'muted'`), `AutomationDeliveryChannelSchema` (`'default' | 'desktop' | 'telegram' | 'both'`), `AutomationUrgencySchema` (`'urgent' | 'normal'`).
   - Add `delivery`, `deliveryChannel`, `deliveryTarget`, `topic`, and `urgency` to `AutomationSchema`, `automations.create.input`, and `automations.update.input`, plus explicit `clearDeliveryTarget` and `clearTopic` booleans on `automations.update.input` so Swift callers can clear them cleanly.
3. **Updated [`packages/protocol/src/modules/notifications.ts`](../../packages/protocol/src/modules/notifications.ts)**:
   - Extend `NoticeSchema`: expand `kind` to `'completed' | 'failed' | 'waiting_ask' | 'plan_ready' | 'briefing' | 'proactive'`; make `conversationId` and `requestId` optional (supporting `script_only` routines and briefings); add optional `title`, `body`, `urgency`, and `ledgerId`.
4. **Updated [`packages/protocol/src/modules/pulse.ts`](../../packages/protocol/src/modules/pulse.ts)**:
   - **Remove** `QuietHoursSchema` (lines 21–28) and `pulse.methods.quietHours` (lines 81–84).
5. **Updated [`packages/protocol/src/modules/channels.ts`](../../packages/protocol/src/modules/channels.ts)**:
   - **Remove** `forwardReminders` and `forwardAutomations` from `TelegramStatusSchema` (lines 15–16) and `channels.configure.input` (lines 52–53); channel routing policy belongs exclusively to `proactivity`.

### 10. Deleted legacy paths (direct refactor, no compatibility bridges)

Consistent with the owner's direct-refactor policy, implementation deletes all superseded code paths in the same milestone:

1. [`apps/core/src/modules/automations/runner-helpers.ts`](../../apps/core/src/modules/automations/runner-helpers.ts) (lines 5, 20–24, 385–415): Delete `readPulseQuietHours`, `DEFAULT_QUIET_HOURS`, and the `node:sqlite` direct cross-module read of `pulse/pulse.sqlite`.
2. [`apps/core/src/modules/automations/cron.ts`](../../apps/core/src/modules/automations/cron.ts) (lines 444–447): Delete duplicate host-timezone `isInQuietHours`.
3. [`apps/core/src/modules/pulse/reminders.ts`](../../apps/core/src/modules/pulse/reminders.ts) (lines 6–10, 27–44, 74–97, 206–207): Delete `quiet_hours` SQL table, `DEFAULT_QUIET_HOURS`, `isInQuietHours`, `getQuietHours`, and `setQuietHours`.
4. [`apps/core/src/runtime/mind-seed.ts`](../../apps/core/src/runtime/mind-seed.ts) (line 24): Remove `'quiet_hours'` from `PULSE_RUNTIME_TABLES`.
5. [`apps/core/src/modules/pulse/views.ts`](../../apps/core/src/modules/pulse/views.ts) (lines 309–312) and [`packages/protocol/src/modules/pulse.ts`](../../packages/protocol/src/modules/pulse.ts) (lines 21–28, 81–84): Delete `pulse.quietHours` RPC and `QuietHoursSchema`.
6. [`apps/core/src/modules/notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts) (lines 26, 206–230): Delete direct `automations.onRunCompleted` subscription.
7. [`apps/core/src/modules/channels/index.ts`](../../apps/core/src/modules/channels/index.ts) (lines 86, 311–325, 427–431, 438–439) and [`apps/core/src/modules/channels/schema.ts`](../../apps/core/src/modules/channels/schema.ts) (lines 23–24, 59–60, 113–114, 126–127): Delete direct `automations.onRunCompleted` forwarding and redundant `forwardAutomations` / `forwardReminders` booleans.

### 11. Test plan

Implementation must cover all boundaries deterministically with injected `ctx.now` clocks and fake Telegram HTTP servers (no real network or LLM dependencies required):

1. **Preferences, IANA timezone quiet hours, and agent tools**:
   - Overnight, daytime, equal-boundary, disabled, and cross-timezone (`Asia/Shanghai`, `America/Los_Angeles`, `UTC`, DST transition) quiet-hours evaluation.
   - `proactivity_update` persists changes across Core restart and immediately updates both `automations` scheduling gates and `pulse` reminder evaluation.
   - M3 provenance write gate rejects `proactivity_update` calls from `routine`, `backgroundTask`, `pulse`, and child `delegation` turns while succeeding on `owner` turns.
   - Invalid IANA timezones fail with `ModuleError('invalid_timezone')`.
2. **Routine delivery routing and digest batching**:
   - `delivery: 'immediate'` delivers to desktop (`notifications.posted`, including `script_only` routines) and/or Telegram (`channels.sendToOwner`, honoring optional paired `deliveryTarget`).
   - `delivery: 'digest'` buffers into `digest_items` with zero immediate desktop or Telegram notifications.
   - `delivery: 'muted'` produces zero desktop, Telegram, or digest entries and logs `suppressed_muted`.
   - Topic override (`topic: 'github', mode: 'muted'`) silences matching routines; per-routine override (`routine: <id>, mode: 'allow'`) overrides the topic mute; expired `mutedUntil` resumes delivery automatically.
3. **Unified gate, urgency, budgets, deduplication, and `pulse`/`task`/`channels` integration**:
   - Hourly (`maxPerHour`) and timezone-local daily (`maxPerDay`) budgets enforce exact caps and downgrade overflow `normal` items into `digest_items` (`reason: 'budget_exhausted'`).
   - Explicit owner reminders (`respectQuietHours: false`, `urgency: 'urgent'`) pierce quiet hours and exhausted budgets without consuming budget; `respectQuietHours: true` reminders defer (`deferred_quiet`, stay `pending`) during quiet hours and fire automatically when quiet hours end; explicit `topic: 'reminders', mode: 'muted'` suppresses reminders.
   - Waking presence (`pulse/presence.ts`) routes through the gate—suppressed or buffered during quiet hours/mute, delivered once outside quiet hours, and never leaked by `pulse.presence` RPC while suppressed.
   - `backgroundTask` settled turns route through the gate while interactive `owner` turns (`completed`, `failed`, `waiting_ask`, `plan_ready`) remain unaffected.
   - Non-owner `telegram_send` tool calls route through the gate; `owner` `telegram_send` sends directly.
   - Crash/restart replay with identical `dedup_key` suppresses duplicates (`suppressed_dedup`) without double delivery or double budget charge.
4. **Cross-module structured briefings and change detection**:
   - Assembles changes strictly via typed `ModuleApis` (`task.listTasksForBriefing`, `automations.runs`/`eventDecisions`/`list`, `memory.listRecords`/`listRecentFacts`) plus pending `digest_items`.
   - When nothing changed (including when only `silent` routine runs, `dropped` events, unchanged active tasks, or already-delivered immediate runs occurred), records `outcome: 'silent_no_changes'` and emits zero notifications/Telegram messages.
   - When changes exist, delivers structured briefing once, marks included `digest_items` as `'included'`, advances watermarks to max observed timestamps, and stays silent on a second consecutive run.
   - Scheduled `morning` / `evening` slot catches up within 4 hours, skips stale slots beyond 4 hours, defers during quiet hours without losing cursors, and never double-fires for the same `slot_key`.
   - Secret guard blocks/redacts any sensitive material before persisting `body_preview` or sending to Telegram.
5. **Verification parity**:
   - `pnpm swift`, `packages/protocol/src/swift.test.ts`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm check:guardrails`, and `pnpm run docs` all pass.

### 12. Out of scope and deferred items

- **Approval flows, permission layers, and capability ceilings**: Explicitly forbidden by [ADR-0014](0014-v2-architecture.md) and workspace invariants.
- **macOS UI changes under `apps/macos/Wivyn/`**: Frontend will be rewritten separately; M6 updates `packages/protocol`, regenerates `Protocol.generated.swift` via `pnpm swift`, and keeps `apps/macos/WivynKit/` synchronized (`QuietHoursConfig` in `Desktop.swift` and `DesktopTests.swift`).
- **LLM prose rewriting for briefings**: Briefings render deterministically from structured cross-module data with zero LLM token cost; optional prose synthesis is deferred.
- **New third-party dependencies**: Timezone math uses built-in `Intl.DateTimeFormat`; storage uses `node:sqlite`.
- **External connector adapters (email / GitHub OAuth)**: Deferred to M8; M6's topic/routine routing already supports arbitrary topic tags once M8 connectors emit events.

## Consequences

- **Single policy boundary for all proactive outreach**: Every unsolicited desktop ping, Telegram message, reminder, waking presence banner, background-task alert, and scheduled briefing passes through one deterministic gate and auditable SQLite ledger.
- **Strict module isolation restored**: Deleting `readPulseQuietHours`'s cross-database SQLite open and adding narrow read-only methods to `TaskApi`, `AutomationsApi`, and `MemoryApi` keeps every SQLite file privately owned by its module.
- **Noise-free routines and briefings**: Per-routine `immediate | digest | muted` routing, quiet-hours/budget downgrade to digest, and cursor/snapshot change detection guarantee Wivyn stays silent when nothing changed instead of emitting filler messages.
- **Clean protocol cutover**: Removing `pulse.quietHours` and `channels.forward*` eliminates duplicate configuration surfaces; unmodified legacy Swift views referencing `pulse.quietHours` or `channels.forward*` will be updated during the separate macOS frontend rewrite while `Protocol.generated.swift` stays synchronized with `packages/protocol`.
