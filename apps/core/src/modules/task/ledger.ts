import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentStatus } from '@wivyn/protocol';
import { renderSubagentReportMessage } from './helpers.js';
import {
  type ChildIdentity,
  type DbRow,
  ensureSubagentsColumns,
  type IdleSubagentStatus,
  type InsertPendingAgentInput,
  migrateLegacyBackgroundTasks,
  reportRequestIdFor,
  SUBAGENTS_SCHEMA,
  type SubagentRecord,
  type TaskBriefingOptions,
  toAgentStatus,
  toRecord,
  type WorkspaceReport,
} from './ledger-schema.js';
import { createLedgerAuxiliaryStores } from './ledger-stores.js';

export {
  type ChildIdentity,
  type IdleSubagentStatus,
  type InsertPendingAgentInput,
  reportRequestIdFor,
  type StagedBranchRecord,
  type StagedBranchStatus,
  SUBAGENTS_SCHEMA,
  type SubagentLedgerStatus,
  type SubagentMergeEventRecord,
  type SubagentRecord,
  type SubagentReportOutboxRecord,
  type SubagentSubmissionKind,
  type SubagentSubmissionRecord,
  type SubagentSubmissionStatus,
  type TaskBriefingOptions,
  type TaskOrigin,
  toAgentStatus,
  type WorkspaceReport,
} from './ledger-schema.js';

