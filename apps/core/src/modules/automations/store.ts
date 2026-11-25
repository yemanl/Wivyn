import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ModuleError } from '@wivyn/protocol';
import { computeNextRunAt, validateSchedule } from './cron.js';
import {
  AUTOMATIONS_SCHEMA,
  type Automation,
  type AutomationMode,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationScheduleKind,
  type CreateAutomationInput,
  type StandingOrder,
  type UpdateAutomationInput,
  type UpsertStandingOrderInput,
} from './schema.js';

const MAX_STANDING_ORDERS_PROMPT_CHARS = 4_000;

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
};

type DbRow = Record<string, string | number | null>;

const optStr = (v: string | number | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v);
const optNum = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);
const isoOrNull = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function toRecord(row: DbRow): AutomationRecord {
  const convId = optStr(row.conversation_id);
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
  };
}

function toRun(row: DbRow): AutomationRun {
  const convId = optStr(row.conversation_id);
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
  };
}

function toStandingOrder(row: DbRow): StandingOrder {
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

function parseOptionalIso(value: string | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new ModuleError('invalid_timestamp');
  return parsed;
}

function validateModeAndActiveHours(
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

export async function openAutomationsStore(directory: string, now: () => number, home: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'automations.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(AUTOMATIONS_SCHEMA);

  function getRecord(id: string): AutomationRecord | undefined {
    const row = db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function listAutomations(includeDisabled = true): Automation[] {
    const sql = includeDisabled
      ? 'SELECT * FROM automations ORDER BY created_at DESC, id ASC LIMIT 200'
      : 'SELECT * FROM automations WHERE enabled = 1 ORDER BY created_at DESC, id ASC LIMIT 200';
    return (db.prepare(sql).all() as DbRow[]).map(row => toAutomation(toRecord(row)));
  }

  function createAutomation(input: CreateAutomationInput): Automation {
    const ts = now();
    const id = randomUUID();
    const runAtMs = parseOptionalIso(input.runAt);
    const cronExpr = input.cronExpr?.trim() || null;
    const intervalMinutes = input.intervalMinutes ?? null;
    const scriptPath = input.scriptPath?.trim() || null;
    const prompt = input.prompt?.trim() || null;
    const cwd = input.cwd?.trim() || null;
    const enabled = input.enabled ?? true;
    const respectQuietHours = input.respectQuietHours ?? input.mode !== 'script_only';
    const activeStart = input.activeHoursStartMinute ?? null;
    const activeEnd = input.activeHoursEndMinute ?? null;

    validateModeAndActiveHours(home, {
      mode: input.mode,
      scriptPath,
      prompt,
      activeHoursStartMinute: activeStart,
      activeHoursEndMinute: activeEnd,
    });
    const schedule = { scheduleKind: input.scheduleKind, cronExpr, intervalMinutes, runAtMs };
    validateSchedule(schedule);
    const nextRunAtMs = enabled ? computeNextRunAt(schedule, ts) : null;

    db.prepare(
      `INSERT INTO automations (
        id, name, description, mode, schedule_kind, cron_expr, interval_minutes, run_at,
        script_path, prompt, cwd, conversation_id, enabled, respect_quiet_hours, idle_only,
        active_hours_start_minute, active_hours_end_minute, last_run_at, next_run_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      id,
      input.name.trim(),
      (input.description ?? '').trim(),
      input.mode,
      input.scheduleKind,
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
    );
    return toAutomation(getRecord(id)!);
  }

  function updateAutomation(input: UpdateAutomationInput): Automation {
    const cur = getRecord(input.id);
    if (!cur) throw new ModuleError('unknown_automation');
    const ts = now();
    const mode = input.mode ?? cur.mode;
    const scheduleKind = input.scheduleKind ?? cur.scheduleKind;
    const cronExpr = input.cronExpr === undefined ? cur.cronExpr : input.cronExpr?.trim() || null;
    const intervalMinutes = input.intervalMinutes === undefined ? cur.intervalMinutes : input.intervalMinutes;
    const runAtMs = input.runAt === undefined ? cur.runAtMs : parseOptionalIso(input.runAt);
    const scriptPath = input.scriptPath === undefined ? cur.scriptPath : input.scriptPath?.trim() || null;
    const prompt = input.prompt === undefined ? cur.prompt : input.prompt?.trim() || null;
    const cwd = input.cwd === undefined ? cur.cwd : input.cwd?.trim() || null;
    const conversationId = input.conversationId === undefined ? cur.conversationId : input.conversationId;
    const enabled = input.enabled ?? cur.enabled;
    const respectQuietHours = input.respectQuietHours ?? cur.respectQuietHours;
    const idleOnly = input.idleOnly ?? cur.idleOnly;
    const activeStart =
      input.activeHoursStartMinute === undefined ? cur.activeHoursStartMinute : input.activeHoursStartMinute;
    const activeEnd =
      input.activeHoursEndMinute === undefined ? cur.activeHoursEndMinute : input.activeHoursEndMinute;

    validateModeAndActiveHours(home, {
      mode,
      scriptPath,
      prompt,
      activeHoursStartMinute: activeStart,
      activeHoursEndMinute: activeEnd,
    });
    const schedule = { scheduleKind, cronExpr, intervalMinutes, runAtMs };
    validateSchedule(schedule);

    const scheduleChanged =
      scheduleKind !== cur.scheduleKind ||
      cronExpr !== cur.cronExpr ||
      intervalMinutes !== cur.intervalMinutes ||
      runAtMs !== cur.runAtMs;
    let nextRunAtMs = cur.nextRunAtMs;
    if (!enabled) nextRunAtMs = null;
    else if (scheduleChanged || (!cur.enabled && enabled) || nextRunAtMs === null) {
      nextRunAtMs = computeNextRunAt(schedule, ts);
    }

    db.prepare(
      `UPDATE automations SET
        name = ?, description = ?, mode = ?, schedule_kind = ?, cron_expr = ?, interval_minutes = ?,
        run_at = ?, script_path = ?, prompt = ?, cwd = ?, conversation_id = ?, enabled = ?,
        respect_quiet_hours = ?, idle_only = ?, active_hours_start_minute = ?, active_hours_end_minute = ?,
        next_run_at = ?, updated_at = ?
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
      input.id,
    );
    return toAutomation(getRecord(input.id)!);
  }

  function deleteAutomation(id: string): boolean {
    return Number(db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes) > 0;
  }

  function dueAutomations(nowMs: number): AutomationRecord[] {
    const sql = `SELECT * FROM automations
      WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
      ORDER BY next_run_at ASC, created_at ASC`;
    return (db.prepare(sql).all(nowMs) as DbRow[]).map(toRecord);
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

  function createRun(input: {
    automationId: string;
    status: AutomationRunStatus;
    reason?: string | null;
    summary?: string | null;
    stdout?: string | null;
    conversationId?: string | null;
    stagedBranch?: string | null;
    startedAtMs?: number;
    finishedAtMs?: number | null;
    error?: string | null;
  }): AutomationRun {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO automation_runs (
        id, automation_id, status, reason, summary, stdout,
        conversation_id, staged_branch, started_at, finished_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.automationId,
      input.status,
      input.reason ?? null,
      input.summary ?? null,
      input.stdout ?? null,
      input.conversationId ?? null,
      input.stagedBranch ?? null,
      input.startedAtMs ?? now(),
      input.finishedAtMs ?? null,
      input.error ?? null,
    );
    return toRun(db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as DbRow);
  }

  function finishRun(
    id: string,
    update: {
      status: Exclude<AutomationRunStatus, 'running'>;
      reason?: string | null;
      summary?: string | null;
      stdout?: string | null;
      conversationId?: string | null;
      stagedBranch?: string | null;
      finishedAtMs?: number;
      error?: string | null;
    },
  ): AutomationRun {
    db.prepare(
      `UPDATE automation_runs SET
        status = ?, reason = COALESCE(?, reason), summary = ?, stdout = ?,
        conversation_id = COALESCE(?, conversation_id), staged_branch = ?, finished_at = ?, error = ?
      WHERE id = ?`,
    ).run(
      update.status,
      update.reason ?? null,
      update.summary ?? null,
      update.stdout ?? null,
      update.conversationId ?? null,
      update.stagedBranch ?? null,
      update.finishedAtMs ?? now(),
      update.error ?? null,
      id,
    );
    return toRun(db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as DbRow);
  }

  function listRuns(options?: { automationId?: string; limit?: number }): AutomationRun[] {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    if (options?.automationId) {
      const sql =
        'SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?';
      return (db.prepare(sql).all(options.automationId, limit) as DbRow[]).map(toRun);
    }
    return (
      db
        .prepare('SELECT * FROM automation_runs ORDER BY started_at DESC, rowid DESC LIMIT ?')
        .all(limit) as DbRow[]
    ).map(toRun);
  }

  function recoverInterruptedRuns(): number {
    const sql = `UPDATE automation_runs
      SET status = 'failed', error = 'interrupted_by_restart', finished_at = ?
      WHERE status = 'running'`;
    return Number(db.prepare(sql).run(now()).changes);
  }

  function listStandingOrders(includeDisabled = true): StandingOrder[] {
    const sql = includeDisabled
      ? 'SELECT * FROM standing_orders ORDER BY updated_at DESC, id ASC LIMIT 200'
      : 'SELECT * FROM standing_orders WHERE enabled = 1 ORDER BY updated_at DESC, id ASC LIMIT 200';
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

  function renderStandingOrdersSection(): string | undefined {
    const active = listStandingOrders(false);
    if (active.length === 0) return undefined;
    const lines = ['Active standing orders from the owner (follow continuously within their scope):'];
    let length = lines[0]!.length;
    for (const order of active) {
      const scopePart = order.scope ? ` [${order.scope}]` : '';
      const boundaryPart = order.boundaries ? ` (Boundaries: ${order.boundaries})` : '';
      const line = `- ${order.title}${scopePart}: ${order.instructions}${boundaryPart}`;
      if (length + line.length + 1 > MAX_STANDING_ORDERS_PROMPT_CHARS) break;
      lines.push(line);
      length += line.length + 1;
    }
    return lines.join('\n');
  }

  return {
    db,
    getRecord,
    listAutomations,
    createAutomation,
    updateAutomation,
    deleteAutomation,
    dueAutomations,
    updateSchedulePointers,
    createRun,
    finishRun,
    listRuns,
    recoverInterruptedRuns,
    listStandingOrders,
    upsertStandingOrder,
    deleteStandingOrder,
    renderStandingOrdersSection,
    close() {
      db.close();
    },
  };
}

export type AutomationsStore = Awaited<ReturnType<typeof openAutomationsStore>>;
