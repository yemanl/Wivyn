import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ModuleError } from '@wivyn/protocol';
import { computeNextRunAt, validateSchedule } from './cron.js';
import {
  AUTOMATIONS_SCHEMA,
  type Automation,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationRunTriggerKind,
  type AutomationScheduleKind,
  type AutomationTrigger,
  type AutomationUntil,
  type CreateAutomationInput,
  type UpdateAutomationInput,
} from './schema.js';
import {
  assertSafeRelativeScriptPath,
  assertValidEventId,
  type AutomationRecord,
  createDeferredEventOps,
  createEventAuditOps,
  type DbRow,
  type DeferredEventRecord,
  type DeferredQueueLimits,
  type DisposedDeferredEvent,
  droppedReasonForStop,
  type FinalizeRunResult,
  isManualOrEnabled,
  migrateAutomationsSchema,
  normalizeAutomationTopic,
  normalizeDeliveryTarget,
  parseOptionalIso,
  type RetiredRoutineCleanupRecord,
  routineRequestIdFor,
  type RunningRunRecord,
  toAutomation,
  toRecord,
  toRetiredCleanup,
  toRun,
  toRunningRun,
  type TryFinalizeRunResult,
  validateModeAndActiveHours,
  validateTriggerAndUntil,
} from './store-helpers.js';

export {
  assertSafeRelativeScriptPath,
  assertValidEventId,
  droppedReasonForStop,
  isManualOrEnabled,
  routineRequestIdFor,
  toAutomation,
  type AutomationRecord,
  type DeferredEventRecord,
  type DeferredQueueLimits,
  type DisposedDeferredEvent,
  type FinalizeRunResult,
  type RetiredRoutineCleanupRecord,
  type RunningRunRecord,
  type TryFinalizeRunResult,
};

