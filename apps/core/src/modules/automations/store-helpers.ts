import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { EVENT_ID_MAX_CHARS, ModuleError } from '@wivyn/protocol';
import { validateEventFilter } from './filter.js';
import {
  type DeferredEventRecord,
  type DeferredQueueLimits,
  type DisposedDeferredEvent,
  MAX_DEFERRED_BYTES_PER_AUTOMATION,
  MAX_DEFERRED_BYTES_TOTAL,
  MAX_DEFERRED_EVENTS_PER_AUTOMATION,
  createDeferredEventOps,
  droppedReasonForStop,
  migrateDeferredEventsSchema,
} from './deferred-store.js';
import {
  AUTOMATIONS_M4_INDEXES,
  type Automation,
  type AutomationDelivery,
  type AutomationDeliveryChannel,
  type AutomationUrgency,
  type AutomationEventDecision,
  type AutomationEventDecisionKind,
  type AutomationMode,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationRunTriggerKind,
  type AutomationScheduleKind,
  type AutomationTrigger,
  AutomationTriggerSchema,
  type AutomationUntil,
  AutomationUntilSchema,
} from './schema.js';

const ROUTINE_REQUEST_NAMESPACE = Buffer.from('9d4e7f2a8b1c4e63a5f01c8e2d7b4a90', 'hex');

/** Derive a deterministic RFC 4122 UUIDv5 admission request ID from an automation run ID. */
export function routineRequestIdFor(runId: string): string {
  const hash = createHash('sha1').update(ROUTINE_REQUEST_NAMESPACE).update(runId, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export type AutomationRecord = {
  id: string;
  name: string;
  description: string;
  mode: AutomationMode;
  scheduleKind: AutomationScheduleKind;
  cronExpr: string | null;
  intervalMinutes: number | null;
  runAtMs: number | null;
  scriptPath: string | null;
  prompt: string | null;
  cwd: string | null;
  conversationId: Automation['conversationId'];
  enabled: boolean;
  respectQuietHours: boolean;
  idleOnly: boolean;
  activeHoursStartMinute: number | null;
  activeHoursEndMinute: number | null;
  lastRunAtMs: number | null;
  nextRunAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  triggerKind: 'schedule' | 'event';
  trigger: AutomationTrigger;
  expiresAtMs: number | null;
  maxRuns: number | null;
  until: AutomationUntil | null;
  runCount: number;
  disabledAtMs: number | null;
  disabledReason: string | null;
  configRev: number;
  lifecycleGen: number;
  delivery: AutomationDelivery;
  deliveryChannel: AutomationDeliveryChannel;
  deliveryTarget: string | null;
  topic: string | null;
  urgency: AutomationUrgency;
};

const AUTOMATION_TOPIC_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function normalizeAutomationTopic(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!AUTOMATION_TOPIC_SLUG_RE.test(trimmed)) {
    throw new ModuleError('invalid_topic');
  }
  return trimmed;
}

export function normalizeDeliveryTarget(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 64) : null;
}

export function isManualOrEnabled(rec: Pick<AutomationRecord, 'enabled' | 'disabledReason'>): boolean {
  return rec.enabled || rec.disabledReason === 'manual' || rec.disabledReason === null;
}

export {
  createDeferredEventOps,
  droppedReasonForStop,
  MAX_DEFERRED_BYTES_PER_AUTOMATION,
  MAX_DEFERRED_BYTES_TOTAL,
  MAX_DEFERRED_EVENTS_PER_AUTOMATION,
  type DeferredEventRecord,
  type DeferredQueueLimits,
  type DisposedDeferredEvent,
};

/** Validates event ID identity without silent truncation across all event sources. */
export function assertValidEventId(eventId: string): string {
  if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > EVENT_ID_MAX_CHARS) {
    throw new ModuleError('invalid_event_id');
  }
  return eventId;
}

export type RunningRunRecord = AutomationRun;

export type RetiredRoutineCleanupRecord = {
  readonly runId: string;
  readonly automationId: string;
  readonly conversationId: string | null;
  readonly requestId: string | null;
  readonly createdAt: number;
};

export type FinalizeRunResult = {
  readonly run: AutomationRun;
  readonly transitioned: boolean;
  readonly disabledReason: string | null;
  readonly disposedDeferred: readonly DisposedDeferredEvent[];
};

