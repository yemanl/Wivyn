import type { DatabaseSync } from 'node:sqlite';
import {
  type DbRow,
  reportRequestIdFor,
  type StagedBranchRecord,
  type StagedBranchStatus,
  type StagedBranchSummary,
  type SubagentFileChangeRecord,
  type SubagentMergeEventRecord,
  type SubagentRecord,
  type SubagentReportOutboxRecord,
  type SubagentSubmissionRecord,
  toFileChangeRecord,
  toMergeEventRecord,
  toOutboxRecord,
  toStagedBranchRecord,
  toSubmissionRecord,
  type WorkspaceReport,
} from './ledger-schema.js';
import {
  type BaselineSnapshot,
  deserializeEdits,
  serializeBaselines,
  serializeEdits,
  type WorkspaceFileEdit,
} from './workspace.js';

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
      !sub ||
      (sub.status !== 'queued' && sub.status !== 'submitting')
    ) {
      throw new Error('Invalid submission promotion');
    }
    if (current.childRequestId === submissionId) return current;
    if (sub.kind === 'interrupt') {
      const prior = getSubmission(agentId, current.childRequestId);
      if (prior?.status === 'active' || prior?.status === 'submitting') {
        settleSubmission(agentId, current.childRequestId, 'aborted');
      }
    }
    const turn = current.turnCount + 1;
    const report = reportRequestIdFor(agentId, turn);
    db.prepare(
      "UPDATE subagent_submissions SET status='submitting', turn_number=? WHERE agent_id=? AND submission_id=?",
    ).run(turn, agentId, submissionId);
    db.prepare(
      "UPDATE subagents SET status='running', child_request_id=?, parent_request_id=?, prompt=?, turn_count=?, " +
        'report_request_id=?, reported_at=NULL, workspace_report_json=NULL, staged_branch=NULL, redirect_submission_id=NULL, ended_at=NULL, error=NULL WHERE id=?',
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
    kind: 'follow_up' | 'interrupt';
    status: 'queued' | 'submitting';
  }): { record: SubagentSubmissionRecord; inserted: boolean } {
    const ts = now();
    return inTransaction(() => {
      const existing = getSubmission(input.agentId, input.submissionId);
      if (existing) return { record: existing, inserted: false };
      db.prepare(
        `INSERT INTO subagent_submissions (
          agent_id, submission_id, parent_request_id, message, kind, status,
          turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, NULL, NULL, ?, NULL, NULL)`,
      ).run(
        input.agentId,
        input.submissionId,
        input.parentRequestId,
        input.message,
        input.kind,
        input.status,
        ts,
      );
      if (input.kind === 'interrupt') {
        db.prepare('UPDATE subagents SET redirect_submission_id = ? WHERE id = ?').run(
          input.submissionId,
          input.agentId,
        );
      }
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
    options?: { fromRunning?: boolean },
  ): SubagentRecord | undefined {
    const ts = now();
    return inTransaction(() => {
      const current = getAgent(agentId);
      const sub = getSubmission(agentId, submissionId);
      if (!current || !sub || current.status === 'shutdown') return undefined;
      if (sub.status === 'active' && current.childRequestId === submissionId) return current;
      if (!options?.fromRunning && current.status === 'running' && current.childRequestId !== submissionId) {
        return undefined;
      }
      const nextTurn = sub.turnNumber ?? current.turnCount + 1;
      const nextReportId = reportRequestIdFor(agentId, nextTurn);
      const result = db
        .prepare(
          `UPDATE subagents
           SET status = 'running', initialized = 1, child_request_id = ?, parent_request_id = ?,
               prompt = ?, turn_count = ?, report_request_id = ?, reported_at = NULL,
               workspace_report_json = NULL, staged_branch = NULL, ended_at = NULL, error = NULL,
               redirect_submission_id = CASE WHEN redirect_submission_id = ? THEN NULL ELSE redirect_submission_id END,
               started_at = COALESCE(started_at, ?)
           WHERE id = ? AND status != 'shutdown'`,
        )
        .run(
          submissionId,
          sub.parentRequestId,
          sub.message,
          nextTurn,
          nextReportId,
          submissionId,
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
    opts?: { workspaceReport?: WorkspaceReport | null; error?: string | null },
  ): void {
    const ts = now();
    const reportJson = opts?.workspaceReport ? JSON.stringify(opts.workspaceReport) : null;
    db.prepare(
      `UPDATE subagent_submissions
       SET status = ?, workspace_report_json = COALESCE(?, workspace_report_json),
           error = COALESCE(?, error), ended_at = COALESCE(ended_at, ?)
       WHERE agent_id = ? AND submission_id = ?`,
    ).run(status, reportJson, opts?.error ?? null, ts, agentId, submissionId);
  }

  function settleRedirectSubmission(
    agentId: string,
    submissionId: string,
    status: 'completed' | 'failed' | 'aborted',
    opts?: { workspaceReport?: WorkspaceReport | null; error?: string | null },
  ): void {
    inTransaction(() => {
      settleSubmission(agentId, submissionId, status, opts);
      clearRedirectSubmission(agentId, submissionId);
    });
  }

  function abortQueuedSubmissions(
    agentId: string,
    options?: { excludeSubmissionId?: string; reason?: string },
  ): SubagentSubmissionRecord[] {
    const ts = now();
    return inTransaction(() => {
      const rows = (
        options?.excludeSubmissionId
          ? db
              .prepare(
                `SELECT * FROM subagent_submissions
                 WHERE agent_id = ? AND status IN ('queued', 'submitting') AND submission_id != ?
                 ORDER BY seq ASC`,
              )
              .all(agentId, options.excludeSubmissionId)
          : db
              .prepare(
                `SELECT * FROM subagent_submissions
                 WHERE agent_id = ? AND status IN ('queued', 'submitting')
                 ORDER BY seq ASC`,
              )
              .all(agentId)
      ) as DbRow[];
      const records = rows.map(toSubmissionRecord);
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

  function clearRedirectSubmission(agentId: string, submissionId?: string): void {
    if (submissionId) {
      db.prepare(
        'UPDATE subagents SET redirect_submission_id = NULL WHERE id = ? AND redirect_submission_id = ?',
      ).run(agentId, submissionId);
    } else {
      db.prepare('UPDATE subagents SET redirect_submission_id = NULL WHERE id = ?').run(agentId);
    }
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

  function insertStagedBranch(input: {
    branch: string;
    agentId: string;
    ownerConversationId: string;
    parentRequestId?: string | null | undefined;
    turnNumber: number;
    projectCwd: string;
    description: string;
    edits: readonly WorkspaceFileEdit[];
    baselines: ReadonlyMap<string, BaselineSnapshot>;
  }): StagedBranchRecord {
    const ts = now();
    const editsJson = JSON.stringify(serializeEdits(input.edits));
    const baselinesJson = JSON.stringify(
      serializeBaselines(
        input.baselines,
        input.edits.map(e => e.relPath),
      ),
    );
    db.prepare(
      `INSERT INTO subagent_staged_branches (
        branch, agent_id, owner_conversation_id, parent_request_id, turn_number, project_cwd,
        description, edits_json, baselines_json, status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', ?, NULL)`,
    ).run(
      input.branch,
      input.agentId,
      input.ownerConversationId,
      input.parentRequestId ?? null,
      input.turnNumber,
      input.projectCwd,
      input.description,
      editsJson,
      baselinesJson,
      ts,
    );
    return toStagedBranchRecord(
      db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(input.branch) as DbRow,
    );
  }

  function getStagedBranch(branch: string): StagedBranchRecord | undefined {
    const row = db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(branch) as
      | DbRow
      | undefined;
    return row ? toStagedBranchRecord(row) : undefined;
  }

  function listStagedBranchesByOwner(ownerConversationId: string): StagedBranchRecord[] {
    const rows = db
      .prepare(
        'SELECT * FROM subagent_staged_branches WHERE owner_conversation_id = ? ORDER BY created_at ASC',
      )
      .all(ownerConversationId) as DbRow[];
    return rows.map(toStagedBranchRecord);
  }

  function listStagedBranchesByRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): StagedBranchSummary[] {
    const rows = db
      .prepare(
        `SELECT b.branch, b.agent_id, b.owner_conversation_id, b.parent_request_id, b.turn_number, b.status, b.created_at
         FROM subagent_staged_branches b
         LEFT JOIN subagents s ON s.id = b.agent_id
         WHERE b.owner_conversation_id = ?
           AND (b.parent_request_id = ? OR (b.parent_request_id IS NULL AND s.parent_request_id = ?))
         ORDER BY b.created_at ASC`,
      )
      .all(ownerConversationId, parentRequestId, parentRequestId) as DbRow[];
    return rows.map(row => ({
      branch: String(row.branch),
      agentId: String(row.agent_id),
      ownerConversationId: String(row.owner_conversation_id),
      parentRequestId: row.parent_request_id === null ? null : String(row.parent_request_id),
      turnNumber: Number(row.turn_number),
      status: row.status as StagedBranchStatus,
      createdAt: Number(row.created_at),
    }));
  }

  function claimStagedBranchForApply(
    branch: string,
    ownerConversationId: string,
  ):
    | { ok: true; record: StagedBranchRecord }
    | {
        ok: false;
        reason:
          | 'not_found'
          | 'forbidden'
          | 'already_applied'
          | 'already_discarded'
          | 'expired'
          | 'in_progress';
      } {
    return inTransaction(() => {
      const row = db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(branch) as
        | DbRow
        | undefined;
      if (!row) return { ok: false as const, reason: 'not_found' as const };
      if (String(row.owner_conversation_id) !== ownerConversationId) {
        return { ok: false as const, reason: 'forbidden' as const };
      }
      const status = row.status as StagedBranchStatus;
      if (status === 'applied') return { ok: false as const, reason: 'already_applied' as const };
      if (status === 'discarded') return { ok: false as const, reason: 'already_discarded' as const };
      if (status === 'expired') return { ok: false as const, reason: 'expired' as const };
      if (status === 'applying') return { ok: false as const, reason: 'in_progress' as const };

      const updated = db
        .prepare(
          `UPDATE subagent_staged_branches
           SET status = 'applying'
           WHERE branch = ? AND owner_conversation_id = ? AND status = 'staged'`,
        )
        .run(branch, ownerConversationId);
      if (Number(updated.changes) === 0) {
        return { ok: false as const, reason: 'in_progress' as const };
      }
      return {
        ok: true as const,
        record: toStagedBranchRecord(
          db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(branch) as DbRow,
        ),
      };
    });
  }

  function beginFinalization(
    row: SubagentRecord,
    requestId: string | null,
    project: string,
    afterEntry: number | null,
    edits: readonly WorkspaceFileEdit[],
  ) {
    db.prepare('INSERT INTO subagent_finalizations VALUES (?,?,?,?,?,?,?)').run(
      row.id,
      row.turnCount,
      row.ownerConversationId,
      requestId,
      project,
      afterEntry,
      JSON.stringify(serializeEdits(edits)),
    );
  }

  function pendingFinalizations() {
    return db
      .prepare('SELECT * FROM subagent_finalizations')
      .all()
      .map(row => ({
        agentId: String(row.agent_id),
        turnNumber: Number(row.turn_number),
        ownerConversationId: String(row.owner_conversation_id),
        project: String(row.project_cwd),
        parentRequestId: row.request_id === null ? null : String(row.request_id),
        appliedAfterEntryId: row.after_entry === null ? null : Number(row.after_entry),
        edits: deserializeEdits(JSON.parse(String(row.edits_json))),
      }));
  }

  function finishFinalization(event: Parameters<typeof recordMergeEvent>[0]) {
    inTransaction(() => {
      if (
        event.changedFiles.length ||
        event.mergedFiles.length ||
        event.conflictFiles.length ||
        event.stagedBranch
      ) {
        recordMergeEvent(event);
      }
      db.prepare('DELETE FROM subagent_finalizations WHERE agent_id=? AND turn_number=?').run(
        event.agentId,
        event.turnNumber,
      );
    });
  }

  function prepareApplication(
    branch: string,
    owner: string,
    applicationId: string,
    requestId: string | null,
    afterEntry: number | null,
    outcome: { changedFiles: string[]; mergedFiles: string[] },
    edits: readonly WorkspaceFileEdit[],
  ) {
    const result = db
      .prepare(
        'INSERT INTO subagent_applications SELECT branch, ?, ?, ?, ?, ? FROM subagent_staged_branches WHERE branch=? AND owner_conversation_id=? AND status=?',
      )
      .run(
        applicationId,
        requestId,
        afterEntry,
        JSON.stringify(outcome),
        JSON.stringify(serializeEdits(edits)),
        branch,
        owner,
        'applying',
      );
    if (result.changes !== 1) throw new Error('Staged branch claim lost');
  }

  function application(branch: string, owner: string) {
    const row = db
      .prepare(
        'SELECT a.*, b.status FROM subagent_applications a JOIN subagent_staged_branches b USING(branch) WHERE branch=? AND owner_conversation_id=?',
      )
      .get(branch, owner);
    if (!row) return undefined;
    return {
      applicationId: String(row.application_id),
      applied: row.status === 'applied',
      requestId: row.request_id === null ? null : String(row.request_id),
      afterEntry: row.after_entry === null ? null : Number(row.after_entry),
      outcome: JSON.parse(String(row.outcome)) as { changedFiles: string[]; mergedFiles: string[] },
      edits: deserializeEdits(JSON.parse(String(row.edits_json))),
    };
  }

  function completeStagedBranchApply(branch: string, owner: string, applicationId: string) {
    inTransaction(() => {
      const app = application(branch, owner);
      if (!app || app.applicationId !== applicationId) {
        throw new Error('Staged application identity mismatch');
      }
      const updated = db
        .prepare(
          "UPDATE subagent_staged_branches SET status='applied', resolved_at=? WHERE branch=? AND owner_conversation_id=? AND status='applying'",
        )
        .run(now(), branch, owner);
      if (updated.changes !== 1) throw new Error('Staged branch claim lost');
    });
  }

  function cancelApplication(branch: string, applicationId: string) {
    db.prepare(
      "DELETE FROM subagent_applications WHERE branch=? AND application_id=? AND branch IN (SELECT branch FROM subagent_staged_branches WHERE status='applying')",
    ).run(branch, applicationId);
    releaseStagedBranchClaim(branch);
  }

  function releaseStagedBranchClaim(branch: string): void {
    db.prepare(
      `UPDATE subagent_staged_branches
       SET status = 'staged'
       WHERE branch = ? AND status = 'applying' AND branch NOT IN (SELECT branch FROM subagent_applications)`,
    ).run(branch);
  }

  function discardStagedBranch(
    branch: string,
    ownerConversationId: string,
  ):
    | { ok: true; record: StagedBranchRecord }
    | {
        ok: false;
        reason:
          | 'not_found'
          | 'forbidden'
          | 'already_applied'
          | 'already_discarded'
          | 'expired'
          | 'in_progress';
      } {
    return inTransaction(() => {
      const row = db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(branch) as
        | DbRow
        | undefined;
      if (!row) return { ok: false as const, reason: 'not_found' as const };
      if (String(row.owner_conversation_id) !== ownerConversationId) {
        return { ok: false as const, reason: 'forbidden' as const };
      }
      const status = row.status as StagedBranchStatus;
      if (status === 'applied') return { ok: false as const, reason: 'already_applied' as const };
      if (status === 'discarded') return { ok: false as const, reason: 'already_discarded' as const };
      if (status === 'expired') return { ok: false as const, reason: 'expired' as const };
      if (status === 'applying') return { ok: false as const, reason: 'in_progress' as const };

      db.prepare(
        `UPDATE subagent_staged_branches
         SET status = 'discarded', resolved_at = ?
         WHERE branch = ? AND owner_conversation_id = ? AND status = 'staged'`,
      ).run(now(), branch, ownerConversationId);
      return {
        ok: true as const,
        record: toStagedBranchRecord(
          db.prepare('SELECT * FROM subagent_staged_branches WHERE branch = ?').get(branch) as DbRow,
        ),
      };
    });
  }

  function recoverInFlightStagedBranches(): number {
    const res = db
      .prepare(
        `UPDATE subagent_staged_branches SET status = 'staged' WHERE status = 'applying' AND branch NOT IN (SELECT branch FROM subagent_applications)`,
      )
      .run();
    return Number(res.changes);
  }

  function recordMergeEvent(input: {
    agentId: string;
    turnNumber: number;
    ownerConversationId: string;
    parentRequestId: string | null;
    appliedAfterEntryId: number | null;
    changedFiles: readonly string[];
    mergedFiles: readonly string[];
    conflictFiles: readonly string[];
    stagedBranch?: string | null;
  }): void {
    db.prepare(
      `INSERT INTO subagent_merge_events (
        agent_id, turn_number, owner_conversation_id, parent_request_id,
        applied_after_entry_id, applied_at, changed_files_json, merged_files_json,
        conflict_files_json, staged_branch
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, turn_number) DO UPDATE SET
        parent_request_id = excluded.parent_request_id,
        applied_after_entry_id = excluded.applied_after_entry_id,
        applied_at = excluded.applied_at,
        changed_files_json = excluded.changed_files_json,
        merged_files_json = excluded.merged_files_json,
        conflict_files_json = excluded.conflict_files_json,
        staged_branch = excluded.staged_branch`,
    ).run(
      input.agentId,
      input.turnNumber,
      input.ownerConversationId,
      input.parentRequestId,
      input.appliedAfterEntryId,
      now(),
      JSON.stringify([...input.changedFiles]),
      JSON.stringify([...input.mergedFiles]),
      JSON.stringify([...input.conflictFiles]),
      input.stagedBranch ?? null,
    );
  }

  function listMergeEventsByRequest(
    ownerConversationId: string,
    parentRequestId: string,
  ): SubagentMergeEventRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_merge_events
         WHERE owner_conversation_id = ? AND parent_request_id = ?
         ORDER BY id ASC`,
      )
      .all(ownerConversationId, parentRequestId) as DbRow[];
    const applied = db
      .prepare(
        'SELECT a.rowid AS application_seq, b.agent_id, b.turn_number, b.resolved_at, a.application_id, a.outcome, a.after_entry ' +
          'FROM subagent_applications a JOIN subagent_staged_branches b USING(branch) ' +
          "WHERE b.owner_conversation_id=? AND a.request_id=? AND b.status='applied'",
      )
      .all(ownerConversationId, parentRequestId);
    const sharedChanges = (
      db
        .prepare(
          `SELECT * FROM subagent_file_changes
           WHERE owner_conversation_id = ? AND origin_request_id = ?
           ORDER BY id ASC`,
        )
        .all(ownerConversationId, parentRequestId) as DbRow[]
    ).map(toFileChangeRecord);

    const events: SubagentMergeEventRecord[] = rows.map(toMergeEventRecord);
    for (const row of applied) {
      const outcome = JSON.parse(String(row.outcome)) as { changedFiles: string[]; mergedFiles: string[] };
      events.push({
        id: -Number(row.application_seq),
        applicationCallId: JSON.parse(String(row.application_id))[2],
        source: 'agent_branch',
        agentId: String(row.agent_id),
        turnNumber: Number(row.turn_number),
        ownerConversationId,
        parentRequestId,
        appliedAt: Number(row.resolved_at),
        appliedAfterEntryId: row.after_entry === null ? null : Number(row.after_entry),
        ...outcome,
        stagedBranch: null,
        conflictFiles: [],
      });
    }
    for (const change of sharedChanges as SubagentFileChangeRecord[]) {
      events.push({
        id: 1_000_000_000 + change.id,
        applicationCallId: `shared:${change.id}:${change.agentId}:${change.turnNumber}`,
        agentPath: change.agentPath,
        source: 'shared_workspace',
        agentId: change.agentId,
        turnNumber: change.turnNumber,
        ownerConversationId: change.ownerConversationId,
        parentRequestId: change.originRequestId,
        appliedAfterEntryId: change.parentEntryId,
        appliedAt: change.changedAt,
        changedFiles: [change.filePath],
        mergedFiles: [],
        conflictFiles: [],
        stagedBranch: null,
      });
    }
    return events.sort((a, b) => a.appliedAt - b.appliedAt || a.id - b.id);
  }

  return {
    getSubmission,
    listSubmissions,
    listPendingQueuedSubmissions,
    getPendingSubmittingSubmission,
    reserveTurn,
    promoteSubmission: (id: string, request: string) => inTransaction(() => reserveTurn(id, request)),
    enqueueSubmission,
    markSubmissionPiSubmitted,
    activateSubmission,
    settleSubmission,
    settleRedirectSubmission,
    abortQueuedSubmissions,
    clearRedirectSubmission,
    listPendingOutboxReports,
    listOutboxByAgent,
    markOutboxReported,
    insertStagedBranch,
    getStagedBranch,
    listStagedBranchesByOwner,
    listStagedBranchesByRequest,
    claimStagedBranchForApply,
    beginFinalization,
    pendingFinalizations,
    finishFinalization,
    prepareApplication,
    application,
    pendingApplications: () =>
      (
        db
          .prepare(
            "SELECT b.* FROM subagent_staged_branches b JOIN subagent_applications USING(branch) WHERE status='applying'",
          )
          .all() as DbRow[]
      ).map(toStagedBranchRecord),
    completeStagedBranchApply,
    cancelApplication,
    releaseStagedBranchClaim,
    discardStagedBranch,
    recoverInFlightStagedBranches,
    recordMergeEvent,
    listMergeEventsByRequest,
  };
}