export async function openAutomationsStore(
  directory: string,
  now: () => number,
  home: string,
  deferredLimits?: DeferredQueueLimits,
  capture?: (key: string, automation: Automation, internal?: boolean, parentRunId?: string) => void,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'automations.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(AUTOMATIONS_SCHEMA);
  migrateAutomationsSchema(db, now);
  // Install before interrupted runs are finalized. Existing terminal history is deliberately absent.
  db.exec(`
    CREATE TABLE IF NOT EXISTS outreach_completions (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE REFERENCES automation_runs(id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS outreach_insert AFTER INSERT ON automation_runs
    WHEN NEW.status != 'running' BEGIN
      INSERT INTO outreach_completions(run_id) VALUES (NEW.id) ON CONFLICT(run_id) DO NOTHING;
    END;
    CREATE TRIGGER IF NOT EXISTS outreach_finish AFTER UPDATE OF status ON automation_runs
    WHEN OLD.status = 'running' AND NEW.status != 'running' BEGIN
      INSERT INTO outreach_completions(run_id) VALUES (NEW.id) ON CONFLICT(run_id) DO NOTHING;
    END;
  `);
  const eventAuditOps = createEventAuditOps(db, now);
  const deferredOps = createDeferredEventOps(db, now, input => eventAuditOps.recordDroppedEventDecision(input), deferredLimits);

  let txDepth = 0;

  function inTransaction<T>(fn: () => T): T {
    if (txDepth === 0) {
      db.exec('BEGIN IMMEDIATE');
      txDepth = 1;
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      } finally {
        txDepth = 0;
      }
    }
    const savepoint = `sp_${txDepth}`;
    db.exec(`SAVEPOINT ${savepoint}`);
    txDepth += 1;
    try {
      const value = fn();
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return value;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        // Ignore rollback failure.
      }
      throw error;
    } finally {
      txDepth -= 1;
    }
  }

  function getRecord(id: string): AutomationRecord | undefined {
    const row = db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function getAutomation(id: string): Automation | undefined {
    const rec = getRecord(id);
    return rec ? toAutomation(rec) : undefined;
  }

  function completedAfter(sequence: number) {
    const rows = db.prepare(`SELECT r.*, c.sequence FROM outreach_completions c
      JOIN automation_runs r ON r.id = c.run_id
      WHERE c.sequence > ? ORDER BY c.sequence LIMIT 200`).all(sequence) as DbRow[];
    return rows.map(row => ({sequence: Number(row.sequence), run: toRun(row)}));
  }

  function listAutomations(includeDisabled = true, offset = 0): Automation[] {
    const sql = includeDisabled
      ? 'SELECT * FROM automations ORDER BY created_at DESC, id ASC LIMIT 200 OFFSET ?'
      : 'SELECT * FROM automations WHERE enabled = 1 ORDER BY created_at DESC, id ASC LIMIT 200 OFFSET ?';
    return (db.prepare(sql).all(offset) as DbRow[]).map(row => toAutomation(toRecord(row)));
  }

  function createAutomation(input: CreateAutomationInput): Automation {
    const ts = now();
    const id = randomUUID();
    const trigger: AutomationTrigger = input.trigger ?? { kind: 'schedule' };
    const until: AutomationUntil | null = input.until ?? null;
    const expiresAtMs = parseOptionalIso(input.expiresAt);
    const maxRuns = input.maxRuns ?? null;
    const scriptPath = input.scriptPath?.trim() || null;
    const prompt = input.prompt?.trim() || null;
    const cwd = input.cwd?.trim() || null;
    const enabled = input.enabled ?? true;
    const respectQuietHours = input.respectQuietHours ?? input.mode !== 'script_only';
    const activeStart = input.activeHoursStartMinute ?? null;
    const activeEnd = input.activeHoursEndMinute ?? null;
    const delivery = input.delivery ?? 'immediate';
    const deliveryChannel = input.deliveryChannel ?? 'default';
    const deliveryTarget = normalizeDeliveryTarget(input.deliveryTarget);
    const topic = normalizeAutomationTopic(input.topic);
    const urgency = input.urgency ?? 'normal';

    validateModeAndActiveHours(home, {
      mode: input.mode,
      scriptPath,
      prompt,
      activeHoursStartMinute: activeStart,
      activeHoursEndMinute: activeEnd,
    });
    validateTriggerAndUntil(trigger, until);

    if (expiresAtMs !== null && expiresAtMs <= ts) {
      throw new ModuleError('automation_already_expired');
    }
    if (maxRuns !== null && (!Number.isInteger(maxRuns) || maxRuns < 1)) {
      throw new ModuleError('invalid_max_runs');
    }

    let scheduleKind: AutomationScheduleKind;
    let cronExpr: string | null = null;
    let intervalMinutes: number | null = null;
    let runAtMs: number | null = null;
    let nextRunAtMs: number | null = null;

    if (trigger.kind === 'event') {
      // Legacy compatibility values; event routines are never polled by dueAutomations.
      scheduleKind = 'once';
    } else {
      if (!input.scheduleKind) throw new ModuleError('invalid_schedule');
      scheduleKind = input.scheduleKind;
      cronExpr = input.cronExpr?.trim() || null;
      intervalMinutes = input.intervalMinutes ?? null;
      runAtMs = parseOptionalIso(input.runAt);
      const schedule = { scheduleKind, cronExpr, intervalMinutes, runAtMs };
      validateSchedule(schedule);
      nextRunAtMs = enabled ? computeNextRunAt(schedule, ts) : null;
    }

    const triggerJson = trigger.kind === 'event' ? JSON.stringify(trigger) : null;
    const untilJson = until ? JSON.stringify(until) : null;
    const disabledAtMs = enabled ? null : ts;
    const disabledReason = enabled ? null : 'manual';

    db.prepare(
      `INSERT INTO automations (
        id, name, description, mode, schedule_kind, cron_expr, interval_minutes, run_at,
        script_path, prompt, cwd, conversation_id, enabled, respect_quiet_hours, idle_only,
        active_hours_start_minute, active_hours_end_minute, last_run_at, next_run_at, created_at, updated_at,
        trigger_kind, trigger_json, expires_at, max_runs, until_json, run_count, disabled_at, disabled_reason,
        delivery, delivery_channel, delivery_target, topic, urgency
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.name.trim(),
      (input.description ?? '').trim(),
      input.mode,
      scheduleKind,
      cronExpr,
      intervalMinutes,
      runAtMs,
      scriptPath,
      prompt,
      cwd,
      input.conversationId ?? null,
      enabled ? 1 : 0,
      respectQuietHours ? 1 : 0,
      input.idleOnly ? 1 : 0,
      activeStart,
      activeEnd,
      nextRunAtMs,
      ts,
      ts,
      trigger.kind,
      triggerJson,
      expiresAtMs,
      maxRuns,
      untilJson,
      disabledAtMs,
      disabledReason,
      delivery,
      deliveryChannel,
      deliveryTarget,
      topic,
      urgency,
    );
    return toAutomation(getRecord(id)!);
  }

  function updateAutomationWithDisposed(input: UpdateAutomationInput): {
    automation: Automation;
    disposedDeferred: DisposedDeferredEvent[];
  } {
    return inTransaction(() => {
      const cur = getRecord(input.id);
      if (!cur) throw new ModuleError('unknown_automation');
      const ts = now();
      if (input.clearExpiresAt && input.expiresAt !== undefined && input.expiresAt !== null) {
        throw new ModuleError('invalid_update');
      }
      if (input.clearMaxRuns && input.maxRuns !== undefined && input.maxRuns !== null) {
        throw new ModuleError('invalid_update');
      }
      if (input.clearUntil && input.until !== undefined && input.until !== null) {
        throw new ModuleError('invalid_update');
      }
      if (input.clearDeliveryTarget && input.deliveryTarget !== undefined && input.deliveryTarget !== null) {
        throw new ModuleError('invalid_update');
      }
      if (input.clearTopic && input.topic !== undefined && input.topic !== null) {
        throw new ModuleError('invalid_update');
      }
      const mode = input.mode ?? cur.mode;
      const trigger: AutomationTrigger = input.trigger ?? cur.trigger;
      const until: AutomationUntil | null = input.clearUntil
        ? null
        : input.until === undefined
          ? cur.until
          : input.until;
      const expiresAtMs = input.clearExpiresAt
        ? null
        : input.expiresAt === undefined
          ? cur.expiresAtMs
          : parseOptionalIso(input.expiresAt);
      const maxRuns = input.clearMaxRuns ? null : input.maxRuns === undefined ? cur.maxRuns : input.maxRuns;
      const scriptPath = input.scriptPath === undefined ? cur.scriptPath : input.scriptPath?.trim() || null;
      const prompt = input.prompt === undefined ? cur.prompt : input.prompt?.trim() || null;
      const cwd = input.cwd === undefined ? cur.cwd : input.cwd?.trim() || null;
      const conversationId = input.conversationId === undefined ? cur.conversationId : input.conversationId;
      const enabled = input.enabled ?? cur.enabled;
      const respectQuietHours = input.respectQuietHours ?? cur.respectQuietHours;
      const idleOnly = input.idleOnly ?? cur.idleOnly;
      const activeStart =
        input.activeHoursStartMinute === undefined ? cur.activeHoursStartMinute : input.activeHoursStartMinute;
      const delivery = input.delivery ?? cur.delivery;
      const deliveryChannel = input.deliveryChannel ?? cur.deliveryChannel;
      const deliveryTarget = input.clearDeliveryTarget
        ? null
        : input.deliveryTarget === undefined
          ? cur.deliveryTarget
          : normalizeDeliveryTarget(input.deliveryTarget);
      const topic = input.clearTopic
        ? null
        : input.topic === undefined
          ? cur.topic
          : normalizeAutomationTopic(input.topic);
      const urgency = input.urgency ?? cur.urgency;
      const activeEnd =
        input.activeHoursEndMinute === undefined ? cur.activeHoursEndMinute : input.activeHoursEndMinute;

      validateModeAndActiveHours(home, {
        mode,
        scriptPath,
        prompt,
        activeHoursStartMinute: activeStart,
        activeHoursEndMinute: activeEnd,
      });
      validateTriggerAndUntil(trigger, until);

      if (maxRuns !== null && (!Number.isInteger(maxRuns) || maxRuns < 1)) {
        throw new ModuleError('invalid_max_runs');
      }
      if (
        (!input.clearExpiresAt && input.expiresAt !== undefined && expiresAtMs !== null && expiresAtMs <= ts) ||
        (enabled && expiresAtMs !== null && expiresAtMs <= ts)
      ) {
        throw new ModuleError('automation_already_expired');
      }

      let scheduleKind: AutomationScheduleKind;
      let cronExpr: string | null;
      let intervalMinutes: number | null;
      let runAtMs: number | null;
      let nextRunAtMs: number | null;

      if (trigger.kind === 'event') {
        scheduleKind = 'once';
        cronExpr = null;
        intervalMinutes = null;
        runAtMs = null;
        nextRunAtMs = null;
      } else {
        scheduleKind = input.scheduleKind ?? cur.scheduleKind;
        cronExpr = input.cronExpr === undefined ? cur.cronExpr : input.cronExpr?.trim() || null;
        intervalMinutes = input.intervalMinutes === undefined ? cur.intervalMinutes : input.intervalMinutes;
        runAtMs = input.runAt === undefined ? cur.runAtMs : parseOptionalIso(input.runAt);
        const schedule = { scheduleKind, cronExpr, intervalMinutes, runAtMs };
        validateSchedule(schedule);

        const scheduleChanged =
          cur.triggerKind !== 'schedule' ||
          scheduleKind !== cur.scheduleKind ||
          cronExpr !== cur.cronExpr ||
          intervalMinutes !== cur.intervalMinutes ||
          runAtMs !== cur.runAtMs;
        nextRunAtMs = cur.nextRunAtMs;
        if (!enabled) nextRunAtMs = null;
        else if (scheduleChanged || (!cur.enabled && enabled) || nextRunAtMs === null) {
          nextRunAtMs = computeNextRunAt(schedule, ts);
        }
      }

      let disabledAtMs = cur.disabledAtMs;
      let disabledReason = cur.disabledReason;
      let runCount = cur.runCount;
      let lifecycleGen = cur.lifecycleGen;
      let disposedDeferred: DisposedDeferredEvent[] = [];
      if (!cur.enabled && enabled) {
        disabledAtMs = null;
        disabledReason = null;
        lifecycleGen = cur.lifecycleGen + 1;
        if (cur.disabledReason === 'max_runs_reached' || (maxRuns !== null && cur.runCount >= maxRuns)) {
          runCount = 0;
        }
      } else if (cur.enabled && !enabled) {
        disabledAtMs = ts;
        disabledReason = 'manual';
      } else if (!cur.enabled && !enabled && disabledReason === null) {
        disabledAtMs = disabledAtMs ?? ts;
        disabledReason = 'manual';
      }

      const triggerJson = trigger.kind === 'event' ? JSON.stringify(trigger) : null;
      const untilJson = until ? JSON.stringify(until) : null;

      db.prepare(
        `UPDATE automations SET
          name = ?, description = ?, mode = ?, schedule_kind = ?, cron_expr = ?, interval_minutes = ?,
          run_at = ?, script_path = ?, prompt = ?, cwd = ?, conversation_id = ?, enabled = ?,
          respect_quiet_hours = ?, idle_only = ?, active_hours_start_minute = ?, active_hours_end_minute = ?,
          next_run_at = ?, updated_at = ?, trigger_kind = ?, trigger_json = ?, expires_at = ?,
          max_runs = ?, until_json = ?, run_count = ?, disabled_at = ?, disabled_reason = ?,
          config_rev = config_rev + 1, lifecycle_gen = ?,
          delivery = ?, delivery_channel = ?, delivery_target = ?, topic = ?, urgency = ?
        WHERE id = ?`,
      ).run(
        input.name !== undefined ? input.name.trim() : cur.name,
        input.description !== undefined ? input.description.trim() : cur.description,
        mode,
        scheduleKind,
        cronExpr,
        intervalMinutes,
        runAtMs,
        scriptPath,
        prompt,
        cwd,
        conversationId,
        enabled ? 1 : 0,
        respectQuietHours ? 1 : 0,
        idleOnly ? 1 : 0,
        activeStart,
        activeEnd,
        nextRunAtMs,
        ts,
        trigger.kind,
        triggerJson,
        expiresAtMs,
        maxRuns,
        untilJson,
        runCount,
        disabledAtMs,
        disabledReason,
        lifecycleGen,
        delivery,
        deliveryChannel,
        deliveryTarget,
        topic,
        urgency,
        input.id,
      );
      if (cur.enabled && !enabled) {
        disposedDeferred = deferredOps.disposeDeferredEventsForStop(input.id, 'manual', ts);
      }
      return { automation: toAutomation(getRecord(input.id)!), disposedDeferred };
    });
  }

  function updateAutomation(input: UpdateAutomationInput): Automation {
    return updateAutomationWithDisposed(input).automation;
  }

  function deleteAutomationWithDeferred(id: string): { deleted: boolean; deferredIds: string[] } {
    return inTransaction(() => {
      const deferredIds = deferredOps.listDeferredEventIdsForAutomation(id);
      const deleted = Number(db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes) > 0;
      if (deleted) deferredOps.gcDeferredPayloads();
      return { deleted, deferredIds };
    });
  }

  function deleteAutomation(id: string): boolean {
    return deleteAutomationWithDeferred(id).deleted;
  }

  function dueAutomations(nowMs: number): AutomationRecord[] {
    const sql = `SELECT * FROM automations
      WHERE enabled = 1 AND trigger_kind = 'schedule' AND next_run_at IS NOT NULL AND next_run_at <= ?
      ORDER BY next_run_at ASC, created_at ASC`;
    return (db.prepare(sql).all(nowMs) as DbRow[]).map(toRecord);
  }

  function listEnabledEventTriggered(source: string): AutomationRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM automations
         WHERE enabled = 1 AND trigger_kind = 'event'
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows
      .map(toRecord)
      .filter(rec => rec.trigger.kind === 'event' && rec.trigger.source === source);
  }

  function listEnabledWithUntilEvent(source: string): AutomationRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM automations
         WHERE enabled = 1 AND until_json IS NOT NULL
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows
      .map(toRecord)
      .filter(rec => rec.until?.kind === 'event' && rec.until.source === source);
  }

  function disableAutomationInternal(
    id: string,
    reason: string,
    nowMs: number,
    includeManual: boolean,
    excludeDeferredId?: string,
    parentRunId?: string,
  ): { changed: boolean; disposedDeferred: DisposedDeferredEvent[] } {
    return inTransaction(() => {
      const clippedReason = reason.slice(0, 500);
      const cond = includeManual
        ? "id = ? AND (enabled = 1 OR disabled_reason IS NULL OR disabled_reason = 'manual')"
        : 'id = ? AND enabled = 1';
      const changes = Number(
        db
          .prepare(
            `UPDATE automations
             SET enabled = 0, next_run_at = NULL, disabled_at = ?, disabled_reason = ?,
                 updated_at = ?, config_rev = config_rev + 1
             WHERE ${cond}`,
          )
          .run(nowMs, clippedReason, nowMs, id).changes,
      );
      if (changes === 0) return { changed: false, disposedDeferred: [] };
      capture?.(`deactivation:${id}:${clippedReason}|${new Date(nowMs).toISOString()}`, getAutomation(id)!, false, parentRunId);
      const disposedDeferred = deferredOps.disposeDeferredEventsForStop(
        id,
        clippedReason,
        nowMs,
        excludeDeferredId,
      );
      return { changed: true, disposedDeferred };
    });
  }

  function disableAutomationWithDispose(
    id: string,
    reason: string,
    nowMs = now(),
    excludeDeferredId?: string,
  ) {
    return disableAutomationInternal(id, reason, nowMs, false, excludeDeferredId);
  }

  function disableAutomation(id: string, reason: string, nowMs = now()): boolean {
    return disableAutomationInternal(id, reason, nowMs, false).changed;
  }

  function disableAutomationForAutoStopWithDispose(
    id: string,
    reason: string,
    nowMs = now(),
    excludeDeferredId?: string,
  ) {
    return disableAutomationInternal(id, reason, nowMs, true, excludeDeferredId);
  }

  function disableAutomationForAutoStop(id: string, reason: string, nowMs = now()): boolean {
    return disableAutomationForAutoStopWithDispose(id, reason, nowMs).changed;
  }

  function disableExpiredAutomationsWithDispose(nowMs = now()): {
    expired: AutomationRecord[];
    disposedDeferred: DisposedDeferredEvent[];
  } {
    return inTransaction(() => {
      const expired = (
        db
          .prepare(
            `SELECT * FROM automations
             WHERE enabled = 1 AND expires_at IS NOT NULL AND expires_at <= ?
             ORDER BY expires_at ASC, id ASC`,
          )
          .all(nowMs) as DbRow[]
      ).map(toRecord);
      const disposedDeferred: DisposedDeferredEvent[] = [];
      for (const rec of expired) {
        const res = disableAutomationWithDispose(rec.id, 'expired', nowMs);
        disposedDeferred.push(...res.disposedDeferred);
      }
      return { expired, disposedDeferred };
    });
  }

  function disableExpiredAutomations(nowMs = now()): AutomationRecord[] {
    return disableExpiredAutomationsWithDispose(nowMs).expired;
  }

  function updateSchedulePointers(
    id: string,
    update: { lastRunAtMs?: number | undefined; nextRunAtMs: number | null },
  ): void {
    const ts = now();
    if (update.lastRunAtMs !== undefined) {
      db.prepare('UPDATE automations SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(
        update.lastRunAtMs,
        update.nextRunAtMs,
        ts,
        id,
      );
      return;
    }
    db.prepare('UPDATE automations SET next_run_at = ?, updated_at = ? WHERE id = ?').run(
      update.nextRunAtMs,
      ts,
      id,
    );
  }

  function getRun(id: string): AutomationRun | undefined {
    const row = db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRun(row) : undefined;
  }

  function createRun(input: {
    internal?: boolean | undefined;
    id?: string;
    automationId: string;
    status: AutomationRunStatus;
    reason?: string | null;
    summary?: string | null;
    stdout?: string | null;
    conversationId?: string | null;
    startedAtMs?: number;
    finishedAtMs?: number | null;
    error?: string | null;
    triggerKind?: AutomationRunTriggerKind | null;
    eventSource?: string | null;
    eventType?: string | null;
    eventId?: string | null;
    requestId?: string | null;
    silentReason?: string | null;
  }): AutomationRun {
    const id = input.id ?? randomUUID();
    if (capture) capture('run:' + id, getAutomation(input.automationId)!, input.internal);
    db.prepare(
      `INSERT INTO automation_runs (
        id, automation_id, status, reason, summary, stdout,
        conversation_id, started_at, finished_at, error,
        trigger_kind, event_source, event_type, event_id, request_id, silent_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.automationId,
      input.status,
      input.reason ?? null,
      input.summary ?? null,
      input.stdout ?? null,
      input.conversationId ?? null,
      input.startedAtMs ?? now(),
      input.finishedAtMs ?? null,
      input.error ?? null,
      input.triggerKind ?? null,
      input.eventSource ?? null,
      input.eventType ?? null,
      input.eventId !== undefined && input.eventId !== null ? assertValidEventId(input.eventId) : null,
      input.requestId ?? null,
      input.silentReason ?? null,
    );
    return toRun(db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as DbRow);
  }

  function setRunConversationId(runId: string, conversationId: string): void {
    db.prepare(
      `UPDATE automation_runs
       SET conversation_id = ?
       WHERE id = ? AND status = 'running'`,
    ).run(conversationId, runId);
  }

  type FinalizeUpdate = {
    status: Exclude<AutomationRunStatus, 'running'>;
    reason?: string | null;
    summary?: string | null;
    stdout?: string | null;
    conversationId?: string | null;
    finishedAtMs?: number;
    error?: string | null;
    silentReason?: string | null;
  };

  function tryFinalizeRun(id: string, update: FinalizeUpdate): TryFinalizeRunResult {
    return inTransaction((): TryFinalizeRunResult => {
      const finishedAtMs = update.finishedAtMs ?? now();
      const changes = Number(
        db
          .prepare(
            `UPDATE automation_runs SET
              status = ?, reason = COALESCE(?, reason), summary = ?, stdout = ?,
              conversation_id = COALESCE(?, conversation_id),
              finished_at = ?, error = ?, silent_reason = ?
            WHERE id = ? AND status = 'running'`,
          )
          .run(
            update.status,
            update.reason ?? null,
            update.summary ?? null,
            update.stdout ?? null,
            update.conversationId ?? null,
            finishedAtMs,
            update.error ?? null,
            update.silentReason ?? null,
            id,
          ).changes,
      );

      const row = db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as DbRow | undefined;
      if (!row) {
        return { run: null, deleted: true, transitioned: false, disabledReason: null, disposedDeferred: [] };
      }
      const run = toRun(row);
      if (changes === 0) {
        return { run, deleted: false, transitioned: false, disabledReason: null, disposedDeferred: [] };
      }

      let disabledReason: string | null = null;
      let disposedDeferred: DisposedDeferredEvent[] = [];
      if (update.status === 'succeeded' || update.status === 'silent' || update.status === 'failed') {
        db.prepare('UPDATE automations SET run_count = run_count + 1, updated_at = ? WHERE id = ?').run(
          finishedAtMs,
          run.automationId,
        );
        const rec = getRecord(run.automationId);
        if (rec && isManualOrEnabled(rec)) {
          if (rec.expiresAtMs !== null && finishedAtMs >= rec.expiresAtMs) {
            disabledReason = 'expired';
          } else if (update.status === 'succeeded' && rec.until?.kind === 'first_success') {
            disabledReason = 'until_first_success';
          } else if (rec.maxRuns !== null && rec.runCount >= rec.maxRuns) {
            disabledReason = 'max_runs_reached';
          }
          if (disabledReason) {
            const stopped = disableAutomationInternal(rec.id, disabledReason, finishedAtMs, true, undefined, id);
            disposedDeferred = stopped.disposedDeferred;
          }
        }
      }

      return { run, deleted: false, transitioned: true, disabledReason, disposedDeferred };
    });
  }

  function finalizeRun(id: string, update: FinalizeUpdate): FinalizeRunResult {
    const res = tryFinalizeRun(id, update);
    if (res.deleted) throw new ModuleError('unknown_automation_run');
    return {
      run: res.run,
      transitioned: res.transitioned,
      disabledReason: res.disabledReason,
      disposedDeferred: res.disposedDeferred,
    };
  }

  function finishRun(id: string, update: FinalizeUpdate): AutomationRun {
    return finalizeRun(id, update).run;
  }

  type RunsFilterOptions = {
    automationId?: string;
    eventSource?: string;
    eventId?: string;
    status?: AutomationRunStatus;
    sinceMs?: number;
    afterId?: string;
    excludeRunning?: boolean;
  };

  function buildRunsWhere(options?: RunsFilterOptions): { where: string; params: Array<string | number> } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.automationId) {
      clauses.push('automation_id = ?');
      params.push(options.automationId);
    }
    if (options?.eventSource) {
      clauses.push('event_source = ?');
      params.push(options.eventSource);
    }
    if (options?.eventId) {
      clauses.push('event_id = ?');
      params.push(options.eventId);
    }
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options?.excludeRunning) {
      clauses.push("status != 'running'");
    }
    if (options?.sinceMs !== undefined) {
      if (options.afterId !== undefined) {
        clauses.push(
          '(COALESCE(finished_at, started_at) > ? OR (COALESCE(finished_at, started_at) = ? AND id > ?))',
        );
        params.push(options.sinceMs, options.sinceMs, options.afterId);
      } else {
        clauses.push('COALESCE(finished_at, started_at) > ?');
        params.push(options.sinceMs);
      }
    }
    return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  function countRuns(options?: RunsFilterOptions): number {
    const { where, params } = buildRunsWhere(options);
    const row = db.prepare(`SELECT COUNT(*) AS count FROM automation_runs ${where}`).get(...params) as
      | { count: number }
      | undefined;
    return Number(row?.count ?? 0);
  }

  function listRuns(
    options?: RunsFilterOptions & { order?: 'asc' | 'desc'; limit?: number; offset?: number },
  ): AutomationRun[] {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const offset = Math.max(options?.offset ?? 0, 0);
    const { where, params } = buildRunsWhere(options);
    params.push(limit, offset);
    const orderBy =
      options?.order === 'asc'
        ? 'ORDER BY COALESCE(finished_at, started_at) ASC, id ASC'
        : 'ORDER BY started_at DESC, rowid DESC';
    return (
      db
        .prepare(`SELECT * FROM automation_runs ${where} ${orderBy} LIMIT ? OFFSET ?`)
        .all(...params) as DbRow[]
    ).map(toRun);
  }

  function listRunningRuns(): RunningRunRecord[] {
    return (
      db
        .prepare("SELECT * FROM automation_runs WHERE status = 'running' ORDER BY started_at ASC, rowid ASC")
        .all() as DbRow[]
    ).map(toRunningRun);
  }

  function countRunningRuns(automationId: string): number {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE automation_id = ? AND status = 'running'")
      .get(automationId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  function hasAllowedEventDecision(automationId: string, source: string, eventId: string): boolean {
    const validEventId = assertValidEventId(eventId);
    const row = db
      .prepare(
        `SELECT 1 AS found FROM automation_event_decisions
         WHERE automation_id = ? AND source = ? AND event_id = ? AND decision = 'allowed'
         LIMIT 1`,
      )
      .get(automationId, source.slice(0, 100), validEventId) as { found: number } | undefined;
    return Boolean(row?.found);
  }

  function listRetiredCleanups(): RetiredRoutineCleanupRecord[] {
    return (
      db
        .prepare('SELECT * FROM automation_retired_cleanup ORDER BY created_at ASC, run_id ASC')
        .all() as DbRow[]
    ).map(toRetiredCleanup);
  }

  function recordRetiredCleanup(input: {
    readonly runId: string;
    readonly automationId: string;
    readonly conversationId?: string | null | undefined;
    readonly requestId?: string | null | undefined;
  }): void {
    db.prepare(
      `INSERT INTO automation_retired_cleanup (
        run_id, automation_id, conversation_id, request_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        conversation_id = COALESCE(automation_retired_cleanup.conversation_id, excluded.conversation_id),
        request_id = COALESCE(automation_retired_cleanup.request_id, excluded.request_id)`,
    ).run(
      input.runId,
      input.automationId,
      input.conversationId ?? null,
      input.requestId ?? null,
      now(),
    );
  }

  function hasRetiredCleanupFor(params: {
    readonly conversationId?: string | null | undefined;
    readonly requestId?: string | null | undefined;
    readonly runId?: string | null | undefined;
  }): boolean {
    if (params.runId) {
      const byRun = db
        .prepare('SELECT 1 AS found FROM automation_retired_cleanup WHERE run_id = ? LIMIT 1')
        .get(params.runId) as { found?: number } | undefined;
      if (byRun?.found) return true;
    }
    if (params.requestId) {
      const byReq = params.conversationId
        ? (db
            .prepare(
              `SELECT 1 AS found FROM automation_retired_cleanup
               WHERE request_id = ?
                 AND (conversation_id = ? OR (conversation_id IS NULL AND (? IS NULL OR run_id = ?)))
               LIMIT 1`,
            )
            .get(params.requestId, params.conversationId, params.runId ?? null, params.runId ?? null) as
            | { found?: number }
            | undefined)
        : (db
            .prepare('SELECT 1 AS found FROM automation_retired_cleanup WHERE request_id = ? LIMIT 1')
            .get(params.requestId) as { found?: number } | undefined);
      if (byReq?.found) return true;
    }
    return false;
  }

  function clearRetiredCleanup(runId: string): boolean {
    return Number(db.prepare('DELETE FROM automation_retired_cleanup WHERE run_id = ?').run(runId).changes) > 0;
  }

  function recoverInterruptedRunsReturning(): AutomationRun[] {
    const rows = db
      .prepare("SELECT id FROM automation_runs WHERE status = 'running' AND request_id IS NULL")
      .all() as Array<{ id: string }>;
    const recovered: AutomationRun[] = [];
    const ts = now();
    for (const row of rows) {
      const result = finalizeRun(row.id, {
        status: 'failed',
        error: 'interrupted_by_restart',
        finishedAtMs: ts,
      });
      if (result.transitioned) recovered.push(result.run);
    }
    return recovered;
  }

  function recoverInterruptedRuns(): number {
    return recoverInterruptedRunsReturning().length;
  }

  return {
    db,
    inTransaction,
    getRecord,
    getAutomation,
    completedAfter,
    listAutomations,
    createAutomation,
    updateAutomation,
    updateAutomationWithDisposed,
    deleteAutomation,
    deleteAutomationWithDeferred,
    dueAutomations,
    listEnabledEventTriggered,
    listEnabledWithUntilEvent,
    disableAutomation,
    disableAutomationWithDispose,
    disableAutomationForAutoStop,
    disableAutomationForAutoStopWithDispose,
    disableExpiredAutomations,
    disableExpiredAutomationsWithDispose,
    ...deferredOps,
    updateSchedulePointers,
    getRun,
    runIdForRequest(conversationId: string, requestId: string) {
      const row = db.prepare('SELECT id FROM automation_runs WHERE conversation_id=? AND request_id=?').get(conversationId, requestId);
      return row ? String(row.id) : undefined;
    },
    createRun,
    setRunConversationId,
    tryFinalizeRun,
    finalizeRun,
    finishRun,
    countRuns,
    listRuns,
    listRunningRuns,
    countRunningRuns,
    hasAllowedEventDecision,
    listRetiredCleanups,
    recordRetiredCleanup,
    hasRetiredCleanupFor,
    clearRetiredCleanup,
    recoverInterruptedRuns,
    recoverInterruptedRunsReturning,
    ...eventAuditOps,
    close() {
      db.close();
    },
  };
}

export type AutomationsStore = Awaited<ReturnType<typeof openAutomationsStore>>;