export type TryFinalizeRunResult =
  | (FinalizeRunResult & { readonly deleted: false })
  | {
      readonly run: null;
      readonly deleted: true;
      readonly transitioned: false;
      readonly disabledReason: null;
      readonly disposedDeferred: readonly DisposedDeferredEvent[];
    };

export type DbRow = Record<string, string | number | null>;

export const optStr = (v: string | number | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v);
export const optNum = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);
export const isoOrNull = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

function parseTrigger(triggerKindRaw: string | null, triggerJsonRaw: string | null): AutomationTrigger {
  if (triggerKindRaw === 'event' && triggerJsonRaw) {
    try {
      const parsed = AutomationTriggerSchema.safeParse(JSON.parse(triggerJsonRaw));
      if (parsed.success && parsed.data.kind === 'event') return parsed.data;
    } catch {
      // Fall back to schedule when corrupted.
    }
  }
  return { kind: 'schedule' };
}

function parseUntil(untilJsonRaw: string | null): AutomationUntil | null {
  if (!untilJsonRaw) return null;
  try {
    const parsed = AutomationUntilSchema.safeParse(JSON.parse(untilJsonRaw));
    if (parsed.success) return parsed.data;
  } catch {
    // Ignore malformed legacy data.
  }
  return null;
}

export function toRecord(row: DbRow): AutomationRecord {
  const convId = optStr(row.conversation_id);
  const triggerKindRaw = optStr(row.trigger_kind);
  const trigger = parseTrigger(triggerKindRaw, optStr(row.trigger_json));
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description),
    mode: row.mode as AutomationMode,
    scheduleKind: row.schedule_kind as AutomationScheduleKind,
    cronExpr: optStr(row.cron_expr),
    intervalMinutes: optNum(row.interval_minutes),
    runAtMs: optNum(row.run_at),
    scriptPath: optStr(row.script_path),
    prompt: optStr(row.prompt),
    cwd: optStr(row.cwd),
    conversationId: convId === null ? null : (convId as Automation['conversationId']),
    enabled: Number(row.enabled) !== 0,
    respectQuietHours: Number(row.respect_quiet_hours) !== 0,
    idleOnly: Number(row.idle_only) !== 0,
    activeHoursStartMinute: optNum(row.active_hours_start_minute),
    activeHoursEndMinute: optNum(row.active_hours_end_minute),
    lastRunAtMs: optNum(row.last_run_at),
    nextRunAtMs: optNum(row.next_run_at),
    createdAtMs: Number(row.created_at),
    updatedAtMs: Number(row.updated_at),
    triggerKind: trigger.kind,
    trigger,
    expiresAtMs: optNum(row.expires_at),
    maxRuns: optNum(row.max_runs),
    until: parseUntil(optStr(row.until_json)),
    runCount: optNum(row.run_count) ?? 0,
    disabledAtMs: optNum(row.disabled_at),
    disabledReason: optStr(row.disabled_reason),
    configRev: optNum(row.config_rev) ?? 0,
    lifecycleGen: optNum(row.lifecycle_gen) ?? 1,
    delivery: (optStr(row.delivery) ?? 'immediate') as AutomationDelivery,
    deliveryChannel: (optStr(row.delivery_channel) ?? 'default') as AutomationDeliveryChannel,
    deliveryTarget: optStr(row.delivery_target),
    topic: optStr(row.topic),
    urgency: (optStr(row.urgency) ?? 'normal') as AutomationUrgency,
  };
}

export function toAutomation(r: AutomationRecord): Automation {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    mode: r.mode,
    scheduleKind: r.scheduleKind,
    cronExpr: r.cronExpr,
    intervalMinutes: r.intervalMinutes,
    runAt: isoOrNull(r.runAtMs),
    scriptPath: r.scriptPath,
    prompt: r.prompt,
    cwd: r.cwd,
    conversationId: r.conversationId,
    enabled: r.enabled,
    respectQuietHours: r.respectQuietHours,
    idleOnly: r.idleOnly,
    activeHoursStartMinute: r.activeHoursStartMinute,
    activeHoursEndMinute: r.activeHoursEndMinute,
    lastRunAt: isoOrNull(r.lastRunAtMs),
    nextRunAt: isoOrNull(r.nextRunAtMs),
    createdAt: new Date(r.createdAtMs).toISOString(),
    updatedAt: new Date(r.updatedAtMs).toISOString(),
    trigger: r.trigger,
    expiresAt: isoOrNull(r.expiresAtMs),
    maxRuns: r.maxRuns,
    until: r.until,
    runCount: r.runCount,
    disabledAt: isoOrNull(r.disabledAtMs),
    disabledReason: r.disabledReason,
    delivery: r.delivery,
    deliveryChannel: r.deliveryChannel,
    deliveryTarget: r.deliveryTarget,
    topic: r.topic,
    urgency: r.urgency,
  };
}

