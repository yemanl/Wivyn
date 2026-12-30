import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentStatus } from '@wivyn/protocol';
import { createMailboxAndEvidenceStore } from './ledger-mailbox.js';
import {
  type ChildIdentity,
  type DbRow,
  type IdleSubagentStatus,
  type InsertPendingAgentInput,
  migrateV1SchemaIfNeeded,
  reportRequestIdFor,
  SUBAGENTS_V2_INDEXES,
  SUBAGENTS_V2_SCHEMA,
  type SubagentRecord,
  type TaskBriefingOptions,
  toAgentStatus,
  toRecord,
  type WorkspaceReport,
} from './ledger-schema.js';
import { createLedgerAuxiliaryStores } from './ledger-stores.js';
import { matchesPathPrefix, ROOT_AGENT_PATH } from './paths.js';

export {
  type ChildIdentity,
  deterministicUuidV5,
  type IdleSubagentStatus,
  type InsertPendingAgentInput,
  type MailboxMessageKind,
  type MailboxMessageRecord,
  reportRequestIdFor,
  type StagedBranchRecord,
  type StagedBranchStatus,
  type StagedBranchSummary,
  SUBAGENTS_V2_SCHEMA,
  type SubagentFileChangeRecord,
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
export type { EnqueueMailboxInput, RecordFileChangeInput } from './ledger-mailbox.js';

export async function openTasksLedger(directory: string, now: () => number) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'tasks.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  migrateV1SchemaIfNeeded(db, now);
  db.exec(SUBAGENTS_V2_SCHEMA);
  db.exec(SUBAGENTS_V2_INDEXES);
  db.exec(
    "UPDATE subagents SET status='shutdown' WHERE initialized=0 AND status='errored' AND child_native_id IS NULL",
  );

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

  function getByPath(treeId: string, agentPath: string): SubagentRecord | undefined {
    const row = db
      .prepare('SELECT * FROM subagents WHERE tree_id = ? AND agent_path = ? AND retired = 0')
      .get(treeId, agentPath) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  function getByChildNativeId(childNativeId: number): SubagentRecord | undefined {
    const row = db
      .prepare('SELECT * FROM subagents WHERE child_native_id = ? AND retired = 0 LIMIT 1')
      .get(childNativeId) as DbRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  const { reserveTurn, ...aux } = createLedgerAuxiliaryStores(db, now, inTransaction, get);
  const mailbox = createMailboxAndEvidenceStore(db, now, inTransaction);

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
    const mail = db
      .prepare('SELECT sender_agent_id FROM subagent_mailbox WHERE submission_id = ? LIMIT 1')
      .get(reportRequestId) as { sender_agent_id?: string } | undefined;
    if (mail?.sender_agent_id) return get(mail.sender_agent_id);
    return undefined;
  }

  /** Tree-scoped count of active (`pending_init` / `running`) non-retired subagents (idle children do not count). */
  function countActiveByTree(treeId: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count FROM subagents
         WHERE tree_id = ? AND retired = 0 AND status IN ('pending_init', 'running')`,
      )
      .get(treeId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  function insertPending(input: InsertPendingAgentInput): SubagentRecord {
    const ts = now();
    const treeId = input.treeId ?? input.ownerConversationId;
    const parentAgentPath = input.parentAgentPath ?? ROOT_AGENT_PATH;
    const reportRequestId = input.reportRequestId ?? reportRequestIdFor(input.id, 1);
    return inTransaction(() => {
      const inserted = db
        .prepare(
          `INSERT INTO subagents (
            id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
            parent_planning, workspace_mode, delegated_task, delegated_request_id,
            parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
            description, prompt, model_id, reasoning_effort,
            workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
            status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json, staged_branch,
            turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id,
            initialized, retired, created_at, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_init', NULL, NULL, NULL, NULL, NULL, NULL, 1, ?, NULL, 0, NULL, 0, 0, ?, NULL, NULL)
          ON CONFLICT(id) DO NOTHING`,
        )
        .run(
          input.id,
          treeId,
          input.ownerConversationId,
          input.agentPath,
          parentAgentPath,
          input.taskName,
          input.parentPlanning ? 1 : 0,
          input.workspaceMode,
          input.delegatedTask,
          input.delegatedRequestId,
          input.parentRequestId ?? null,
          input.outreachOrigin ?? 'unknown',
          input.childConversationId ?? null,
          input.childNativeId ?? null,
          input.childRequestId,
          input.description,
          input.prompt,
          input.modelId ?? null,
          input.reasoningEffort ?? null,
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

  function listByTree(
    treeId: string,
    options?: { readonly pathPrefix?: string | undefined; readonly limit?: number | undefined },
  ): SubagentRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500);
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE tree_id = ? AND retired = 0
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(treeId, limit) as DbRow[];
    const records = rows.map(toRecord);
    if (!options?.pathPrefix || options.pathPrefix === ROOT_AGENT_PATH) return records;
    return records.filter(row => matchesPathPrefix(row.agentPath, options.pathPrefix!));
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
      ? `retired = 0 AND ${tsCond} AND status IN ('pending_init', 'running')`
      : includeActive
        ? `retired = 0 AND ${tsCond}`
        : `retired = 0 AND ${tsCond} AND status NOT IN ('pending_init', 'running')`;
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
         WHERE owner_conversation_id = ? AND retired = 0
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(ownerConversationId, limit) as DbRow[];
    return rows.map(toRecord);
  }

  function listActiveOrUnreportedByOwner(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number } {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const whereClause = `owner_conversation_id = ? AND retired = 0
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
    const whereClause = `owner_conversation_id = ? AND retired = 0 AND (status != 'shutdown' OR cleanup_pending = 1)`;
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

  function listAgentsWithPendingWork(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT DISTINCT s.* FROM subagents s
         LEFT JOIN subagent_submissions sub
           ON sub.agent_id = s.id AND sub.status IN ('queued', 'submitting', 'active')
         WHERE s.retired = 0 AND s.status != 'shutdown'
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
               workspace_report_json = NULL, staged_branch = NULL,
               cleanup_pending = ?, ended_at = ?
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

  function completeTurnAndEnqueueMailbox(params: {
    agentId: string;
    submissionId: string;
    turnNumber: number;
    lastAgentMessage: string;
    resultSummary: string;
    workspaceReport?: WorkspaceReport | null;
    mailboxMessageId: string;
    mailboxBody: string;
    provenanceJson: string;
    originRequestId: string | null;
    keepRunning?: boolean;
  }): boolean {
    const ts = now();
    const reportJson = params.workspaceReport ? JSON.stringify(params.workspaceReport) : null;
    const stagedBranch = params.workspaceReport?.stagedBranch ?? null;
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
        `INSERT INTO subagent_mailbox (
          message_id, tree_id, recipient_agent_id, recipient_path,
          sender_agent_id, sender_path, kind, body,
          trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
          provenance_json, delivered_at, submission_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'FINAL_ANSWER', ?, 0, 1, ?, ?, ?, NULL, NULL, ?)
        ON CONFLICT(message_id) DO NOTHING`,
      ).run(
        params.mailboxMessageId,
        current.treeId,
        current.treeId,
        current.parentAgentPath,
        current.id,
        current.agentPath,
        params.mailboxBody,
        params.turnNumber,
        params.originRequestId,
        params.provenanceJson,
        ts,
      );

      if (params.keepRunning) {
        db.prepare(
          `UPDATE subagents
           SET last_agent_message = ?, result_summary = ?, workspace_report_json = ?,
               staged_branch = COALESCE(?, staged_branch), error = NULL
           WHERE id = ?`,
        ).run(params.lastAgentMessage, params.resultSummary, reportJson, stagedBranch, params.agentId);
        const next = aux.listPendingQueuedSubmissions(params.agentId)[0];
        if (next) reserveTurn(params.agentId, next.submissionId);
      } else {
        db.prepare(
          `UPDATE subagents
           SET status = 'completed', last_idle_status = 'completed', last_agent_message = ?,
               result_summary = ?, workspace_report_json = ?,
               staged_branch = COALESCE(?, staged_branch), error = NULL, ended_at = ?, reported_at = NULL
           WHERE id = ? AND status IN ('pending_init', 'running')`,
        ).run(
          params.lastAgentMessage,
          params.resultSummary,
          reportJson,
          stagedBranch,
          ts,
          params.agentId,
        );
      }
      return true;
    });
  }

  function failTurnAndEnqueueMailbox(params: {
    agentId: string;
    submissionId?: string | null;
    turnNumber?: number;
    error: string;
    mailboxMessageId: string;
    mailboxBody: string;
    provenanceJson: string;
    originRequestId: string | null;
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
        `INSERT INTO subagent_mailbox (
          message_id, tree_id, recipient_agent_id, recipient_path,
          sender_agent_id, sender_path, kind, body,
          trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
          provenance_json, delivered_at, submission_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'FINAL_ANSWER', ?, 0, 1, ?, ?, ?, NULL, NULL, ?)
        ON CONFLICT(message_id) DO NOTHING`,
      ).run(
        params.mailboxMessageId,
        current.treeId,
        current.treeId,
        current.parentAgentPath,
        current.id,
        current.agentPath,
        params.mailboxBody,
        turnNumber,
        params.originRequestId,
        params.provenanceJson,
        ts,
      );
      return true;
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

  function markReported(id: string, options?: { note?: string; turnNumber?: number | null }): boolean {
    const current = get(id);
    if (!current) return false;
    const ts = now();
    return inTransaction(() => {
      const targetReportId =
        options?.turnNumber !== undefined && options.turnNumber !== null
          ? reportRequestIdFor(id, options.turnNumber)
          : current.reportRequestId;
      const reportUpdate = db
        .prepare(
          'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE report_request_id = ?',
        )
        .run(ts, targetReportId);
      const shouldMarkRow =
        options?.turnNumber === undefined ||
        options.turnNumber === null ||
        options.turnNumber === current.turnCount;
      const result = shouldMarkRow
        ? options?.note !== undefined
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
              .run(ts, id)
        : { changes: 0 };
      return Number(result.changes) > 0 || Number(reportUpdate.changes) > 0;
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
    getByPath,
    getByChildNativeId,
    getByReportRequestId,
    countActiveByTree,
    insertPending,
    listByTree,
    listByOwner,
    listActiveOrUnreportedByOwner,
    listOpenByOwner,
    listTasksForBriefing,
    listAgentsWithPendingWork,
    listCleanupPending,
    setChild,
    setWorkspace,
    clearWorkspaceRuntime,
    markRunning,
    failInit,
    markInterrupted,
    completeTurnAndEnqueueMailbox,
    failTurnAndEnqueueMailbox,
    shutdown,
    markReported,
    setCleanupPending,
    clearCleanupPending,
    ...aux,
    ...mailbox,
    storageMigrated: () => Number(db.prepare('PRAGMA user_version').get()?.user_version) >= 3,
    finishStorageMigration: () => db.exec('PRAGMA user_version = 3'),
    childIds: () =>
      db
        .prepare('SELECT DISTINCT child_native_id FROM subagents WHERE child_native_id IS NOT NULL')
        .all()
        .map(row => Number(row.child_native_id)),
    persistedLeases: () =>
      (
        db
          .prepare(
            'SELECT * FROM subagents WHERE workspace_handle IS NOT NULL OR ' +
              'workspace_branch IS NOT NULL OR workspace_mount_path IS NOT NULL OR workspace_home_dir IS NOT NULL',
          )
          .all() as DbRow[]
      ).map(toRecord),
    close,
  };
}

export type TasksLedger = Awaited<ReturnType<typeof openTasksLedger>>;

/** Strip staged-branch metadata once the branch is no longer in `staged` status. */
export function withoutConsumedStagedBranch(
  ledger: Pick<TasksLedger, 'getStagedBranch'> | undefined,
  row: SubagentRecord,
): SubagentRecord {
  const branch = row.stagedBranch ?? row.workspaceReport?.stagedBranch;
  if (!branch) return row;
  if (ledger?.getStagedBranch(branch)?.status === 'staged') return row;
  return { ...row, stagedBranch: null, workspaceReport: null };
}

/** Convert a ledger row to model-visible `AgentStatus`, hiding consumed staged branches. */
export function toVisibleAgentStatus(
  ledger: Pick<TasksLedger, 'getStagedBranch'> | undefined,
  row: SubagentRecord,
): AgentStatus {
  return toAgentStatus(withoutConsumedStagedBranch(ledger, row));
}
