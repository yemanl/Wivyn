import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TaskKind } from '@wivyn/protocol';

const REPORT_REQUEST_NAMESPACE = Buffer.from('6b2f9e184c3d4f7a9a1e2c5b8d0f3a41', 'hex');

export const BACKGROUND_TASKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS background_tasks (
  id TEXT PRIMARY KEY,
  owner_conversation_id TEXT NOT NULL,
  parent_request_id TEXT,
  outreach_origin TEXT NOT NULL DEFAULT 'unknown',
  child_conversation_id TEXT,
  child_native_id INTEGER,
  child_request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('explore', 'general')),
  description TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'finished', 'failed', 'stopped')),
  result_summary TEXT,
  error TEXT,
  report_request_id TEXT NOT NULL UNIQUE,
  reported_at INTEGER,
  cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
);

CREATE INDEX IF NOT EXISTS background_tasks_by_owner
  ON background_tasks(owner_conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS background_tasks_by_status_reported
  ON background_tasks(status, reported_at);

CREATE INDEX IF NOT EXISTS background_tasks_cleanup_pending
  ON background_tasks(cleanup_pending) WHERE cleanup_pending = 1;
`;

export type TaskBriefingOptions = {
    sinceMs?: number;
    afterId?: string;
    includeActive?: boolean;
    onlyActive?: boolean;
    order?: 'asc' | 'desc';
    limit?: number;
  };

export type TaskOrigin = 'owner' | 'unknown' | `routine:${string}`;

export type BackgroundTaskStatus = 'queued' | 'running' | 'finished' | 'failed' | 'stopped';

export type BackgroundTaskRecord = {
  id: string;
  ownerConversationId: string;
  outreachOrigin: TaskOrigin;
  parentRequestId: string | null;
  childConversationId: string | null;
  childNativeId: number | null;
  childRequestId: string;
  kind: TaskKind;
  description: string;
  prompt: string;
  status: BackgroundTaskStatus;
  resultSummary: string | null;
  error: string | null;
  reportRequestId: string;
  reportedAt: number | null;
  cleanupPending: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type InsertQueuedTaskInput = {
  id: string;
  ownerConversationId: string;
  outreachOrigin?: TaskOrigin;
  parentRequestId?: string | null | undefined;
  childConversationId?: string | null | undefined;
  childNativeId?: number | null | undefined;
  childRequestId: string;
  kind: TaskKind;
  description: string;
  prompt: string;
  reportRequestId?: string | undefined;
};

export type ChildIdentity = {
  childConversationId: string;
  childNativeId: number;
};

type DbRow = Record<string, string | number | null>;

const optStr = (value: string | number | null | undefined): string | null =>
  value === null || value === undefined ? null : String(value);
const optNum = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/** Derive a deterministic RFC 4122 UUIDv5 report request ID from a background task ID. */
export function reportRequestIdFor(taskId: string): string {
  const hash = createHash('sha1').update(REPORT_REQUEST_NAMESPACE).update(taskId, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function toRecord(row: DbRow): BackgroundTaskRecord {
  return {
    id: String(row.id),
    ownerConversationId: String(row.owner_conversation_id),
    outreachOrigin: row.outreach_origin as TaskOrigin,
    parentRequestId: optStr(row.parent_request_id),
    childConversationId: optStr(row.child_conversation_id),
    childNativeId: optNum(row.child_native_id),
    childRequestId: String(row.child_request_id),
    kind: row.kind as TaskKind,
    description: String(row.description),
    prompt: String(row.prompt),
    status: row.status as BackgroundTaskStatus,
    resultSummary: optStr(row.result_summary),
    error: optStr(row.error),
    reportRequestId: String(row.report_request_id),
    reportedAt: optNum(row.reported_at),
    cleanupPending: Number(row.cleanup_pending) !== 0,
    createdAt: Number(row.created_at),
    startedAt: optNum(row.started_at),
    endedAt: optNum(row.ended_at),
  };
}

export async function openTasksLedger(directory: string, now: () => number) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'tasks.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(BACKGROUND_TASKS_SCHEMA);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('background_tasks') WHERE name='outreach_origin'").get()) {
    db.exec("ALTER TABLE background_tasks ADD COLUMN outreach_origin TEXT NOT NULL DEFAULT 'unknown'");
  }

  let closed = false;

  function get(id: string): BackgroundTaskRecord | undefined {
    const row = db.prepare('SELECT * FROM background_tasks WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function getByReportRequestId(reportRequestId: string): BackgroundTaskRecord | undefined {
    const row = db
      .prepare('SELECT * FROM background_tasks WHERE report_request_id = ?')
      .get(reportRequestId) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function insertQueued(input: InsertQueuedTaskInput): BackgroundTaskRecord {
    const ts = now();
    const reportRequestId = input.reportRequestId ?? reportRequestIdFor(input.id);
    db.prepare(
      `INSERT INTO background_tasks (
        id, owner_conversation_id, parent_request_id, outreach_origin, child_conversation_id, child_native_id,
        child_request_id, kind, description, prompt, status, result_summary, error,
        report_request_id, reported_at, cleanup_pending, created_at, started_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, NULL, ?, NULL, 0, ?, NULL, NULL)
      ON CONFLICT(id) DO NOTHING`,
    ).run(
      input.id,
      input.ownerConversationId,
      input.parentRequestId ?? null,
      input.outreachOrigin ?? 'unknown',
      input.childConversationId ?? null,
      input.childNativeId ?? null,
      input.childRequestId,
      input.kind,
      input.description,
      input.prompt,
      reportRequestId,
      ts,
    );
    return toRecord(db.prepare('SELECT * FROM background_tasks WHERE id = ?').get(input.id) as DbRow);
  }

  function listTasksForBriefing(options?: TaskBriefingOptions): BackgroundTaskRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const asc = options?.order === 'asc';
    const sinceMs = options?.sinceMs ?? (asc ? -1 : Number.MAX_SAFE_INTEGER);
    const compare = asc ? '>' : '<';
    const afterId = options?.afterId ?? '';
    const order = options?.order === 'asc' ? 'ASC' : 'DESC';
    const includeActive = options?.includeActive ?? true;
    const tsCond =
      options?.afterId !== undefined
        ? `(COALESCE(ended_at, started_at, created_at) ${compare} ? OR (COALESCE(ended_at, started_at, created_at) = ? AND id > ?))`
        : `COALESCE(ended_at, started_at, created_at) ${compare} ?`;
    const params: Array<string | number> =
      options?.afterId !== undefined ? [sinceMs, sinceMs, afterId] : [sinceMs];
    const whereClause = options?.onlyActive
      ? `${tsCond} AND status IN ('queued', 'running')`
      : includeActive
      ? tsCond
      : `${tsCond} AND status NOT IN ('queued', 'running')`;
    params.push(limit);
    const sql = `SELECT * FROM background_tasks
       WHERE ${whereClause}
       ORDER BY COALESCE(ended_at, started_at, created_at) ${order}, id ASC
       LIMIT ?`;
    const rows = db.prepare(sql).all(...params) as DbRow[];
    return rows.map(toRecord);
  }

  function listByOwner(ownerConversationId: string, options?: { limit?: number }): BackgroundTaskRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE owner_conversation_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return rows.map(toRecord);
  }

  function listActiveFirstByOwner(
    ownerConversationId: string,
    options?: { limit?: number },
  ): BackgroundTaskRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    // Prioritize active (queued/running) and unreported (finished/failed with reported_at IS NULL)
    // tasks ahead of settled history so `task({ action: "list" })` always exposes recoverable active
    // work even when >100 newer settled tasks exist.
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE owner_conversation_id = ?
         ORDER BY
           CASE
             WHEN status IN ('queued', 'running') THEN 0
             WHEN status IN ('finished', 'failed') AND reported_at IS NULL THEN 1
             ELSE 2
           END ASC,
           created_at DESC,
           rowid DESC
         LIMIT ?`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return rows.map(toRecord);
  }

  function listActiveOrUnreportedByOwner(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: BackgroundTaskRecord[]; readonly total: number } {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const whereClause = `owner_conversation_id = ?
      AND (
        status IN ('queued', 'running')
        OR (status IN ('finished', 'failed') AND reported_at IS NULL)
      )`;
    const countRow = db
      .prepare(`SELECT COUNT(*) AS count FROM background_tasks WHERE ${whereClause}`)
      .get(ownerConversationId) as { count: number } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE ${whereClause}
         ORDER BY
           CASE WHEN status IN ('queued', 'running') THEN 0 ELSE 1 END ASC,
           created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return { tasks: rows.map(toRecord), total };
  }

  function listUnsettled(): BackgroundTaskRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE status IN ('queued', 'running')
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listUnreported(): BackgroundTaskRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE status IN ('finished', 'failed') AND reported_at IS NULL
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listReportableTerminal(): BackgroundTaskRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE status IN ('finished', 'failed')
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listCleanupPending(): BackgroundTaskRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM background_tasks
         WHERE cleanup_pending = 1
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function setChild(id: string, childConversationId: string, childNativeId: number): boolean {
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET child_conversation_id = ?, child_native_id = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(childConversationId, childNativeId, id);
    return Number(result.changes) > 0;
  }

  function markRunning(id: string, child?: ChildIdentity): boolean {
    const ts = now();
    const result = child
      ? db
          .prepare(
            `UPDATE background_tasks
             SET status = 'running',
                 child_conversation_id = ?,
                 child_native_id = ?,
                 started_at = COALESCE(started_at, ?)
             WHERE id = ? AND status = 'queued'`,
          )
          .run(child.childConversationId, child.childNativeId, ts, id)
      : db
          .prepare(
            `UPDATE background_tasks
             SET status = 'running',
                 started_at = COALESCE(started_at, ?)
             WHERE id = ? AND status = 'queued'`,
          )
          .run(ts, id);
    return Number(result.changes) > 0;
  }

  function finish(id: string, summary: string): boolean {
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET status = 'finished',
             result_summary = ?,
             error = NULL,
             ended_at = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(summary, now(), id);
    return Number(result.changes) > 0;
  }

  function fail(id: string, error: string): boolean {
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET status = 'failed',
             error = ?,
             ended_at = ?
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(error, now(), id);
    return Number(result.changes) > 0;
  }

  function stop(id: string): boolean {
    const ts = now();
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET status = 'stopped',
             ended_at = ?,
             reported_at = ?,
             cleanup_pending = 1
         WHERE id = ? AND status IN ('queued', 'running')`,
      )
      .run(ts, ts, id);
    return Number(result.changes) > 0;
  }

  function markReported(id: string, options?: { note?: string }): boolean {
    const ts = now();
    const result =
      options?.note !== undefined
        ? db
            .prepare(
              `UPDATE background_tasks
               SET reported_at = ?, error = COALESCE(error, ?)
               WHERE id = ? AND status IN ('finished', 'failed') AND reported_at IS NULL`,
            )
            .run(ts, options.note, id)
        : db
            .prepare(
              `UPDATE background_tasks
               SET reported_at = ?
               WHERE id = ? AND status IN ('finished', 'failed') AND reported_at IS NULL`,
            )
            .run(ts, id);
    return Number(result.changes) > 0;
  }

  function setCleanupPending(id: string): boolean {
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET cleanup_pending = 1
         WHERE id = ? AND cleanup_pending = 0`,
      )
      .run(id);
    return Number(result.changes) > 0;
  }

  function clearCleanupPending(id: string): boolean {
    const result = db
      .prepare(
        `UPDATE background_tasks
         SET cleanup_pending = 0
         WHERE id = ? AND cleanup_pending = 1`,
      )
      .run(id);
    return Number(result.changes) > 0;
  }

  function close(): void {
    if (closed) return;
    closed = true;
    db.close();
  }

  return {
    get,
    getByReportRequestId,
    insertQueued,
    listByOwner,
    listActiveFirstByOwner,
    listActiveOrUnreportedByOwner,
    listTasksForBriefing,
    listUnsettled,
    listUnreported,
    listReportableTerminal,
    listCleanupPending,
    setChild,
    markRunning,
    finish,
    fail,
    stop,
    markReported,
    setCleanupPending,
    clearCleanupPending,
    close,
  };
}

export type TasksLedger = Awaited<ReturnType<typeof openTasksLedger>>;