export async function openTasksLedger(directory: string, now: () => number) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'tasks.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(SUBAGENTS_SCHEMA);
  ensureSubagentsColumns(db);
  migrateLegacyBackgroundTasks(db, now);
  db.exec("UPDATE subagents SET status='shutdown' WHERE initialized=0 AND status='errored' AND child_native_id IS NULL");

  let closed = false;

  function inTransaction<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function get(id: string): SubagentRecord | undefined {
    const row = db.prepare('SELECT * FROM subagents WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  const { reserveTurn, ...aux } = createLedgerAuxiliaryStores(db, now, inTransaction, get);

  function getByReportRequestId(reportRequestId: string): SubagentRecord | undefined {
    const direct = db
      .prepare('SELECT * FROM subagents WHERE report_request_id = ?')
      .get(reportRequestId) as DbRow | undefined;
    if (direct) return toRecord(direct);
    const linked = db
      .prepare('SELECT agent_id FROM subagent_reports WHERE report_request_id = ?')
      .get(reportRequestId) as { agent_id?: string } | undefined;
    if (linked?.agent_id) return get(linked.agent_id);
    const outbox = db
      .prepare('SELECT agent_id FROM subagent_report_outbox WHERE report_request_id = ?')
      .get(reportRequestId) as { agent_id?: string } | undefined;
    if (outbox?.agent_id) return get(outbox.agent_id);
    return undefined;
  }

  function countOpenByOwner(ownerConversationId: string): number {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS count FROM subagents WHERE owner_conversation_id = ? AND (status != 'shutdown' OR cleanup_pending = 1)",
      )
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
    return inTransaction(() => {
      const inserted = db
        .prepare(
          `INSERT INTO subagents (
            id, owner_conversation_id, parent_request_id, outreach_origin,
            child_conversation_id, child_native_id, child_request_id,
            role, nickname, description, prompt, mode, model_id, thinking_level,
            workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
            status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json,
            turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id, initialized,
            created_at, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_init', NULL, NULL, NULL, NULL, NULL, 1, ?, NULL, 0, NULL, 0, ?, NULL, NULL)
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
          input.workspaceHandle ?? null,
          input.workspaceMountPath ?? null,
          input.workspaceHomeDir ?? null,
          reportRequestId,
          ts,
        );
      if (Number(inserted.changes) > 0) {
        db.prepare(
          `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
           VALUES (?, ?, ?, 1, NULL)
           ON CONFLICT(report_request_id) DO NOTHING`,
        ).run(reportRequestId, input.id, input.ownerConversationId);
        db.prepare(
          `INSERT INTO subagent_submissions (
            agent_id, submission_id, parent_request_id, message, kind, status,
            turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
          ) VALUES (?, ?, ?, ?, 'initial', 'submitting', 1, 0, NULL, NULL, ?, NULL, NULL)
          ON CONFLICT(agent_id, submission_id) DO NOTHING`,
        ).run(input.id, input.childRequestId, input.parentRequestId ?? null, input.prompt, ts);
      }
      return toRecord(db.prepare('SELECT * FROM subagents WHERE id = ?').get(input.id) as DbRow);
    });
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
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE ${whereClause}
         ORDER BY COALESCE(ended_at, started_at, created_at) ${order}, id ASC
         LIMIT ?`,
      )
      .all(...params) as DbRow[];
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

  function listOpenByOwner(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number } {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const whereClause = `owner_conversation_id = ? AND (status != 'shutdown' OR cleanup_pending = 1)`;
    const countRow = db
      .prepare(`SELECT COUNT(*) AS count FROM subagents WHERE ${whereClause}`)
      .get(ownerConversationId) as { count: number } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE ${whereClause}
         ORDER BY
           CASE
             WHEN status IN ('pending_init', 'running', 'interrupted') THEN 0
             WHEN reported_at IS NULL THEN 1
             ELSE 2
           END ASC,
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

  function listAgentsWithPendingWork(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT DISTINCT s.* FROM subagents s
         LEFT JOIN subagent_submissions sub
           ON sub.agent_id = s.id AND sub.status IN ('queued', 'submitting', 'active')
         WHERE s.status != 'shutdown'
           AND (
             s.status IN ('pending_init', 'running')
             OR s.redirect_submission_id IS NOT NULL
             OR sub.seq IS NOT NULL
           )
         ORDER BY s.created_at ASC, s.rowid ASC`,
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
    extra?: {
      workspaceHandle?: string | null;
      workspaceMountPath?: string | null;
      workspaceHomeDir?: string | null;
    },
  ): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET workspace_project_cwd = ?,
             workspace_branch = ?,
             workspace_handle = COALESCE(?, workspace_handle),
             workspace_mount_path = COALESCE(?, workspace_mount_path),
             workspace_home_dir = COALESCE(?, workspace_home_dir)
         WHERE id = ?`,
      )
      .run(
        workspaceProjectCwd,
        workspaceBranch,
        extra?.workspaceHandle ?? null,
        extra?.workspaceMountPath ?? null,
        extra?.workspaceHomeDir ?? null,
        id,
      );
    return Number(result.changes) > 0;
  }

  function clearWorkspaceRuntime(id: string): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET workspace_branch = NULL,
             workspace_handle = NULL,
             workspace_mount_path = NULL,
             workspace_home_dir = NULL
         WHERE id = ?`,
      )
      .run(id);
    return Number(result.changes) > 0;
  }

  function markRunning(id: string, child?: ChildIdentity): boolean {
    const ts = now();
    return inTransaction(() => {
      const current = get(id);
      if (!current || current.status !== 'pending_init') return false;
      const result = child
        ? db
            .prepare(
              `UPDATE subagents
               SET status = 'running', initialized = 1, child_conversation_id = ?, child_native_id = ?,
                   started_at = COALESCE(started_at, ?)
               WHERE id = ? AND status = 'pending_init'`,
            )
            .run(child.childConversationId, child.childNativeId, ts, id)
        : db
            .prepare(
              `UPDATE subagents
               SET status = 'running', initialized = 1, started_at = COALESCE(started_at, ?)
               WHERE id = ? AND status = 'pending_init'`,
            )
            .run(ts, id);
      if (Number(result.changes) > 0) {
        db.prepare(
          `UPDATE subagent_submissions
           SET status = 'active', pi_submitted = 1, started_at = COALESCE(started_at, ?)
           WHERE agent_id = ? AND submission_id = ?`,
        ).run(ts, id, current.childRequestId);
        return true;
      }
      return false;
    });
  }

  function failInit(id: string, error: string, pending = false): boolean {
    const ts = now();
    return inTransaction(() => {
      const current = get(id);
      if (!current || current.initialized) return false;
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'shutdown', last_idle_status = 'errored', error = ?,
               workspace_report_json = NULL, cleanup_pending = ?, ended_at = ?
           WHERE id = ? AND status = 'pending_init' AND initialized = 0`,
        )
        .run(error, Number(pending), ts, id);
      if (Number(result.changes) > 0) {
        db.prepare(
          `UPDATE subagent_submissions
           SET status = 'failed', error = ?, ended_at = ?
           WHERE agent_id = ? AND status IN ('queued', 'submitting', 'active')`,
        ).run(error, ts, id);
        return true;
      }
      return false;
    });
  }

  function startNewTurn(
    id: string,
    input: {
      childRequestId: string;
      prompt: string;
      parentRequestId?: string | null | undefined;
      allowFromRunning?: boolean;
    },
  ): SubagentRecord | undefined {
    return inTransaction(() => {
      const current = get(id);
      if (!current || current.status === 'shutdown') return undefined;
      if (!input.allowFromRunning && current.status === 'running') return undefined;
      const nextTurn = current.turnCount + 1;
      const nextReportId = reportRequestIdFor(id, nextTurn);
      const ts = now();
      const allowed = input.allowFromRunning
        ? "('pending_init', 'running', 'interrupted', 'completed', 'errored')"
        : "('pending_init', 'interrupted', 'completed', 'errored')";
      const nextParentReqId =
        input.parentRequestId !== undefined ? input.parentRequestId : current.parentRequestId;
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'running', initialized = 1, child_request_id = ?, parent_request_id = ?,
               prompt = ?, turn_count = ?, report_request_id = ?, reported_at = NULL,
               workspace_report_json = NULL, ended_at = NULL, error = NULL,
               redirect_submission_id = NULL, started_at = COALESCE(started_at, ?)
           WHERE id = ? AND status IN ${allowed}`,
        )
        .run(input.childRequestId, nextParentReqId, input.prompt, nextTurn, nextReportId, ts, id);
      if (Number(result.changes) === 0) return undefined;
      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, ?, NULL) ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(nextReportId, id, current.ownerConversationId, nextTurn);
      db.prepare(
        `INSERT INTO subagent_submissions (
          agent_id, submission_id, parent_request_id, message, kind, status,
          turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, 'follow_up', 'active', ?, 1, NULL, NULL, ?, ?, NULL)
        ON CONFLICT(agent_id, submission_id) DO UPDATE SET
          status = 'active', turn_number = excluded.turn_number, pi_submitted = 1,
          started_at = COALESCE(subagent_submissions.started_at, excluded.started_at)`,
      ).run(id, input.childRequestId, nextParentReqId, input.prompt, nextTurn, ts, ts);
      return get(id);
    });
  }

  function markInterrupted(id: string): boolean {
    const ts = now();
    return inTransaction(() => {
      const current = get(id);
      if (!current || (current.status !== 'pending_init' && current.status !== 'running')) return false;
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'interrupted', last_idle_status = 'interrupted',
               workspace_report_json = NULL, ended_at = ?
           WHERE id = ? AND status IN ('pending_init', 'running')`,
        )
        .run(ts, id);
      if (Number(result.changes) > 0) {
        db.prepare(
          `UPDATE subagent_submissions
           SET status = 'aborted', ended_at = COALESCE(ended_at, ?)
           WHERE agent_id = ? AND submission_id = ? AND status IN ('submitting', 'active')`,
        ).run(ts, id, current.childRequestId);
        return true;
      }
      return false;
    });
  }

  function completeTurnAndEnqueueReport(params: {
    agentId: string;
    submissionId: string;
    turnNumber: number;
    lastAgentMessage: string;
    resultSummary: string;
    workspaceReport?: WorkspaceReport | null;
    renderedReport: string;
    keepRunning?: boolean;
  }): boolean {
    const ts = now();
    const reportJson = params.workspaceReport ? JSON.stringify(params.workspaceReport) : null;
    return inTransaction(() => {
      const current = get(params.agentId);
      if (!current || current.status === 'shutdown') return false;
      if (current.status !== 'pending_init' && current.status !== 'running') return false;
      if (current.turnCount !== params.turnNumber) return false;

      const reportRequestId = reportRequestIdFor(params.agentId, params.turnNumber);
      db.prepare(
        `UPDATE subagent_submissions
         SET status = 'completed', workspace_report_json = ?, ended_at = ?
         WHERE agent_id = ? AND submission_id = ?`,
      ).run(reportJson, ts, params.agentId, params.submissionId);
      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, ?, NULL) ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(reportRequestId, params.agentId, current.ownerConversationId, params.turnNumber);
      db.prepare(
        `INSERT INTO subagent_report_outbox (
          report_request_id, agent_id, owner_conversation_id, turn_number,
          status, role, description, rendered_message, created_at, reported_at, note
        ) VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(
        reportRequestId,
        params.agentId,
        current.ownerConversationId,
        params.turnNumber,
        current.role,
        current.description,
        params.renderedReport,
        ts,
      );

      if (params.keepRunning) {
        db.prepare(
          `UPDATE subagents
           SET last_agent_message = ?, result_summary = ?, workspace_report_json = ?, error = NULL
           WHERE id = ?`,
        ).run(params.lastAgentMessage, params.resultSummary, reportJson, params.agentId);
        const next = aux.listPendingQueuedSubmissions(params.agentId)[0];
        if (next) reserveTurn(params.agentId, next.submissionId);
      } else {
        db.prepare(
          `UPDATE subagents
           SET status = 'completed', last_idle_status = 'completed', last_agent_message = ?,
               result_summary = ?, workspace_report_json = ?, error = NULL, ended_at = ?, reported_at = NULL
           WHERE id = ? AND status IN ('pending_init', 'running')`,
        ).run(params.lastAgentMessage, params.resultSummary, reportJson, ts, params.agentId);
      }
      return true;
    });
  }

  function failTurnAndEnqueueReport(params: {
    agentId: string;
    submissionId?: string | null;
    turnNumber?: number;
    error: string;
    renderedReport: string;
    allowFromInterrupted?: boolean;
  }): boolean {
    const ts = now();
    return inTransaction(() => {
      const current = get(params.agentId);
      if (!current || current.status === 'shutdown') return false;
      const allowedStatus =
        current.status === 'pending_init' ||
        current.status === 'running' ||
        (Boolean(params.allowFromInterrupted) && current.status === 'interrupted');
      if (!allowedStatus) return false;
      if (params.turnNumber !== undefined && current.turnCount !== params.turnNumber) return false;

      const turnNumber = params.turnNumber ?? current.turnCount;
      const reportRequestId = reportRequestIdFor(params.agentId, turnNumber);
      const subId = params.submissionId ?? current.childRequestId;
      const statusFilter = params.allowFromInterrupted
        ? "('pending_init', 'running', 'interrupted')"
        : "('pending_init', 'running')";

      db.prepare(
        `UPDATE subagents
         SET status = 'errored', last_idle_status = 'errored', error = ?,
             workspace_report_json = NULL, redirect_submission_id = NULL, ended_at = ?, reported_at = NULL
         WHERE id = ? AND status IN ${statusFilter}`,
      ).run(params.error, ts, params.agentId);
      db.prepare(
        `UPDATE subagent_submissions
         SET status = 'failed', error = ?, ended_at = COALESCE(ended_at, ?)
         WHERE agent_id = ? AND submission_id = ?`,
      ).run(params.error, ts, params.agentId, subId);
      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, ?, NULL) ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(reportRequestId, params.agentId, current.ownerConversationId, turnNumber);
      db.prepare(
        `INSERT INTO subagent_report_outbox (
          report_request_id, agent_id, owner_conversation_id, turn_number,
          status, role, description, rendered_message, created_at, reported_at, note
        ) VALUES (?, ?, ?, ?, 'errored', ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(
        reportRequestId,
        params.agentId,
        current.ownerConversationId,
        turnNumber,
        current.role,
        current.description,
        params.renderedReport,
        ts,
      );
      return true;
    });
  }

  function complete(
    id: string,
    summary: string,
    workspaceReport?: WorkspaceReport | null,
    lastAgentMessage?: string,
  ): boolean {
    const current = get(id);
    if (!current) return false;
    const message = lastAgentMessage ?? summary;
    const rendered = renderSubagentReportMessage({
      id: current.id,
      status: 'completed',
      role: current.role,
      nickname: current.nickname,
      description: current.description,
      answer: message,
      workspaceReport: workspaceReport ?? null,
    });
    return completeTurnAndEnqueueReport({
      agentId: id,
      submissionId: current.childRequestId,
      turnNumber: current.turnCount,
      lastAgentMessage: message,
      resultSummary: summary,
      workspaceReport: workspaceReport ?? null,
      renderedReport: rendered,
    });
  }

  function fail(id: string, error: string): boolean {
    const current = get(id);
    if (!current) return false;
    const rendered = renderSubagentReportMessage({
      id: current.id,
      status: 'errored',
      role: current.role,
      nickname: current.nickname,
      description: current.description,
      error,
    });
    return failTurnAndEnqueueReport({
      agentId: id,
      submissionId: current.childRequestId,
      turnNumber: current.turnCount,
      error,
      renderedReport: rendered,
    });
  }

  function shutdown(id: string, options?: { cleanupPending?: boolean }): boolean {
    const ts = now();
    return inTransaction(() => {
      const current = get(id);
      if (!current || current.status === 'shutdown') return false;
      const idleFallback: IdleSubagentStatus =
        current.status === 'completed'
          ? 'completed'
          : current.status === 'errored'
            ? 'errored'
            : 'interrupted';
      const cleanup =
        options?.cleanupPending ??
        (current.status === 'pending_init' ||
          current.status === 'running' ||
          Boolean(current.workspaceHandle) ||
          Boolean(current.workspaceBranch));
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'shutdown', last_idle_status = ?, ended_at = COALESCE(ended_at, ?),
               cleanup_pending = ?, redirect_submission_id = NULL
           WHERE id = ? AND status != 'shutdown'`,
        )
        .run(idleFallback, ts, cleanup ? 1 : 0, id);
      if (Number(result.changes) > 0) {
        db.prepare(
          `UPDATE subagent_submissions
           SET status = 'aborted', ended_at = COALESCE(ended_at, ?)
           WHERE agent_id = ? AND status IN ('queued', 'submitting', 'active')`,
        ).run(ts, id);
        return true;
      }
      return false;
    });
  }

  function reopen(id: string): SubagentRecord | undefined {
    const current = get(id);
    if (!current || current.status !== 'shutdown') return current;
    if (current.cleanupPending || !current.initialized) return undefined;
    const restored: IdleSubagentStatus = current.lastIdleStatus ?? 'interrupted';
    const result = db
      .prepare(
        `UPDATE subagents SET status = ?
         WHERE id = ? AND status = 'shutdown' AND cleanup_pending = 0`,
      )
      .run(restored, id);
    return Number(result.changes) > 0 ? get(id) : undefined;
  }

  function markReported(id: string, options?: { note?: string }): boolean {
    const current = get(id);
    if (!current) return false;
    const ts = now();
    return inTransaction(() => {
      const result =
        options?.note !== undefined
          ? db
              .prepare(
                `UPDATE subagents SET reported_at = ?, error = COALESCE(error, ?)
                 WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL`,
              )
              .run(ts, options.note, id)
          : db
              .prepare(
                `UPDATE subagents SET reported_at = ?
                 WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL`,
              )
              .run(ts, id);
      if (Number(result.changes) > 0) {
        db.prepare(
          'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE report_request_id = ?',
        ).run(ts, current.reportRequestId);
        db.prepare(
          `UPDATE subagent_report_outbox
           SET reported_at = COALESCE(reported_at, ?), note = COALESCE(?, note)
           WHERE report_request_id = ?`,
        ).run(ts, options?.note ?? null, current.reportRequestId);
        return true;
      }
      return false;
    });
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
    listOpenByOwner,
    listTasksForBriefing,
    listUnsettled,
    listAgentsWithPendingWork,
    listUnreported,
    listReportableTerminal,
    listCleanupPending,
    setChild,
    setWorkspace,
    clearWorkspaceRuntime,
    markRunning,
    failInit,
    startNewTurn,
    markInterrupted,
    completeTurnAndEnqueueReport,
    failTurnAndEnqueueReport,
    complete,
    fail,
    shutdown,
    reopen,
    markReported,
    setCleanupPending,
    clearCleanupPending,
    ...aux,
    storageMigrated: () => Number(db.prepare('PRAGMA user_version').get()?.user_version) >= 2,
    finishStorageMigration: () => db.exec('PRAGMA user_version = 2'),
    childIds: () => db.prepare('SELECT DISTINCT child_native_id FROM subagents WHERE child_native_id IS NOT NULL').all().map(row => Number(row.child_native_id)),
    persistedLeases: () => (db.prepare('SELECT * FROM subagents WHERE workspace_handle IS NOT NULL OR ' +
      'workspace_branch IS NOT NULL OR workspace_mount_path IS NOT NULL OR workspace_home_dir IS NOT NULL').all() as DbRow[]).map(toRecord),
    close,
  };
}

export type TasksLedger = Awaited<ReturnType<typeof openTasksLedger>>;

/** Strip staged-branch metadata once the branch is no longer in `staged` status. */
export function withoutConsumedStagedBranch(
  ledger: Pick<TasksLedger, 'getStagedBranch'> | undefined,
  row: SubagentRecord,
): SubagentRecord {
  const branch = row.workspaceReport?.stagedBranch;
  return branch && ledger?.getStagedBranch(branch)?.status !== 'staged'
    ? { ...row, workspaceReport: null }
    : row;
}

/** Convert a ledger row to model-visible `AgentStatus`, hiding consumed staged branches. */
export function toVisibleAgentStatus(
  ledger: Pick<TasksLedger, 'getStagedBranch'> | undefined,
  row: SubagentRecord,
): AgentStatus {
  return toAgentStatus(withoutConsumedStagedBranch(ledger, row));
}
