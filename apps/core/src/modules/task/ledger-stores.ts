import type { DatabaseSync } from 'node:sqlite';
import type { WorktreeStatus } from '@wivyn/protocol';
import {
  type DbRow,
  delegationKey,
  reportRequestIdFor,
  type SubagentFileChangeRecord,
  type SubagentRecord,
  type SubagentReportOutboxRecord,
  type SubagentSubmissionRecord,
  toFileChangeRecord,
  toOutboxRecord,
  toRecord,
  toSubmissionRecord,
} from './ledger-schema.js';

export function ensureAdditiveLedgerColumns(db: DatabaseSync): void {
  const addIfMissing = (table: string, column: string, ddl: string) => {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };
  addIfMissing('subagents', 'working_dir', 'working_dir TEXT');
  addIfMissing('subagents', 'promoted', 'promoted INTEGER NOT NULL DEFAULT 0 CHECK(promoted IN (0,1))');
  addIfMissing(
    'subagents',
    'isolation',
    "isolation TEXT NOT NULL DEFAULT 'shared' CHECK(isolation IN ('shared', 'worktree'))",
  );
  addIfMissing('subagents', 'source_repo_dir', 'source_repo_dir TEXT');
  addIfMissing('subagents', 'worktree_path', 'worktree_path TEXT');
  addIfMissing('subagents', 'worktree_base_head', 'worktree_base_head TEXT');
  addIfMissing(
    'subagents',
    'worktree_status',
    "worktree_status TEXT CHECK(worktree_status IN ('active', 'retained', 'cleaned'))",
  );
  addIfMissing('subagents', 'worktree_cloned_dirs_json', 'worktree_cloned_dirs_json TEXT');
  addIfMissing('subagent_submissions', 'route_key', 'route_key TEXT');
  addIfMissing('subagent_mailbox', 'route_key', 'route_key TEXT');
}