export function toRun(row: DbRow): AutomationRun {
  const convId = optStr(row.conversation_id);
  const triggerKind = optStr(row.trigger_kind) as AutomationRunTriggerKind | null;
  return {
    id: String(row.id),
    automationId: String(row.automation_id),
    status: row.status as AutomationRunStatus,
    reason: optStr(row.reason),
    summary: optStr(row.summary),
    stdout: optStr(row.stdout),
    conversationId: convId === null ? null : (convId as AutomationRun['conversationId']),
    startedAt: new Date(Number(row.started_at)).toISOString(),
    finishedAt: isoOrNull(optNum(row.finished_at)),
    error: optStr(row.error),
    triggerKind,
    eventSource: optStr(row.event_source),
    eventType: optStr(row.event_type),
    eventId: optStr(row.event_id),
    requestId: optStr(row.request_id),
    silentReason: optStr(row.silent_reason),
  };
}

export function toEventDecision(row: DbRow): AutomationEventDecision {
  return {
    id: String(row.id),
    automationId: String(row.automation_id),
    source: String(row.source),
    eventType: String(row.event_type),
    eventId: String(row.event_id),
    subject: optStr(row.subject),
    decision: row.decision as AutomationEventDecisionKind,
    reason: String(row.reason),
    runId: optStr(row.run_id),
    payloadPreview: optStr(row.payload_preview),
    decidedAt: new Date(Number(row.decided_at)).toISOString(),
  };
}

export function toRunningRun(row: DbRow): RunningRunRecord {
  return toRun(row);
}

export function toRetiredCleanup(row: DbRow): RetiredRoutineCleanupRecord {
  return {
    runId: String(row.run_id),
    automationId: String(row.automation_id),
    conversationId: optStr(row.conversation_id),
    requestId: optStr(row.request_id),
    createdAt: Number(row.created_at),
  };
}


/** Static containment check for script paths relative to `<home>/scripts/`. */
export function assertSafeRelativeScriptPath(home: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || isAbsolute(trimmed)) {
    throw new ModuleError('invalid_script_path');
  }
  const scriptsRoot = resolve(home, 'scripts');
  const candidate = resolve(scriptsRoot, trimmed);
  const rel = relative(scriptsRoot, candidate);
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ModuleError('invalid_script_path');
  }
  return trimmed;
}

export function parseOptionalIso(value: string | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new ModuleError('invalid_timestamp');
  return parsed;
}

export function validateModeAndActiveHours(
  home: string,
  config: {
    mode: AutomationMode;
    scriptPath: string | null;
    prompt: string | null;
    activeHoursStartMinute: number | null;
    activeHoursEndMinute: number | null;
  },
): void {
  if (config.mode === 'script_only') {
    if (!config.scriptPath?.trim()) throw new ModuleError('script_path_required');
    assertSafeRelativeScriptPath(home, config.scriptPath);
  } else {
    if (!config.prompt?.trim()) throw new ModuleError('prompt_required');
    if (config.scriptPath?.trim()) assertSafeRelativeScriptPath(home, config.scriptPath);
  }
  if ((config.activeHoursStartMinute !== null) !== (config.activeHoursEndMinute !== null)) {
    throw new ModuleError('invalid_active_hours');
  }
}

export function validateTriggerAndUntil(
  trigger: AutomationTrigger,
  until: AutomationUntil | null,
): void {
  if (trigger.kind === 'event' && trigger.filter) {
    validateEventFilter(trigger.filter);
  }
  if (until?.kind === 'event' && until.filter) {
    validateEventFilter(until.filter);
  }
}

export function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { errcode?: number; code?: string; message?: string };
  if (err.errcode === 2067 || err.errcode === 1555) return true;
  if (typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message)) return true;
  return false;
}

