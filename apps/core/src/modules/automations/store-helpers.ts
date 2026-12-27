import { isStandingOrderConstraintTruncated } from '../../runtime/mind-secrets-guards.js';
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
  type StandingOrder,
  type UpsertStandingOrderInput,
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
};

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

export type RunningRunRecord = AutomationRun & {
  readonly executionMode: AutomationMode | null;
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
    stagedBranch: optStr(row.staged_branch),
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
  const modeRaw = optStr(row.mode);
  const executionMode: AutomationMode | null =
    modeRaw === 'script_only' || modeRaw === 'agent' || modeRaw === 'code_dry_run' ? modeRaw : null;
  return {
    ...toRun(row),
    executionMode,
  };
}

export function toStandingOrder(row: DbRow): StandingOrder {
  return {
    id: String(row.id),
    title: String(row.title),
    scope: String(row.scope),
    instructions: String(row.instructions),
    boundaries: String(row.boundaries),
    enabled: Number(row.enabled) !== 0,
    createdAt: new Date(Number(row.created_at)).toISOString(),
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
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

export function migrateAutomationsSchema(db: DatabaseSync): void {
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
    ['mode', 'ALTER TABLE automation_runs ADD COLUMN mode TEXT'],
  ];
  for (const [col, ddl] of runMigrations) {
    if (!runCols.has(col)) db.exec(ddl);
  }

  migrateDeferredEventsSchema(db);
  db.exec(AUTOMATIONS_M4_INDEXES);
}


const MAX_STANDING_ORDERS_PROMPT_CHARS = 4_000;

export function createStandingOrdersOps(db: DatabaseSync, now: () => number) {
  function listStandingOrders(includeDisabled = true, limit: number | null = 200): StandingOrder[] {
    const where = includeDisabled ? '' : 'WHERE enabled = 1 ';
    const limitClause = limit === null ? '' : ` LIMIT ${Math.max(1, Math.trunc(limit))}`;
    const sql = `SELECT * FROM standing_orders ${where}ORDER BY updated_at DESC, id ASC${limitClause}`;
    return (db.prepare(sql).all() as DbRow[]).map(toStandingOrder);
  }

  function upsertStandingOrder(input: UpsertStandingOrderInput): StandingOrder {
    const ts = now();
    const id = input.id?.trim() || randomUUID();
    const existing = db.prepare('SELECT * FROM standing_orders WHERE id = ?').get(id) as DbRow | undefined;
    if (existing) {
      db.prepare(
        `UPDATE standing_orders
         SET title = ?, scope = ?, instructions = ?, boundaries = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        input.title.trim(),
        input.scope !== undefined ? input.scope.trim() : String(existing.scope),
        input.instructions.trim(),
        input.boundaries !== undefined ? input.boundaries.trim() : String(existing.boundaries),
        input.enabled !== undefined ? (input.enabled ? 1 : 0) : Number(existing.enabled),
        ts,
        id,
      );
    } else {
      db.prepare(
        `INSERT INTO standing_orders (id, title, scope, instructions, boundaries, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.title.trim(),
        (input.scope ?? '').trim(),
        input.instructions.trim(),
        (input.boundaries ?? '').trim(),
        (input.enabled ?? true) ? 1 : 0,
        ts,
        ts,
      );
    }
    return toStandingOrder(db.prepare('SELECT * FROM standing_orders WHERE id = ?').get(id) as DbRow);
  }

  function deleteStandingOrder(id: string): boolean {
    return Number(db.prepare('DELETE FROM standing_orders WHERE id = ?').run(id).changes) > 0;
  }

  function renderStandingOrdersSection(options?: { onlyTruncated?: boolean }): string | undefined {
    const active = listStandingOrders(false);
    const selected = options?.onlyTruncated
      ? active.filter(order => isStandingOrderConstraintTruncated(order))
      : active;
    if (selected.length === 0) return undefined;
    const lines = [
      options?.onlyTruncated
        ? 'Full operational constraints for long standing orders (preserved alongside typed memory):'
        : 'Active standing orders from the owner (follow continuously within their scope):',
    ];
    let length = lines[0]!.length;
    for (const order of selected) {
      const scopePart = order.scope ? ` [${order.scope}]` : '';
      const boundaryPart = order.boundaries ? ` (Boundaries: ${order.boundaries})` : '';
      const line = `- ${order.title}${scopePart}: ${order.instructions}${boundaryPart}`;
      if (lines.length > 1 && length + line.length + 1 > MAX_STANDING_ORDERS_PROMPT_CHARS) break;
      lines.push(line);
      length += line.length + 1;
    }
    return lines.join('\n');
  }

  return {
    listStandingOrders,
    upsertStandingOrder,
    deleteStandingOrder,
    renderStandingOrdersSection,
  };
}
