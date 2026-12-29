import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentMode, AgentRole, AgentStatus, ThinkingLevel } from '@wivyn/protocol';

const REPORT_REQUEST_NAMESPACE = Buffer.from('6b2f9e184c3d4f7a9a1e2c5b8d0f3a41', 'hex');

export const SUBAGENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS subagents (
  id TEXT PRIMARY KEY,
  owner_conversation_id TEXT NOT NULL,
  parent_request_id TEXT,
  outreach_origin TEXT NOT NULL DEFAULT 'unknown',
  child_conversation_id TEXT,
  child_native_id INTEGER,
  child_request_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('default', 'explorer', 'worker')),
  nickname TEXT,
  description TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'apply' CHECK(mode IN ('apply', 'dry_run')),
  model_id TEXT,
  thinking_level TEXT,
  workspace_project_cwd TEXT,
  workspace_branch TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending_init', 'running', 'interrupted', 'completed', 'errored', 'shutdown')),
  last_idle_status TEXT CHECK(last_idle_status IN ('interrupted', 'completed', 'errored')),
  result_summary TEXT,
  error TEXT,
  workspace_report_json TEXT,
  turn_count INTEGER NOT NULL DEFAULT 1,
  report_request_id TEXT NOT NULL UNIQUE,
  reported_at INTEGER,
  cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS subagent_reports (
  report_request_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  owner_conversation_id TEXT NOT NULL,
  turn_number INTEGER NOT NULL,
  reported_at INTEGER
);

CREATE INDEX IF NOT EXISTS subagents_by_owner
  ON subagents(owner_conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS subagents_by_owner_status
  ON subagents(owner_conversation_id, status);

CREATE INDEX IF NOT EXISTS subagents_by_status_reported
  ON subagents(status, reported_at);

CREATE INDEX IF NOT EXISTS subagents_cleanup_pending
  ON subagents(cleanup_pending) WHERE cleanup_pending = 1;

CREATE INDEX IF NOT EXISTS subagent_reports_by_agent
  ON subagent_reports(agent_id);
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

export type SubagentLedgerStatus =
  | 'pending_init'
  | 'running'
  | 'interrupted'
  | 'completed'
  | 'errored'
  | 'shutdown';

export type IdleSubagentStatus = 'interrupted' | 'completed' | 'errored';

export type WorkspaceReport = {
  changedFiles?: string[];
  mergedFiles?: string[];
  conflictFiles?: string[];
  conflictDetails?: string[];
  stagedBranch?: string;
  stagedPreview?: string;
};

export type SubagentRecord = {
  id: string;
  ownerConversationId: string;
  outreachOrigin: TaskOrigin;
  parentRequestId: string | null;
  childConversationId: string | null;
  childNativeId: number | null;
  childRequestId: string;
  role: AgentRole;
  nickname: string | null;
  description: string;
  prompt: string;
  mode: AgentMode;
  modelId: string | null;
  thinkingLevel: ThinkingLevel | null;
  workspaceProjectCwd: string | null;
  workspaceBranch: string | null;
  status: SubagentLedgerStatus;
  lastIdleStatus: IdleSubagentStatus | null;
  resultSummary: string | null;
  error: string | null;
  workspaceReport: WorkspaceReport | null;
  turnCount: number;
  reportRequestId: string;
  reportedAt: number | null;
  cleanupPending: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type InsertPendingAgentInput = {
  id: string;
  ownerConversationId: string;
  outreachOrigin?: TaskOrigin;
  parentRequestId?: string | null | undefined;
  childConversationId?: string | null | undefined;
  childNativeId?: number | null | undefined;
  childRequestId: string;
  role: AgentRole;
  nickname?: string | null | undefined;
  description: string;
  prompt: string;
  mode?: AgentMode | undefined;
  modelId?: string | null | undefined;
  thinkingLevel?: ThinkingLevel | null | undefined;
  workspaceProjectCwd?: string | null | undefined;
  workspaceBranch?: string | null | undefined;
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

function parseWorkspaceReport(raw: string | null): WorkspaceReport | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as WorkspaceReport) : null;
  } catch {
    return null;
  }
}