export function migrateAutomationsSchema(db: DatabaseSync, now: () => number = Date.now): void {
  const autoCols = new Set(
    (db.prepare('PRAGMA table_info(automations)').all() as Array<{ name: string }>).map(c => c.name),
  );
  const autoMigrations: Array<[string, string]> = [
    ['trigger_kind', "ALTER TABLE automations ADD COLUMN trigger_kind TEXT NOT NULL DEFAULT 'schedule'"],
    ['trigger_json', 'ALTER TABLE automations ADD COLUMN trigger_json TEXT'],
    ['expires_at', 'ALTER TABLE automations ADD COLUMN expires_at INTEGER'],
    ['max_runs', 'ALTER TABLE automations ADD COLUMN max_runs INTEGER'],
    ['until_json', 'ALTER TABLE automations ADD COLUMN until_json TEXT'],
    ['run_count', 'ALTER TABLE automations ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0'],
    ['disabled_at', 'ALTER TABLE automations ADD COLUMN disabled_at INTEGER'],
    ['disabled_reason', 'ALTER TABLE automations ADD COLUMN disabled_reason TEXT'],
    ['config_rev', 'ALTER TABLE automations ADD COLUMN config_rev INTEGER NOT NULL DEFAULT 0'],
    ['lifecycle_gen', 'ALTER TABLE automations ADD COLUMN lifecycle_gen INTEGER NOT NULL DEFAULT 1'],
    ['delivery', "ALTER TABLE automations ADD COLUMN delivery TEXT NOT NULL DEFAULT 'immediate'"],
    ['delivery_channel', "ALTER TABLE automations ADD COLUMN delivery_channel TEXT NOT NULL DEFAULT 'default'"],
    ['delivery_target', 'ALTER TABLE automations ADD COLUMN delivery_target TEXT'],
    ['topic', 'ALTER TABLE automations ADD COLUMN topic TEXT'],
    ['urgency', "ALTER TABLE automations ADD COLUMN urgency TEXT NOT NULL DEFAULT 'normal'"],
  ];
  for (const [col, ddl] of autoMigrations) {
    if (!autoCols.has(col)) db.exec(ddl);
  }
  // Backfill pre-M4 disabled rows as manually disabled so auto-stop boundaries apply consistently.
  db.exec(
    `UPDATE automations
     SET disabled_reason = 'manual',
         disabled_at = COALESCE(disabled_at, updated_at)
     WHERE enabled = 0 AND disabled_reason IS NULL`,
  );

  const runCols = new Set(
    (db.prepare('PRAGMA table_info(automation_runs)').all() as Array<{ name: string }>).map(c => c.name),
  );
  const runMigrations: Array<[string, string]> = [
    ['trigger_kind', 'ALTER TABLE automation_runs ADD COLUMN trigger_kind TEXT'],
    ['event_source', 'ALTER TABLE automation_runs ADD COLUMN event_source TEXT'],
    ['event_type', 'ALTER TABLE automation_runs ADD COLUMN event_type TEXT'],
    ['event_id', 'ALTER TABLE automation_runs ADD COLUMN event_id TEXT'],
    ['request_id', 'ALTER TABLE automation_runs ADD COLUMN request_id TEXT'],
    ['silent_reason', 'ALTER TABLE automation_runs ADD COLUMN silent_reason TEXT'],
  ];
  for (const [col, ddl] of runMigrations) {
    if (!runCols.has(col)) db.exec(ddl);
  }

  migrateDeferredEventsSchema(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_retired_cleanup (
      run_id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      conversation_id TEXT,
      request_id TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const autoTableSql = (
    db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'automations'")
      .get() as { sql?: string } | undefined
  )?.sql ?? '';
  const hasRunModeCol = runCols.has('mode');
  const hasStagedBranchCol = runCols.has('staged_branch');
  const hasRetiredAutoMode = autoTableSql.includes('code_dry_run');
  const hasDryRunAutoRows = Boolean(
    db.prepare("SELECT 1 AS found FROM automations WHERE mode = 'code_dry_run' LIMIT 1").get(),
  );
  const hasDryRunRunRows =
    hasRunModeCol &&
    Boolean(db.prepare("SELECT 1 AS found FROM automation_runs WHERE mode = 'code_dry_run' LIMIT 1").get());

  if (hasRetiredAutoMode || hasDryRunAutoRows || hasDryRunRunRows || hasStagedBranchCol || hasRunModeCol) {
    const ts = now();
    const hasOutreachCompletions = Boolean(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'outreach_completions'")
        .get(),
    );
    const retiredRunCond = hasRunModeCol
      ? "(r.mode = 'code_dry_run' OR a.mode = 'code_dry_run')"
      : "a.mode = 'code_dry_run'";

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        // 1. Persist affected run, conversation, and request IDs BEFORE deletion.
        db.prepare(
          `INSERT OR IGNORE INTO automation_retired_cleanup (
            run_id, automation_id, conversation_id, request_id, created_at
          )
          SELECT r.id, r.automation_id, COALESCE(r.conversation_id, a.conversation_id), r.request_id, ?
          FROM automation_runs r
          LEFT JOIN automations a ON a.id = r.automation_id
          WHERE ${retiredRunCond}
            AND (r.request_id IS NOT NULL OR r.status = 'running')`,
        ).run(ts);

        // 2. Drop dependent execution state for retired runs and retired routine definitions.
        if (hasOutreachCompletions) {
          db.exec(
            `DELETE FROM outreach_completions
             WHERE run_id IN (
               SELECT r.id FROM automation_runs r
               LEFT JOIN automations a ON a.id = r.automation_id
               WHERE ${retiredRunCond}
             )`,
          );
        }
        db.exec(
          `UPDATE automation_event_decisions
           SET run_id = NULL
           WHERE run_id IN (
             SELECT r.id FROM automation_runs r
             LEFT JOIN automations a ON a.id = r.automation_id
             WHERE ${retiredRunCond}
           )`,
        );
        db.exec(
          `DELETE FROM automation_event_decisions
           WHERE automation_id IN (SELECT id FROM automations WHERE mode = 'code_dry_run')`,
        );
        db.exec(
          `DELETE FROM automation_deferred_events
           WHERE automation_id IN (SELECT id FROM automations WHERE mode = 'code_dry_run')`,
        );
        db.exec(
          `DELETE FROM automation_runs
           WHERE id IN (
             SELECT r.id FROM automation_runs r
             LEFT JOIN automations a ON a.id = r.automation_id
             WHERE ${retiredRunCond}
           )`,
        );
        db.exec("DELETE FROM automations WHERE mode = 'code_dry_run'");
        db.exec(
          `DELETE FROM automation_deferred_payloads
           WHERE NOT EXISTS (
             SELECT 1 FROM automation_deferred_events WHERE payload_id = automation_deferred_payloads.id
           )`,
        );

        // 3. Rebuild `automations` with restricted mode CHECK (`script_only`, `agent`).
        if (hasRetiredAutoMode) {
          db.exec(`
            CREATE TABLE automations_migration_new (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              description TEXT NOT NULL DEFAULT '',
              mode TEXT NOT NULL CHECK(mode IN ('script_only', 'agent')),
              schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('cron', 'interval', 'once')),
              cron_expr TEXT,
              interval_minutes INTEGER,
              run_at INTEGER,
              script_path TEXT,
              prompt TEXT,
              cwd TEXT,
              conversation_id TEXT,
              enabled INTEGER NOT NULL DEFAULT 1,
              respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
              idle_only INTEGER NOT NULL DEFAULT 0,
              active_hours_start_minute INTEGER,
              active_hours_end_minute INTEGER,
              last_run_at INTEGER,
              next_run_at INTEGER,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL,
              trigger_kind TEXT NOT NULL DEFAULT 'schedule' CHECK(trigger_kind IN ('schedule', 'event')),
              trigger_json TEXT,
              expires_at INTEGER,
              max_runs INTEGER,
              until_json TEXT,
              run_count INTEGER NOT NULL DEFAULT 0,
              disabled_at INTEGER,
              disabled_reason TEXT,
              config_rev INTEGER NOT NULL DEFAULT 0,
              lifecycle_gen INTEGER NOT NULL DEFAULT 1,
              delivery TEXT NOT NULL DEFAULT 'immediate' CHECK(delivery IN ('immediate', 'digest', 'muted')),
              delivery_channel TEXT NOT NULL DEFAULT 'default' CHECK(delivery_channel IN ('default', 'desktop', 'telegram', 'both')),
              delivery_target TEXT,
              topic TEXT,
              urgency TEXT NOT NULL DEFAULT 'normal' CHECK(urgency IN ('urgent', 'normal'))
            );
            INSERT INTO automations_migration_new (
              id, name, description, mode, schedule_kind, cron_expr, interval_minutes, run_at,
              script_path, prompt, cwd, conversation_id, enabled, respect_quiet_hours, idle_only,
              active_hours_start_minute, active_hours_end_minute, last_run_at, next_run_at,
              created_at, updated_at, trigger_kind, trigger_json, expires_at, max_runs, until_json,
              run_count, disabled_at, disabled_reason, config_rev, lifecycle_gen,
              delivery, delivery_channel, delivery_target, topic, urgency
            )
            SELECT
              id, name, description, mode, schedule_kind, cron_expr, interval_minutes, run_at,
              script_path, prompt, cwd, conversation_id, enabled, respect_quiet_hours, idle_only,
              active_hours_start_minute, active_hours_end_minute, last_run_at, next_run_at,
              created_at, updated_at, trigger_kind, trigger_json, expires_at, max_runs, until_json,
              run_count, disabled_at, disabled_reason, config_rev, lifecycle_gen,
              delivery, delivery_channel, delivery_target, topic, urgency
            FROM automations;
            DROP TABLE automations;
            ALTER TABLE automations_migration_new RENAME TO automations;
            CREATE INDEX IF NOT EXISTS automations_due ON automations(enabled, next_run_at);
          `);
        }

        // 4. Rebuild `automation_runs` removing obsolete `staged_branch` and `mode` columns.
        if (hasStagedBranchCol || hasRunModeCol) {
          db.exec(`
            CREATE TABLE automation_runs_migration_new (
              id TEXT PRIMARY KEY,
              automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
              status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'silent', 'failed', 'skipped')),
              reason TEXT,
              summary TEXT,
              stdout TEXT,
              conversation_id TEXT,
              started_at INTEGER NOT NULL,
              finished_at INTEGER,
              error TEXT,
              trigger_kind TEXT,
              event_source TEXT,
              event_type TEXT,
              event_id TEXT,
              request_id TEXT,
              silent_reason TEXT
            );
            INSERT INTO automation_runs_migration_new (
              id, automation_id, status, reason, summary, stdout,
              conversation_id, started_at, finished_at, error,
              trigger_kind, event_source, event_type, event_id, request_id, silent_reason
            )
            SELECT
              id, automation_id, status, reason, summary, stdout,
              conversation_id, started_at, finished_at, error,
              trigger_kind, event_source, event_type, event_id, request_id, silent_reason
            FROM automation_runs;
            DROP TABLE automation_runs;
            ALTER TABLE automation_runs_migration_new RENAME TO automation_runs;
            CREATE INDEX IF NOT EXISTS automation_runs_by_automation
              ON automation_runs(automation_id, started_at DESC);
            CREATE INDEX IF NOT EXISTS automation_runs_started
              ON automation_runs(started_at DESC);
          `);
        }

        db.exec(AUTOMATIONS_M4_INDEXES);

        const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
        if (fkViolations.length > 0) {
          throw new Error(`Automations migration foreign key violation (${fkViolations.length})`);
        }

        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } else {
    db.exec(AUTOMATIONS_M4_INDEXES);
  }
}

export function createEventAuditOps(db: DatabaseSync, now: () => number) {
  function recordDroppedEventDecision(input: {
    automationId: string;
    source: string;
    eventType: string;
    eventId: string;
    subject?: string | null;
    reason: string;
    payloadPreview?: string | null;
    decidedAtMs?: number;
  }): AutomationEventDecision {
    const validEventId = assertValidEventId(input.eventId);
    const id = randomUUID();
    const decidedAtMs = input.decidedAtMs ?? now();
    db.prepare(
      `INSERT INTO automation_event_decisions (
        id, automation_id, source, event_type, event_id, subject,
        decision, reason, run_id, payload_preview, decided_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'dropped', ?, NULL, ?, ?)`,
    ).run(
      id,
      input.automationId,
      input.source.slice(0, 100),
      input.eventType.slice(0, 200),
      validEventId,
      input.subject !== undefined && input.subject !== null ? input.subject.slice(0, 500) : null,
      input.reason.slice(0, 500),
      input.payloadPreview ? input.payloadPreview.slice(0, 2_000) : null,
      decidedAtMs,
    );
    return toEventDecision(
      db.prepare('SELECT * FROM automation_event_decisions WHERE id = ?').get(id) as DbRow,
    );
  }

  function tryAllowEventDecision(input: {
    automationId: string;
    source: string;
    eventType: string;
    eventId: string;
    subject?: string | null;
    reason: string;
    payloadPreview?: string | null;
    decidedAtMs?: number;
  }): { allowed: boolean; decision: AutomationEventDecision } {
    const validEventId = assertValidEventId(input.eventId);
    const id = randomUUID();
    const decidedAtMs = input.decidedAtMs ?? now();
    try {
      db.prepare(
        `INSERT INTO automation_event_decisions (
          id, automation_id, source, event_type, event_id, subject,
          decision, reason, run_id, payload_preview, decided_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'allowed', ?, NULL, ?, ?)`,
      ).run(
        id,
        input.automationId,
        input.source.slice(0, 100),
        input.eventType.slice(0, 200),
        validEventId,
        input.subject !== undefined && input.subject !== null ? input.subject.slice(0, 500) : null,
        input.reason.slice(0, 500),
        input.payloadPreview ? input.payloadPreview.slice(0, 2_000) : null,
        decidedAtMs,
      );
      return {
        allowed: true,
        decision: toEventDecision(
          db.prepare('SELECT * FROM automation_event_decisions WHERE id = ?').get(id) as DbRow,
        ),
      };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const dropped = recordDroppedEventDecision({
        automationId: input.automationId,
        source: input.source,
        eventType: input.eventType,
        eventId: input.eventId,
        subject: input.subject ?? null,
        reason: 'duplicate_event',
        payloadPreview: input.payloadPreview ?? null,
        decidedAtMs,
      });
      return { allowed: false, decision: dropped };
    }
  }

  function linkEventDecisionRun(decisionId: string, runId: string): AutomationEventDecision {
    db.prepare('UPDATE automation_event_decisions SET run_id = ? WHERE id = ?').run(runId, decisionId);
    return toEventDecision(
      db.prepare('SELECT * FROM automation_event_decisions WHERE id = ?').get(decisionId) as DbRow,
    );
  }

  function listEventDecisions(options?: {
    automationId?: string;
    source?: string;
    eventId?: string;
    decision?: AutomationEventDecisionKind;
    sinceMs?: number;
    afterId?: string;
    order?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }): AutomationEventDecision[] {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const offset = Math.max(options?.offset ?? 0, 0);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.automationId) {
      clauses.push('automation_id = ?');
      params.push(options.automationId);
    }
    if (options?.source) {
      clauses.push('source = ?');
      params.push(options.source);
    }
    if (options?.eventId) {
      clauses.push('event_id = ?');
      params.push(options.eventId);
    }
    if (options?.decision) {
      clauses.push('decision = ?');
      params.push(options.decision);
    }
    if (options?.sinceMs !== undefined) {
      if (options.afterId !== undefined) {
        clauses.push('(decided_at > ? OR (decided_at = ? AND id > ?))');
        params.push(options.sinceMs, options.sinceMs, options.afterId);
      } else {
        clauses.push('decided_at > ?');
        params.push(options.sinceMs);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);
    const orderBy =
      options?.order === 'asc'
        ? 'ORDER BY decided_at ASC, id ASC'
        : 'ORDER BY decided_at DESC, rowid DESC';
    return (
      db
        .prepare(
          `SELECT * FROM automation_event_decisions ${where} ${orderBy} LIMIT ? OFFSET ?`,
        )
        .all(...params) as DbRow[]
    ).map(toEventDecision);
  }

  function getEventCursor(sourceId: string): string | null {
    const row = db
      .prepare('SELECT cursor FROM event_source_cursors WHERE source_id = ?')
      .get(sourceId) as { cursor: string | null } | undefined;
    return row ? optStr(row.cursor) : null;
  }

  function setEventCursor(sourceId: string, cursor: string | null): void {
    db.prepare(
      `INSERT INTO event_source_cursors (source_id, cursor, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
    ).run(sourceId, cursor, now());
  }

  return {
    recordDroppedEventDecision,
    tryAllowEventDecision,
    linkEventDecisionRun,
    listEventDecisions,
    getEventCursor,
    setEventCursor,
  };
}