export function createLedgerAuxiliaryStores(
  db: DatabaseSync,
  now: () => number,
  inTransaction: <T>(fn: () => T) => T,
  getAgent: (id: string) => SubagentRecord | undefined,
) {
  function getSubmission(agentId: string, submissionId: string): SubagentSubmissionRecord | undefined {
    const row = db
      .prepare('SELECT * FROM subagent_submissions WHERE agent_id = ? AND submission_id = ?')
      .get(agentId, submissionId) as DbRow | undefined;
    return row ? toSubmissionRecord(row) : undefined;
  }

  function listSubmissions(agentId: string): SubagentSubmissionRecord[] {
    const rows = db
      .prepare('SELECT * FROM subagent_submissions WHERE agent_id = ? ORDER BY seq ASC')
      .all(agentId) as DbRow[];
    return rows.map(toSubmissionRecord);
  }

  // Recover the sender from its own request. The mailbox turn number belongs to the recipient.
  function recoverMessageRoutes(capture: (
    key: string, owner: string, sender: string, request: string | null, senderTurn: number | null,
  ) => void) {
    const rows = db.prepare(`
      SELECT m.message_id, m.recipient_agent_id, m.sender_agent_id, m.origin_request_id,
             a.owner_conversation_id, s.turn_number
      FROM subagent_mailbox m
      JOIN subagents a ON a.id=m.recipient_agent_id AND a.tree_id=m.tree_id
      LEFT JOIN subagent_submissions s ON s.agent_id=m.sender_agent_id AND s.submission_id=m.origin_request_id
      WHERE m.kind='MESSAGE' AND m.route_key IS NULL ORDER BY m.seq
    `).all();
    for (const row of rows) {
      const key = delegationKey(String(row.recipient_agent_id), String(row.message_id));
      capture(key, String(row.owner_conversation_id), String(row.sender_agent_id),
        row.origin_request_id as string | null, row.turn_number as number | null);
      db.prepare('UPDATE subagent_mailbox SET route_key=? WHERE message_id=?').run(key, row.message_id!);
    }
  }

  // Reuse carries earlier context forward. Never include a later turn in an older report.
  function taskRouteKeys(agentId: string, turnNumber: number): string[] | undefined {
    const rows = db.prepare(`
      SELECT route_key, kind, turn_number, status FROM subagent_submissions
      WHERE agent_id=? AND turn_number <= ? AND (status != 'aborted' OR started_at IS NOT NULL)
      ORDER BY seq
    `).all(agentId, turnNumber);
    const keys: string[] = [];
    // Before the submission ledger, only the initial delegation had an agent-wide snapshot.
    if (!rows.some(row => row.kind === 'initial')) keys.push(agentId);
    if (turnNumber > 1 && !rows.some(row => row.turn_number === turnNumber)) return;
    for (const row of rows) {
      if (row.status === 'queued') return; // Placement is still unknown.
      if (row.route_key) keys.push(String(row.route_key));
      else if (row.kind === 'initial') keys.push(agentId);
      else return; // A legacy follow-up cannot borrow its agent's initial authority.
    }
    // Fail closed if a child-bound `send_message` passive write with outreach constraints is still pending ACK.
    const pendingMessageWrite = db
      .prepare(
        `SELECT 1 AS found FROM subagent_mailbox_batches b, json_each(b.message_ids_json) ids
         JOIN subagent_mailbox m ON m.message_id = ids.value
         WHERE b.recipient_agent_id = ? AND b.delivery_kind = 'passive_write' AND b.status = 'pending'
           AND m.kind = 'MESSAGE'
         LIMIT 1`,
      )
      .get(agentId) as { found?: number } | undefined;
    if (pendingMessageWrite?.found) return;
    // Include outreach constraints from all delivered child-bound `send_message` rows up through this turn.
    const msgRows = db
      .prepare(
        `SELECT route_key FROM subagent_mailbox
         WHERE recipient_agent_id = ? AND kind = 'MESSAGE'
           AND delivered_at IS NOT NULL
           AND COALESCE(subagent_turn_number, 1) <= ?
         ORDER BY seq`,
      )
      .all(agentId, turnNumber) as Array<{ route_key: string | null }>;
    for (const msg of msgRows) {
      if (!msg.route_key) return;
      keys.push(msg.route_key);
    }
    return keys;
  }

  function completedFollowups(agentId: string, turnNumber: number): string[] {
    return db.prepare(`
      SELECT submission_id FROM subagent_submissions
      WHERE agent_id=? AND turn_number=? AND kind='follow_up' AND status='completed'
      ORDER BY seq DESC
    `).all(agentId, turnNumber).map(row => String(row.submission_id));
  }

  function turnOrigins(agentId: string, turnNumber: number): string[] {
    return (
      db
        .prepare(
          `SELECT parent_request_id FROM subagent_submissions
           WHERE agent_id = ? AND turn_number = ? AND parent_request_id IS NOT NULL
             AND status NOT IN ('aborted','queued') GROUP BY parent_request_id ORDER BY MAX(seq)`,
        )
        .all(agentId, turnNumber) as Array<{ parent_request_id: string }>
    ).map(row => row.parent_request_id);
  }

  function listPendingQueuedSubmissions(agentId: string): SubagentSubmissionRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_submissions
         WHERE agent_id = ? AND status = 'queued'
         ORDER BY seq ASC`,
      )
      .all(agentId) as DbRow[];
    return rows.map(toSubmissionRecord);
  }

  function getPendingSubmittingSubmission(agentId: string): SubagentSubmissionRecord | undefined {
    const row = db
      .prepare(
        `SELECT * FROM subagent_submissions
         WHERE agent_id = ? AND status = 'submitting'
         ORDER BY seq ASC LIMIT 1`,
      )
      .get(agentId) as DbRow | undefined;
    return row ? toSubmissionRecord(row) : undefined;
  }

  function reserveTurn(agentId: string, submissionId: string) {
    const current = getAgent(agentId);
    const sub = getSubmission(agentId, submissionId);
    if (
      !current ||
      current.status === 'shutdown' ||
      current.interruptPending ||
      !sub ||
      (sub.status !== 'queued' && sub.status !== 'submitting')
    ) {
      throw new Error('Invalid submission promotion');
    }
    if (current.childRequestId === submissionId) return current;
    const turn = current.turnCount + 1;
    const report = reportRequestIdFor(agentId, turn);
    db.prepare(
      "UPDATE subagent_submissions SET status='submitting', turn_number=? WHERE agent_id=? AND submission_id=?",
    ).run(turn, agentId, submissionId);
    db.prepare(
      "UPDATE subagents SET status='running', child_request_id=?, parent_request_id=?, prompt=?, turn_count=?, " +
        'report_request_id=?, reported_at=NULL, ended_at=NULL, error=NULL WHERE id=?',
    ).run(submissionId, sub.parentRequestId, sub.message, turn, report, agentId);
    db.prepare(
      'INSERT INTO subagent_reports (report_request_id,agent_id,owner_conversation_id,turn_number) VALUES (?,?,?,?) ON CONFLICT(report_request_id) DO NOTHING',
    ).run(report, agentId, current.ownerConversationId, turn);
    return getAgent(agentId)!;
  }

  function enqueueSubmission(input: {
    agentId: string;
    submissionId: string;
    parentRequestId: string | null;
    message: string;
    kind: 'follow_up';
    status: 'queued' | 'submitting';
  }): { record: SubagentSubmissionRecord; inserted: boolean } {
    const ts = now();
    return inTransaction(() => {
      const existing = getSubmission(input.agentId, input.submissionId);
      if (existing) return { record: existing, inserted: false };
      db.prepare(
        `INSERT INTO subagent_submissions (
          agent_id, submission_id, parent_request_id, route_key, message, kind, status,
          turn_number, pi_submitted, error, created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, NULL, NULL)`,
      ).run(
        input.agentId,
        input.submissionId,
        input.parentRequestId,
        delegationKey(input.agentId, input.submissionId),
        input.message,
        input.kind,
        input.status,
        ts,
      );
      return { record: getSubmission(input.agentId, input.submissionId)!, inserted: true };
    });
  }

  function markSubmissionPiSubmitted(agentId: string, submissionId: string): void {
    db.prepare(
      'UPDATE subagent_submissions SET pi_submitted = 1 WHERE agent_id = ? AND submission_id = ?',
    ).run(agentId, submissionId);
  }

  function activateSubmission(
    agentId: string,
    submissionId: string,
  ): SubagentRecord | undefined {
    const ts = now();
    return inTransaction(() => {
      const current = getAgent(agentId);
      const sub = getSubmission(agentId, submissionId);
      if (!current || !sub || current.interruptPending || current.status === 'shutdown') return undefined;
      if (sub.status === 'active' && current.childRequestId === submissionId) return current;
      if (current.status === 'running' && current.childRequestId !== submissionId) {
        return undefined;
      }
      const nextTurn = sub.turnNumber ?? current.turnCount + 1;
      const nextReportId = reportRequestIdFor(agentId, nextTurn);
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'running', initialized = 1, child_request_id = ?, parent_request_id = ?,
               prompt = ?, turn_count = ?, report_request_id = ?, reported_at = NULL,
               ended_at = NULL, error = NULL, started_at = COALESCE(started_at, ?)
           WHERE id = ? AND status != 'shutdown'`,
        )
        .run(
          submissionId,
          sub.parentRequestId,
          sub.message,
          nextTurn,
          nextReportId,
          ts,
          agentId,
        );
      if (Number(result.changes) === 0) return undefined;
      db.prepare(
        `UPDATE subagent_submissions
         SET status = 'active', turn_number = ?, pi_submitted = 1, started_at = COALESCE(started_at, ?)
         WHERE agent_id = ? AND submission_id = ?`,
      ).run(nextTurn, ts, agentId, submissionId);
      db.prepare(
        `INSERT INTO subagent_reports (report_request_id, agent_id, owner_conversation_id, turn_number, reported_at)
         VALUES (?, ?, ?, ?, NULL) ON CONFLICT(report_request_id) DO NOTHING`,
      ).run(nextReportId, agentId, current.ownerConversationId, nextTurn);
      return getAgent(agentId);
    });
  }

  function settleSubmission(
    agentId: string,
    submissionId: string,
    status: 'completed' | 'failed' | 'aborted',
    opts?: { error?: string | null; turnNumber?: number },
  ): void {
    const ts = now();
    db.prepare(
      `UPDATE subagent_submissions
       SET status = ?, turn_number = COALESCE(?, turn_number), error = COALESCE(?, error),
           started_at = CASE WHEN ? != 'aborted' THEN COALESCE(started_at, ?) ELSE started_at END,
           ended_at = COALESCE(ended_at, ?)
       WHERE agent_id = ? AND submission_id = ?`,
    ).run(status, opts?.turnNumber ?? null, opts?.error ?? null, status, ts, ts, agentId, submissionId);
  }

  function deferQueuedSubmission(agentId: string, submissionId: string, executed = false): void {
    db.prepare(
      `UPDATE subagent_submissions
       SET turn_number = NULL, pi_submitted = 1, started_at = COALESCE(started_at, ?)
       WHERE agent_id = ? AND submission_id = ? AND status = 'queued'`,
    ).run(executed ? now() : null, agentId, submissionId);
  }

  function cancellationRecords(agentId: string, exclude?: string, preserveStarted = false) {
    return listSubmissions(agentId).filter(
      sub => sub.submissionId !== exclude && (!preserveStarted || sub.startedAt === null) &&
        (sub.status === 'queued' || sub.status === 'submitting'),
    );
  }

  function abortQueuedSubmissions(
    agentId: string,
    options?: { excludeSubmissionId?: string; only?: string; reason?: string; preserveStarted?: boolean },
  ): SubagentSubmissionRecord[] {
    const ts = now();
    return inTransaction(() => {
      const records = cancellationRecords(agentId, options?.excludeSubmissionId, options?.preserveStarted)
        .filter(r => !options?.only || options.only === r.submissionId);
      for (const rec of records) {
        const abortReason = options?.reason ?? 'aborted';
        db.prepare(
          `UPDATE subagent_submissions
           SET status = 'aborted', error = COALESCE(error, ?), ended_at = COALESCE(ended_at, ?)
           WHERE agent_id = ? AND submission_id = ?`,
        ).run(abortReason, ts, agentId, rec.submissionId);
        db.prepare(
          `UPDATE subagent_mailbox_batches
           SET status = 'retired', delivered_at = COALESCE(delivered_at, ?)
           WHERE submission_id = ? AND delivery_kind = 'child_turn' AND status = 'pending'`,
        ).run(ts, rec.submissionId);
        db.prepare(
          `UPDATE subagent_mailbox
           SET delivered_at = COALESCE(delivered_at, ?),
               submission_id = ?
           WHERE recipient_agent_id = ? AND submission_id = ? AND kind = 'NEW_TASK' AND delivered_at IS NULL`,
        ).run(ts, `aborted:${abortReason}`, agentId, rec.submissionId);
      }
      return records;
    });
  }

  function listPendingOutboxReports(): SubagentReportOutboxRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_report_outbox
         WHERE reported_at IS NULL
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toOutboxRecord);
  }

  function listOutboxByAgent(agentId: string): SubagentReportOutboxRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_report_outbox
         WHERE agent_id = ?
         ORDER BY turn_number ASC, created_at ASC`,
      )
      .all(agentId) as DbRow[];
    return rows.map(toOutboxRecord);
  }

  function markOutboxReported(reportRequestId: string, options?: { note?: string }): boolean {
    const ts = now();
    return inTransaction(() => {
      const updated = db
        .prepare(
          `UPDATE subagent_report_outbox
           SET reported_at = ?, note = COALESCE(?, note)
           WHERE report_request_id = ? AND reported_at IS NULL`,
        )
        .run(ts, options?.note ?? null, reportRequestId);
      db.prepare(
        'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE report_request_id = ?',
      ).run(ts, reportRequestId);
      if (options?.note !== undefined) {
        db.prepare(
          `UPDATE subagents
           SET reported_at = COALESCE(reported_at, ?), error = COALESCE(error, ?)
           WHERE report_request_id = ?`,
        ).run(ts, options.note, reportRequestId);
      } else {
        db.prepare(
          `UPDATE subagents
           SET reported_at = COALESCE(reported_at, ?)
           WHERE report_request_id = ?`,
        ).run(ts, reportRequestId);
      }
      return Number(updated.changes) > 0;
    });
  }

  /**
   * Lists durable shared-workspace subagent file changes and shell observations attributed to
   * `parentRequestId`, preserving joined-submission attribution for busy follow-ups.
   */
  function listSharedFileChangesByRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): SubagentFileChangeRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_file_changes AS c
         WHERE owner_conversation_id = ? AND (origin_request_id = ? OR EXISTS (
           SELECT 1 FROM subagent_submissions s WHERE s.agent_id = c.agent_id
             AND s.turn_number = c.turn_number AND s.parent_request_id = ?
             AND s.status != 'aborted'
         ))
         ORDER BY changed_at ASC, id ASC`,
      )
      .all(ownerConversationId, parentRequestId, parentRequestId) as DbRow[];
    return rows.map(toFileChangeRecord);
  }

  function setWorktreeInfo(
    id: string,
    info: {
      readonly workingDir: string;
      readonly sourceRepoDir: string;
      readonly worktreePath: string;
      readonly worktreeBaseHead: string;
      readonly worktreeStatus: WorktreeStatus;
      readonly worktreeClonedDirs: readonly string[];
    },
  ): boolean {
    const result = db
      .prepare(
        `UPDATE subagents
         SET working_dir = ?, source_repo_dir = ?, worktree_path = ?,
             worktree_base_head = ?, worktree_status = ?, worktree_cloned_dirs_json = ?
         WHERE id = ?`,
      )
      .run(
        info.workingDir,
        info.sourceRepoDir,
        info.worktreePath,
        info.worktreeBaseHead,
        info.worktreeStatus,
        info.worktreeClonedDirs.length > 0 ? JSON.stringify(info.worktreeClonedDirs) : null,
        id,
      );
    return Number(result.changes) > 0;
  }

  function setWorktreeStatus(id: string, status: WorktreeStatus): boolean {
    const result = db
      .prepare('UPDATE subagents SET worktree_status = ? WHERE id = ?')
      .run(status, id);
    return Number(result.changes) > 0;
  }

  function listWorktreeAgents(): SubagentRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagents
         WHERE isolation = 'worktree' AND worktree_path IS NOT NULL
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as DbRow[];
    return rows.map(toRecord);
  }

  function listAllAgentIds(): Set<string> {
    const rows = db.prepare('SELECT id FROM subagents').all() as Array<{ id: string }>;
    return new Set(rows.map(r => String(r.id)));
  }

  function projects(owner: string) {
    return db
      .prepare(
        `SELECT id, agent_path, child_conversation_id, working_dir, promoted,
          isolation, source_repo_dir, worktree_path, worktree_status FROM subagents
         WHERE owner_conversation_id=? AND initialized=1 AND retired=0 AND child_conversation_id IS NOT NULL
         ORDER BY created_at, rowid`,
      )
      .all(owner)
      .map(row => ({
        agentId: String(row.id),
        agentPath: String(row.agent_path),
        conversationId: String(row.child_conversation_id),
        workingDir: typeof row.working_dir === 'string' ? row.working_dir : null,
        promoted: row.promoted === 1,
        isolation: (row.isolation === 'worktree' ? 'worktree' : 'shared') as 'shared' | 'worktree',
        sourceRepoDir: typeof row.source_repo_dir === 'string' ? row.source_repo_dir : null,
        worktreePath: typeof row.worktree_path === 'string' ? row.worktree_path : null,
        worktreeStatus:
          row.worktree_status === 'active' ||
          row.worktree_status === 'retained' ||
          row.worktree_status === 'cleaned'
            ? (row.worktree_status as WorktreeStatus)
            : null,
      }));
  }

  return {
    getSubmission,
    listSubmissions,
    recoverMessageRoutes,
    taskRouteKeys,
    completedFollowups,
    turnOrigins,
    listPendingQueuedSubmissions,
    getPendingSubmittingSubmission,
    reserveTurn,
    promoteSubmission: (id: string, request: string) => inTransaction(() => reserveTurn(id, request)),
    enqueueSubmission,
    markSubmissionPiSubmitted,
    activateSubmission,
    settleSubmission,
    deferQueuedSubmission,
    unsettledSubmissions: (agentId: string) => listSubmissions(agentId).filter(
      sub => sub.status === 'active' || sub.status === 'submitting' || sub.status === 'queued',
    ),
    cancellationRecords,
    abortQueuedSubmission: (agentId: string, only: string) => abortQueuedSubmissions(agentId, { only }),
    abortQueuedSubmissions,
    listPendingOutboxReports,
    listOutboxByAgent,
    markOutboxReported,
    listSharedFileChangesByRequest,
    setWorktreeInfo,
    setWorktreeStatus,
    listWorktreeAgents,
    listAllAgentIds,
    projects,
  };
}