/** Derive a deterministic RFC 4122 UUIDv5 report request ID from an agent ID (and optional turn number). */
export function reportRequestIdFor(agentId: string, turnNumber = 1): string {
  const key = turnNumber <= 1 ? agentId : `${agentId}:turn:${turnNumber}`;
  const hash = createHash('sha1').update(REPORT_REQUEST_NAMESPACE).update(key, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Convert a durable ledger row into Codex's tagged `AgentStatus`. */
export function toAgentStatus(row: SubagentRecord): AgentStatus {
  switch (row.status) {
    case 'pending_init':
      return { status: 'pending_init' };
    case 'running':
      return { status: 'running' };
    case 'interrupted':
      return { status: 'interrupted' };
    case 'completed': {
      const ws = row.workspaceReport;
      return {
        status: 'completed',
        last_agent_message: row.resultSummary ?? null,
        ...(ws?.changedFiles?.length ? { changedFiles: ws.changedFiles } : {}),
        ...(ws?.mergedFiles?.length ? { mergedFiles: ws.mergedFiles } : {}),
        ...(ws?.conflictFiles?.length ? { conflictFiles: ws.conflictFiles } : {}),
        ...(ws?.stagedBranch ? { stagedBranch: ws.stagedBranch } : {}),
      };
    }
    case 'errored':
      return {
        status: 'errored',
        message: row.error?.trim() || 'The subagent stopped without an answer.',
      };
    case 'shutdown':
      return { status: 'shutdown' };
  }
}

function toRecord(row: DbRow): SubagentRecord {
  return {
    id: String(row.id),
    ownerConversationId: String(row.owner_conversation_id),
    outreachOrigin: row.outreach_origin as TaskOrigin,
    parentRequestId: optStr(row.parent_request_id),
    childConversationId: optStr(row.child_conversation_id),
    childNativeId: optNum(row.child_native_id),
    childRequestId: String(row.child_request_id),
    role: row.role as AgentRole,
    nickname: optStr(row.nickname),
    description: String(row.description),
    prompt: String(row.prompt),
    mode: (optStr(row.mode) as AgentMode | null) ?? 'apply',
    modelId: optStr(row.model_id),
    thinkingLevel: optStr(row.thinking_level) as ThinkingLevel | null,
    workspaceProjectCwd: optStr(row.workspace_project_cwd),
    workspaceBranch: optStr(row.workspace_branch),
    status: row.status as SubagentLedgerStatus,
    lastIdleStatus: optStr(row.last_idle_status) as IdleSubagentStatus | null,
    resultSummary: optStr(row.result_summary),
    error: optStr(row.error),
    workspaceReport: parseWorkspaceReport(optStr(row.workspace_report_json)),
    turnCount: Number(row.turn_count ?? 1),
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
  db.exec(SUBAGENTS_SCHEMA);

  let closed = false;

  function get(id: string): SubagentRecord | undefined {
    const row = db.prepare('SELECT * FROM subagents WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function getByReportRequestId(reportRequestId: string): SubagentRecord | undefined {
    const direct = db
      .prepare('SELECT * FROM subagents WHERE report_request_id = ?')
      .get(reportRequestId) as DbRow | undefined;
    if (direct) return toRecord(direct);
    const linked = db
      .prepare('SELECT agent_id FROM subagent_reports WHERE report_request_id = ?')
      .get(reportRequestId) as { agent_id?: string } | undefined;
    if (!linked?.agent_id) return undefined;
    return get(linked.agent_id);
  }

  function countOpenByOwner(ownerConversationId: string): number {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM subagents WHERE owner_conversation_id = ? AND status != 'shutdown'")
      .get(ownerConversationId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  function usedNicknamesByOwner(ownerConversationId: string): string[] {
    const rows = db
      .prepare('SELECT nickname FROM subagents WHERE owner_conversation_id = ? AND nickname IS NOT NULL')
      .all(ownerConversationId) as Array<{ nickname: string }>;
    return rows.map(r => r.nickname);
  }

  function insertPending(input: InsertPendingAgentInput): SubagentRecord {
    const ts = now();
    const reportRequestId = input.reportRequestId ?? reportRequestIdFor(input.id, 1);
    const inserted = db
      .prepare(
        `INSERT INTO subagents (
          id, owner_conversation_id, parent_request_id, outreach_origin,
          child_conversation_id, child_native_id, child_request_id,
          role, nickname, description, prompt, mode, model_id, thinking_level,
          workspace_project_cwd, workspace_branch,
          status, last_idle_status, result_summary, error, workspace_report_json,
          turn_count, report_request_id, reported_at, cleanup_pending,
          created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_init', NULL, NULL, NULL, NULL, 1, ?, NULL, 0, ?, NULL, NULL)
        ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        input.id,
        input.ownerConversationId,
        input.parentRequestId ?? null,
        input.outreachOrigin ?? 'unknown',
        input.childConversationId ?? null,
        input.childNativeId ?? null,
        input.childRequestId,
        input.role,
        input.nickname ?? null,
        input.description,
        input.prompt,
        input.mode ?? 'apply',
        input.modelId ?? null,
        input.thinkingLevel ?? null,
        input.workspaceProjectCwd ?? null,
        input.workspaceBranch ?? null,
        reportRequestId,
        ts,
      );
    if (Number(inserted.changes) > 0) {
      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, 1, NULL)
         ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(reportRequestId, input.id, input.ownerConversationId);
    }
    return toRecord(db.prepare('SELECT * FROM subagents WHERE id = ?').get(input.id) as DbRow);
  }

  function listTasksForBriefing(options?: TaskBriefingOptions): SubagentRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const asc = options?.order === 'asc';
    const sinceMs = options?.sinceMs ?? (asc ? -1 : Number.MAX_SAFE_INTEGER);
    const compare = asc ? '>' : '<';
    const afterId = options?.afterId ?? '';
    const order = asc ? 'ASC' : 'DESC';
    const includeActive = options?.includeActive ?? true;
    const tsCond =
      options?.afterId !== undefined
        ? `(COALESCE(ended_at, started_at, created_at) ${compare} ? OR (COALESCE(ended_at, started_at, created_at) = ? AND id > ?))`
        : `COALESCE(ended_at, started_at, created_at) ${compare} ?`;
    const params: Array<string | number> =
      options?.afterId !== undefined ? [sinceMs, sinceMs, afterId] : [sinceMs];
    const whereClause = options?.onlyActive
      ? `${tsCond} AND status IN ('pending_init', 'running')`
      : includeActive
        ? tsCond
        : `${tsCond} AND status NOT IN ('pending_init', 'running')`;
    params.push(limit);
    const sql = `SELECT * FROM subagents
       WHERE ${whereClause}
       ORDER BY COALESCE(ended_at, started_at, created_at) ${order}, id ASC
       LIMIT ?`;
    const rows = db.prepare(sql).all(...params) as DbRow[];
    return rows.map(toRecord);
  }

  function listByOwner(ownerConversationId: string, options?: { limit?: number }): SubagentRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const rows = db
      .prepare(
        `SELECT * FROM subagents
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
  ): SubagentRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const rows = db
      .prepare(
        `WITH ranked AS (
           SELECT rowid AS sequence, *,
             CASE
               WHEN status IN ('pending_init', 'running', 'interrupted') THEN 0
               WHEN status IN ('completed', 'errored') AND reported_at IS NULL THEN 1
               ELSE 2
             END AS priority
           FROM subagents WHERE owner_conversation_id = ?
         )
         SELECT * FROM ranked ORDER BY priority, created_at DESC, sequence DESC
         LIMIT MAX(?, (SELECT COUNT(*) FROM ranked WHERE priority < 2))`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return rows.map(toRecord);
  }

  function listActiveOrUnreportedByOwner(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number } {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const whereClause = `owner_conversation_id = ?
      AND (
        status IN ('pending_init', 'running', 'interrupted')
        OR (status IN ('completed', 'errored') AND reported_at IS NULL)
      )`;
    const countRow = db
      .prepare(`SELECT COUNT(*) AS count FROM subagents WHERE ${whereClause}`)
      .get(ownerConversationId) as { count: number } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE ${whereClause}
         ORDER BY
           CASE WHEN status IN ('pending_init', 'running', 'interrupted') THEN 0 ELSE 1 END ASC,
           created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return { tasks: rows.map(toRecord), total };
  }

  function listUnsettled(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE status IN ('pending_init', 'running')
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listUnreported(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE status IN ('completed', 'errored') AND reported_at IS NULL
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listReportableTerminal(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE status IN ('completed', 'errored')
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listCleanupPending(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE cleanup_pending = 1
         ORDER BY ended_at ASC, created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function setChild(id: string, childConversationId: string, childNativeId: number): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET child_conversation_id = ?, child_native_id = ?
         WHERE id = ? AND status IN ('pending_init', 'running')`,
      )
      .run(childConversationId, childNativeId, id);
    return Number(result.changes) > 0;
  }

  function setWorkspace(
    id: string,
    workspaceProjectCwd: string | null,
    workspaceBranch: string | null,
  ): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET workspace_project_cwd = ?, workspace_branch = ?
         WHERE id = ?`,
      )
      .run(workspaceProjectCwd, workspaceBranch, id);
    return Number(result.changes) > 0;
  }

  function markRunning(id: string, child?: ChildIdentity): boolean {
    const ts = now();
    const result = child
      ? db
          .prepare(
            `UPDATE subagents
             SET status = 'running',
                 child_conversation_id = ?,
                 child_native_id = ?,
                 started_at = COALESCE(started_at, ?)
             WHERE id = ? AND status = 'pending_init'`,
          )
          .run(child.childConversationId, child.childNativeId, ts, id)
      : db
          .prepare(
            `UPDATE subagents
             SET status = 'running',
                 started_at = COALESCE(started_at, ?)
             WHERE id = ? AND status = 'pending_init'`,
          )
          .run(ts, id);
    return Number(result.changes) > 0;
  }

  /** Start a new turn (from `send_input` on idle, interrupted, or queued follow-up) and record a fresh report ID. */
  function startNewTurn(
    id: string,
    input: { childRequestId: string; prompt: string; allowFromRunning?: boolean },
  ): SubagentRecord | undefined {
    const current = get(id);
    if (!current || current.status === 'shutdown') return undefined;
    if (!input.allowFromRunning && current.status === 'running') return undefined;
    const nextTurn = current.turnCount + 1;
    const nextReportId = reportRequestIdFor(id, nextTurn);
    const ts = now();
    const allowed = input.allowFromRunning
      ? "('pending_init', 'running', 'interrupted', 'completed', 'errored')"
      : "('pending_init', 'interrupted', 'completed', 'errored')";
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = 'running',
             child_request_id = ?,
             prompt = ?,
             turn_count = ?,
             report_request_id = ?,
             reported_at = NULL,
             ended_at = NULL,
             error = NULL,
             started_at = COALESCE(started_at, ?)
         WHERE id = ? AND status IN ${allowed}`,
      )
      .run(input.childRequestId, input.prompt, nextTurn, nextReportId, ts, id);
    if (Number(result.changes) === 0) return undefined;
    db.prepare(
      `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
       VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(report_request_id) DO NOTHING`,
    ).run(nextReportId, id, current.ownerConversationId, nextTurn);
    return get(id);
  }

  function markInterrupted(id: string): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = 'interrupted',
             last_idle_status = 'interrupted',
             ended_at = ?
         WHERE id = ? AND status IN ('pending_init', 'running')`,
      )
      .run(now(), id);
    return Number(result.changes) > 0;
  }

  function complete(id: string, summary: string, workspaceReport?: WorkspaceReport | null): boolean {
    const reportJson = workspaceReport ? JSON.stringify(workspaceReport) : null;
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = 'completed',
             last_idle_status = 'completed',
             result_summary = ?,
             workspace_report_json = ?,
             error = NULL,
             ended_at = ?
         WHERE id = ? AND status IN ('pending_init', 'running')`,
      )
      .run(summary, reportJson, now(), id);
    return Number(result.changes) > 0;
  }

  function fail(id: string, error: string): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = 'errored',
             last_idle_status = 'errored',
             error = ?,
             ended_at = ?
         WHERE id = ? AND status IN ('pending_init', 'running')`,
      )
      .run(error, now(), id);
    return Number(result.changes) > 0;
  }

  function shutdown(id: string, options?: { cleanupPending?: boolean }): boolean {
    const current = get(id);
    if (!current || current.status === 'shutdown') return false;
    const ts = now();
    const idleFallback: IdleSubagentStatus =
      current.status === 'completed'
        ? 'completed'
        : current.status === 'errored'
          ? 'errored'
          : 'interrupted';
    const cleanup = options?.cleanupPending ?? (current.status === 'pending_init' || current.status === 'running');
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = 'shutdown',
             last_idle_status = ?,
             ended_at = COALESCE(ended_at, ?),
             reported_at = COALESCE(reported_at, ?),
             cleanup_pending = ?
         WHERE id = ? AND status != 'shutdown'`,
      )
      .run(idleFallback, ts, ts, cleanup ? 1 : 0, id);
    return Number(result.changes) > 0;
  }

  function reopen(id: string): SubagentRecord | undefined {
    const current = get(id);
    if (!current || current.status !== 'shutdown') return current;
    const restored: IdleSubagentStatus = current.lastIdleStatus ?? 'interrupted';
    const result = db
      .prepare(
        `UPDATE subagents
         SET status = ?,
             cleanup_pending = 0
         WHERE id = ? AND status = 'shutdown'`,
      )
      .run(restored, id);
    return Number(result.changes) > 0 ? get(id) : current;
  }

  function markReported(id: string, options?: { note?: string }): boolean {
    const current = get(id);
    if (!current) return false;
    const ts = now();
    const result =
      options?.note !== undefined
        ? db
            .prepare(
              `UPDATE subagents
               SET reported_at = ?, error = COALESCE(error, ?)
               WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL`,
            )
            .run(ts, options.note, id)
        : db
            .prepare(
              `UPDATE subagents
               SET reported_at = ?
               WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL`,
            )
            .run(ts, id);
    if (Number(result.changes) > 0) {
      db.prepare('UPDATE subagent_reports SET reported_at = ? WHERE report_request_id = ?').run(
        ts,
        current.reportRequestId,
      );
      return true;
    }
    return false;
  }

  function setCleanupPending(id: string): boolean {
    const result = db
      .prepare('UPDATE subagents SET cleanup_pending = 1 WHERE id = ? AND cleanup_pending = 0')
      .run(id);
    return Number(result.changes) > 0;
  }

  function clearCleanupPending(id: string): boolean {
    const result = db
      .prepare('UPDATE subagents SET cleanup_pending = 0 WHERE id = ? AND cleanup_pending = 1')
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
    countOpenByOwner,
    usedNicknamesByOwner,
    insertPending,
    listByOwner,
    listActiveFirstByOwner,
    listActiveOrUnreportedByOwner,
    listTasksForBriefing,
    listUnsettled,
    listUnreported,
    listReportableTerminal,
    listCleanupPending,
    setChild,
    setWorkspace,
    markRunning,
    startNewTurn,
    markInterrupted,
    complete,
    fail,
    shutdown,
    reopen,
    markReported,
    setCleanupPending,
    clearCleanupPending,
    close,
  };
}

export type TasksLedger = Awaited<ReturnType<typeof openTasksLedger>>;
