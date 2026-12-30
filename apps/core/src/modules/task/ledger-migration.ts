import type { DatabaseSync } from 'node:sqlite';
import { renderCoalescedMailboxMessages } from './helpers.js';
import {
  type DbRow,
  type MailboxBatchContributor,
  type MailboxBatchReportMeta,
  optNum,
  optStr,
  reportRequestIdFor,
  SUBAGENTS_V2_SCHEMA,
  toMailboxRecord,
} from './ledger-schema.js';
import { taskNameOf } from './paths.js';

const OBSOLETE_SUBAGENT_COLUMNS = [
  'workspace_mode',
  'workspace_project_cwd',
  'workspace_branch',
  'workspace_handle',
  'workspace_mount_path',
  'workspace_home_dir',
  'workspace_report_json',
  'staged_branch',
  'mode',
  'role',
  'thinking_level',
  'redirect_submission_id',
] as const;

const OBSOLETE_TABLES = [
  'subagent_applications',
  'subagent_staged_branches',
  'subagent_finalizations',
  'subagent_merge_events',
  'background_tasks',
] as const;

const OBSOLETE_INDEXES = [
  'subagent_staged_by_owner',
  'subagent_staged_by_request',
  'subagent_merge_events_by_request',
] as const;

const DRY_RUN_RETIRE_REASON = 'retired_dry_run_migration';
const V1_RETIRE_REASON = 'retired_v1_migration';
const LEGACY_RETIRE_REASON = 'retired_legacy_migration';

function tableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map(c => c.name));
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function hasIsolatedWorkspaceReport(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return false;
    return Boolean(
      parsed.stagedBranch ||
        parsed.stagedPreview ||
        (Array.isArray(parsed.mergedFiles) && parsed.mergedFiles.length > 0) ||
        (Array.isArray(parsed.conflictFiles) && parsed.conflictFiles.length > 0) ||
        (Array.isArray(parsed.conflictDetails) && parsed.conflictDetails.length > 0),
    );
  } catch {
    return false;
  }
}

function isIsolatedRow(row: DbRow, isolatedTableIds: ReadonlySet<string>): boolean {
  const id = String(row.id);
  if (isolatedTableIds.has(id)) return true;
  if (optStr(row.workspace_mode) === 'dry_run') return true;
  if (optStr(row.mode) === 'dry_run') return true;
  if (
    optStr(row.workspace_branch) ||
    optStr(row.workspace_handle) ||
    optStr(row.workspace_mount_path) ||
    optStr(row.workspace_home_dir) ||
    optStr(row.staged_branch)
  ) {
    return true;
  }
  if (hasIsolatedWorkspaceReport(optStr(row.workspace_report_json))) return true;
  return false;
}

function buildRebuiltReportMeta(
  messages: ReturnType<typeof toMailboxRecord>[],
): MailboxBatchReportMeta {
  const contributors: MailboxBatchContributor[] = messages.map(msg => {
    let prov: { taskId?: string; status?: string; description?: string } | undefined;
    try {
      prov = JSON.parse(msg.provenanceJson) as { taskId?: string; status?: string; description?: string };
    } catch {
      prov = undefined;
    }
    return {
      messageId: msg.messageId,
      agentId: prov?.taskId ?? msg.senderAgentId,
      agentPath: msg.senderPath,
      kind: msg.kind,
      status: prov?.status === 'failed' ? 'failed' : 'finished',
      turnNumber: msg.subagentTurnNumber,
    };
  });
  const primary = messages.find(m => m.kind === 'FINAL_ANSWER') ?? messages[0]!;
  let primaryProv: { taskId?: string; description?: string } | undefined;
  try {
    primaryProv = JSON.parse(primary.provenanceJson) as { taskId?: string; description?: string };
  } catch {
    primaryProv = undefined;
  }
  const anyFailed = contributors.some(c => c.status === 'failed');
  const description =
    messages.length === 1
      ? (primaryProv?.description ?? taskNameOf(primary.senderPath)).slice(0, 100)
      : `${messages.length} subagent updates`;
  return {
    taskId: primaryProv?.taskId ?? primary.senderAgentId,
    status: anyFailed ? 'failed' : 'finished',
    kind: 'subagent',
    description,
    contributors,
  };
}

/**
 * Inspects actual SQLite tables/columns and migrates pre-M12 (`background_tasks`, V1 `subagents`),
 * V2 dry-run/LayerFS, and partially upgraded task ledgers into the shared-workspace schema.
 *
 * Runs inside `BEGIN IMMEDIATE` before current indexes are installed:
 * - Preserves shared agents, request IDs, turn numbers, interrupt obligations, submissions,
 *   mailbox claims, reports, and file changes verbatim.
 * - Retires isolated (`dry_run` / persisted lease / staged branch) agents to `shutdown`, `retired=1`,
 *   retaining child identity and `cleanup_pending` when Pi cancellation may still be needed.
 * - Never relabels an isolated agent as shared and never replays pending host applications.
 * - Drops obsolete LayerFS tables/columns/indexes in FK order and validates `PRAGMA foreign_key_check`.
 */
export function migrateTasksLedgerIfNeeded(db: DatabaseSync, now: () => number): void {
  const hasSubagents = tableExists(db, 'subagents');
  const subagentCols = hasSubagents ? tableColumns(db, 'subagents') : new Set<string>();
  const isV1Subagents =
    hasSubagents &&
    (!subagentCols.has('agent_path') || !subagentCols.has('tree_id') || subagentCols.has('role'));
  const subagentsNeedsRebuild =
    hasSubagents &&
    (isV1Subagents ||
      !subagentCols.has('interrupt_pending') ||
      OBSOLETE_SUBAGENT_COLUMNS.some(col => subagentCols.has(col)));

  const hasSubmissions = tableExists(db, 'subagent_submissions');
  const submissionCols = hasSubmissions ? tableColumns(db, 'subagent_submissions') : new Set<string>();
  const submissionsNeedsRebuild = hasSubmissions && submissionCols.has('workspace_report_json');

  const hasOutbox = tableExists(db, 'subagent_report_outbox');
  const outboxCols = hasOutbox ? tableColumns(db, 'subagent_report_outbox') : new Set<string>();
  const outboxNeedsRebuild = hasOutbox && outboxCols.has('role');

  const hasObsoleteTables = OBSOLETE_TABLES.some(table => tableExists(db, table));

  if (!subagentsNeedsRebuild && !submissionsNeedsRebuild && !outboxNeedsRebuild && !hasObsoleteTables) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const ts = now();

      // 1. Collect all agent IDs with evidence in LayerFS/staging tables before dropping them.
      const isolatedTableIds = new Set<string>();
      for (const table of ['subagent_staged_branches', 'subagent_finalizations', 'subagent_merge_events'] as const) {
        if (!tableExists(db, table)) continue;
        const rows = db.prepare(`SELECT DISTINCT agent_id FROM ${table}`).all() as Array<{ agent_id?: string }>;
        for (const r of rows) {
          if (r.agent_id) isolatedTableIds.add(String(r.agent_id));
        }
      }

      const pendingSubAgentIds = new Set<string>();
      if (hasSubmissions) {
        const rows = db
          .prepare(
            "SELECT DISTINCT agent_id FROM subagent_submissions WHERE status IN ('queued', 'submitting', 'active')",
          )
          .all() as Array<{ agent_id?: string }>;
        for (const r of rows) {
          if (r.agent_id) pendingSubAgentIds.add(String(r.agent_id));
        }
      }

      const retiredIsolatedIds = new Set<string>();
      const retiredV1Ids = new Set<string>();

      // 2. Rebuild `subagents` table using explicit column mappings.
      if (subagentsNeedsRebuild) {
        const existingRows = db.prepare('SELECT * FROM subagents').all() as DbRow[];
        db.exec('ALTER TABLE subagents RENAME TO subagents_migration_old');
        db.exec(SUBAGENTS_V2_SCHEMA);

        const insertStmt = db.prepare(
          `INSERT INTO subagents (
            id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
            parent_planning, delegated_task, delegated_request_id,
            parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
            description, prompt, model_id, reasoning_effort,
            status, last_idle_status, last_agent_message, result_summary, error,
            turn_count, report_request_id, reported_at, cleanup_pending, interrupt_pending,
            initialized, retired, created_at, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING`,
        );

        for (const old of existingRows) {
          const id = String(old.id);
          const ownerConversationId = String(old.owner_conversation_id);
          const prompt = String(old.prompt ?? '');
          const childRequestId = String(old.child_request_id ?? id);
          const oldStatus = optStr(old.status) ?? 'shutdown';
          const hasPendingSub = pendingSubAgentIds.has(id);
          const oldCleanup = Number(old.cleanup_pending ?? 0) !== 0;
          const oldInterrupt = Number(old.interrupt_pending ?? 0) !== 0;
          const wasActive =
            oldStatus === 'pending_init' ||
            oldStatus === 'running' ||
            Boolean(optStr(old.redirect_submission_id)) ||
            hasPendingSub;

          const isolated = isIsolatedRow(old, isolatedTableIds);

          if (isV1Subagents) {
            retiredV1Ids.add(id);
            if (isolated) retiredIsolatedIds.add(id);
            const safeTaskName = `legacy_${id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase() || 'task'}`;
            const cleanupPending = oldCleanup || oldInterrupt || wasActive ? 1 : 0;
            const reason = isolated ? DRY_RUN_RETIRE_REASON : V1_RETIRE_REASON;
            insertStmt.run(
              id,
              ownerConversationId,
              ownerConversationId,
              `/legacy/${id}`,
              '/root',
              safeTaskName,
              0,
              prompt,
              childRequestId,
              optStr(old.parent_request_id),
              optStr(old.outreach_origin) ?? 'unknown',
              optStr(old.child_conversation_id),
              optNum(old.child_native_id),
              childRequestId,
              String(old.description ?? safeTaskName),
              prompt,
              optStr(old.model_id),
              optStr(old.thinking_level) ?? optStr(old.reasoning_effort),
              'shutdown',
              optStr(old.last_idle_status) ?? 'interrupted',
              optStr(old.last_agent_message),
              optStr(old.result_summary),
              optStr(old.error) ?? reason,
              Number(old.turn_count ?? 1),
              String(old.report_request_id ?? reportRequestIdFor(id, 1)),
              optNum(old.reported_at) ?? ts,
              cleanupPending,
              0,
              Number(old.initialized ?? 0) !== 0 ? 1 : 0,
              1,
              Number(old.created_at ?? ts),
              optNum(old.started_at),
              optNum(old.ended_at) ?? ts,
            );
            continue;
          }

          if (isolated) {
            retiredIsolatedIds.add(id);
            const idleFallback =
              oldStatus === 'completed'
                ? 'completed'
                : oldStatus === 'errored'
                  ? 'errored'
                  : (optStr(old.last_idle_status) ?? 'interrupted');
            const cleanupPending = oldCleanup || oldInterrupt || wasActive ? 1 : 0;
            insertStmt.run(
              id,
              String(old.tree_id ?? ownerConversationId),
              ownerConversationId,
              String(old.agent_path),
              String(old.parent_agent_path ?? '/root'),
              String(old.task_name),
              Number(old.parent_planning ?? 0) !== 0 ? 1 : 0,
              String(old.delegated_task ?? prompt),
              String(old.delegated_request_id ?? childRequestId),
              optStr(old.parent_request_id),
              optStr(old.outreach_origin) ?? 'unknown',
              optStr(old.child_conversation_id),
              optNum(old.child_native_id),
              childRequestId,
              String(old.description ?? String(old.task_name)),
              prompt,
              optStr(old.model_id),
              optStr(old.reasoning_effort),
              'shutdown',
              idleFallback,
              optStr(old.last_agent_message),
              optStr(old.result_summary),
              optStr(old.error) ?? DRY_RUN_RETIRE_REASON,
              Number(old.turn_count ?? 1),
              String(old.report_request_id ?? reportRequestIdFor(id, 1)),
              optNum(old.reported_at) ?? ts,
              cleanupPending,
              0,
              Number(old.initialized ?? 0) !== 0 ? 1 : 0,
              1,
              Number(old.created_at ?? ts),
              optNum(old.started_at),
              optNum(old.ended_at) ?? ts,
            );
            continue;
          }

          // Shared V2 agent: preserve every runtime field verbatim.
          insertStmt.run(
            id,
            String(old.tree_id ?? ownerConversationId),
            ownerConversationId,
            String(old.agent_path),
            String(old.parent_agent_path ?? '/root'),
            String(old.task_name),
            Number(old.parent_planning ?? 0) !== 0 ? 1 : 0,
            String(old.delegated_task ?? prompt),
            String(old.delegated_request_id ?? childRequestId),
            optStr(old.parent_request_id),
            optStr(old.outreach_origin) ?? 'unknown',
            optStr(old.child_conversation_id),
            optNum(old.child_native_id),
            childRequestId,
            String(old.description ?? String(old.task_name)),
            prompt,
            optStr(old.model_id),
            optStr(old.reasoning_effort),
            oldStatus,
            optStr(old.last_idle_status),
            optStr(old.last_agent_message),
            optStr(old.result_summary),
            optStr(old.error),
            Number(old.turn_count ?? 1),
            String(old.report_request_id ?? reportRequestIdFor(id, 1)),
            optNum(old.reported_at),
            oldCleanup ? 1 : 0,
            oldInterrupt ? 1 : 0,
            Number(old.initialized ?? 0) !== 0 ? 1 : 0,
            Number(old.retired ?? 0) !== 0 ? 1 : 0,
            Number(old.created_at ?? ts),
            optNum(old.started_at),
            optNum(old.ended_at),
          );
        }

        db.exec('DROP TABLE subagents_migration_old');
      } else {
        // Even if `subagents` already had current columns, check if any rows were referenced in
        // leftover obsolete staging/merge tables (partially upgraded database).
        db.exec(SUBAGENTS_V2_SCHEMA);
        for (const id of isolatedTableIds) {
          const row = db.prepare('SELECT * FROM subagents WHERE id = ?').get(id) as DbRow | undefined;
          if (!row) continue;
          retiredIsolatedIds.add(id);
          const oldStatus = optStr(row.status) ?? 'shutdown';
          const wasActive =
            oldStatus === 'pending_init' ||
            oldStatus === 'running' ||
            pendingSubAgentIds.has(id);
          const cleanupPending =
            Number(row.cleanup_pending ?? 0) !== 0 ||
            Number(row.interrupt_pending ?? 0) !== 0 ||
            wasActive
              ? 1
              : 0;
          db.prepare(
            `UPDATE subagents
             SET status = 'shutdown',
                 retired = 1,
                 interrupt_pending = 0,
                 cleanup_pending = ?,
                 error = COALESCE(error, ?),
                 reported_at = COALESCE(reported_at, ?),
                 ended_at = COALESCE(ended_at, ?)
             WHERE id = ?`,
          ).run(cleanupPending, DRY_RUN_RETIRE_REASON, ts, ts, id);
        }
      }

      // 3. Migrate legacy `background_tasks` table if present.
      if (tableExists(db, 'background_tasks')) {
        db.exec(SUBAGENTS_V2_SCHEMA);
        const rows = db.prepare('SELECT * FROM background_tasks').all() as DbRow[];
        for (const old of rows) {
          const id = String(old.id);
          const ownerConversationId = String(old.owner_conversation_id);
          const safeTaskName = `legacy_${id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase() || 'task'}`;
          const prompt = String(old.prompt ?? '');
          const childRequestId = String(old.child_request_id ?? id);
          const oldStatus = optStr(old.status);
          const cleanupPending =
            Number(old.cleanup_pending ?? 0) !== 0 ||
            oldStatus === 'pending_init' ||
            oldStatus === 'running'
              ? 1
              : 0;
          db.prepare(
            `INSERT INTO subagents (
              id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
              parent_planning, delegated_task, delegated_request_id,
              parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
              description, prompt, model_id, reasoning_effort,
              status, last_idle_status, last_agent_message, result_summary, error,
              turn_count, report_request_id, reported_at, cleanup_pending, interrupt_pending,
              initialized, retired, created_at, started_at, ended_at
            ) VALUES (?, ?, ?, ?, '/root', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'shutdown', 'interrupted', ?, ?, ?, 1, ?, ?, ?, 0, 1, 1, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING`,
          ).run(
            id,
            ownerConversationId,
            ownerConversationId,
            `/legacy/${id}`,
            safeTaskName,
            prompt,
            childRequestId,
            optStr(old.parent_request_id),
            optStr(old.outreach_origin) ?? 'unknown',
            optStr(old.child_conversation_id),
            optNum(old.child_native_id),
            childRequestId,
            String(old.description ?? safeTaskName),
            prompt,
            optStr(old.result_summary),
            optStr(old.result_summary),
            optStr(old.error) ?? LEGACY_RETIRE_REASON,
            String(old.report_request_id ?? reportRequestIdFor(id, 1)),
            optNum(old.reported_at) ?? ts,
            cleanupPending,
            Number(old.created_at ?? ts),
            optNum(old.started_at),
            optNum(old.ended_at) ?? ts,
          );
        }
      }

      // 4. Rebuild `subagent_submissions` without `workspace_report_json`.
      if (submissionsNeedsRebuild) {
        db.exec('ALTER TABLE subagent_submissions RENAME TO subagent_submissions_migration_old');
        db.exec(SUBAGENTS_V2_SCHEMA);
        db.exec(
          `INSERT INTO subagent_submissions (
            seq, agent_id, submission_id, parent_request_id, message, kind, status,
            turn_number, pi_submitted, error, created_at, started_at, ended_at
          )
          SELECT
            seq, agent_id, submission_id, parent_request_id, message, kind, status,
            turn_number, pi_submitted, error, created_at, started_at, ended_at
          FROM subagent_submissions_migration_old`,
        );
        db.exec('DROP TABLE subagent_submissions_migration_old');
      }

      // 5. Rebuild `subagent_report_outbox` if it still has a V1 `role` column.
      if (outboxNeedsRebuild) {
        const legacyOutbox = db.prepare('SELECT * FROM subagent_report_outbox').all() as DbRow[];
        db.exec('ALTER TABLE subagent_report_outbox RENAME TO subagent_report_outbox_migration_old');
        db.exec(SUBAGENTS_V2_SCHEMA);
        for (const old of legacyOutbox) {
          db.prepare(
            `INSERT INTO subagent_report_outbox (
              report_request_id, agent_id, owner_conversation_id, turn_number,
              status, description, rendered_message, created_at, reported_at, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(report_request_id) DO NOTHING`,
          ).run(
            String(old.report_request_id),
            String(old.agent_id),
            String(old.owner_conversation_id),
            Number(old.turn_number ?? 1),
            String(old.status) === 'completed' ? 'completed' : 'errored',
            String(old.description ?? ''),
            String(old.rendered_message ?? ''),
            Number(old.created_at ?? ts),
            optNum(old.reported_at) ?? ts,
            optStr(old.note) ?? V1_RETIRE_REASON,
          );
        }
        db.exec('DROP TABLE subagent_report_outbox_migration_old');
      }

      // 6. Abort outstanding submissions and retire reports/mailbox/batches for all retired agents.
      const allRetiredIds = new Set<string>([...retiredIsolatedIds, ...retiredV1Ids]);
      if (allRetiredIds.size > 0) {
        const hasMailbox = tableExists(db, 'subagent_mailbox');
        const hasBatches = tableExists(db, 'subagent_mailbox_batches');
        const hasClaims = tableExists(db, 'subagent_mailbox_claims');
        const hasReports = tableExists(db, 'subagent_reports');
        const hasCurrentOutbox = tableExists(db, 'subagent_report_outbox');

        for (const id of allRetiredIds) {
          const reason = retiredIsolatedIds.has(id) ? DRY_RUN_RETIRE_REASON : V1_RETIRE_REASON;
          if (tableExists(db, 'subagent_submissions')) {
            db.prepare(
              `UPDATE subagent_submissions
               SET status = 'aborted',
                   error = COALESCE(error, ?),
                   ended_at = COALESCE(ended_at, ?)
               WHERE agent_id = ? AND status IN ('queued', 'submitting', 'active')`,
            ).run(reason, ts, id);
          }
          if (hasReports) {
            db.prepare(
              'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE agent_id = ?',
            ).run(ts, id);
          }
          if (hasCurrentOutbox) {
            db.prepare(
              `UPDATE subagent_report_outbox
               SET reported_at = COALESCE(reported_at, ?),
                   note = COALESCE(note, ?)
               WHERE agent_id = ? AND reported_at IS NULL`,
            ).run(ts, reason, id);
          }
          if (hasMailbox) {
            db.prepare(
              `UPDATE subagent_mailbox
               SET delivered_at = COALESCE(delivered_at, ?),
                   wake_parent = 0,
                   submission_id = COALESCE(submission_id, ?)
               WHERE delivered_at IS NULL AND (recipient_agent_id = ? OR sender_agent_id = ?)`,
            ).run(ts, reason, id, id);
          }
        }

        // Rebuild mixed pending batches from surviving messages without duplicating already admitted deliveries.
        if (hasBatches) {
          const pendingBatches = db
            .prepare("SELECT * FROM subagent_mailbox_batches WHERE status = 'pending'")
            .all() as DbRow[];
          for (const batch of pendingBatches) {
            const batchId = String(batch.batch_id);
            const recipientAgentId = String(batch.recipient_agent_id);
            let msgIds: string[] = [];
            try {
              const parsed = JSON.parse(String(batch.message_ids_json)) as unknown;
              if (Array.isArray(parsed)) {
                msgIds = parsed.filter((v): v is string => typeof v === 'string');
              }
            } catch {
              msgIds = [];
            }

            if (allRetiredIds.has(recipientAgentId)) {
              db.prepare(
                `UPDATE subagent_mailbox_batches
                 SET status = 'retired', delivered_at = COALESCE(delivered_at, ?)
                 WHERE batch_id = ?`,
              ).run(ts, batchId);
              if (hasClaims) {
                db.prepare('DELETE FROM subagent_mailbox_claims WHERE batch_id = ?').run(batchId);
              }
              continue;
            }

            if (!hasMailbox || msgIds.length === 0) continue;

            const placeholders = msgIds.map(() => '?').join(', ');
            const mailRows = (
              db
                .prepare(`SELECT * FROM subagent_mailbox WHERE message_id IN (${placeholders}) ORDER BY seq ASC`)
                .all(...msgIds) as DbRow[]
            ).map(toMailboxRecord);

            const hasRetiredMessage = mailRows.some(
              m => allRetiredIds.has(m.senderAgentId) || allRetiredIds.has(m.recipientAgentId),
            );
            if (!hasRetiredMessage) continue;

            const surviving = mailRows.filter(
              m =>
                !allRetiredIds.has(m.senderAgentId) &&
                !allRetiredIds.has(m.recipientAgentId) &&
                m.deliveredAt === null,
            );
            const removedIds = msgIds.filter(mid => !surviving.some(s => s.messageId === mid));

            if (surviving.length === 0) {
              db.prepare(
                `UPDATE subagent_mailbox_batches
                 SET status = 'retired', delivered_at = COALESCE(delivered_at, ?)
                 WHERE batch_id = ?`,
              ).run(ts, batchId);
              if (hasClaims) {
                db.prepare('DELETE FROM subagent_mailbox_claims WHERE batch_id = ?').run(batchId);
              }
              continue;
            }

            // Rebuild the pending batch in place (preserving batch_id and submission_id so any
            // already-admitted Pi delivery reconciles without duplicating).
            const nextIds = surviving.map(m => m.messageId);
            const nextRendered = renderCoalescedMailboxMessages(surviving);
            const nextMeta =
              optStr(batch.report_meta_json) !== null
                ? JSON.stringify(buildRebuiltReportMeta(surviving))
                : null;
            db.prepare(
              `UPDATE subagent_mailbox_batches
               SET message_ids_json = ?, rendered_payload = ?, report_meta_json = ?
               WHERE batch_id = ?`,
            ).run(JSON.stringify(nextIds), nextRendered, nextMeta, batchId);

            if (hasClaims && removedIds.length > 0) {
              const delClaim = db.prepare(
                'DELETE FROM subagent_mailbox_claims WHERE batch_id = ? AND message_id = ?',
              );
              for (const mid of removedIds) {
                delClaim.run(batchId, mid);
              }
            }
          }
        }
      }

      // 7. Drop obsolete LayerFS/staging tables in FK order and obsolete indexes.
      for (const table of OBSOLETE_TABLES) {
        db.exec(`DROP TABLE IF EXISTS ${table}`);
      }
      for (const index of OBSOLETE_INDEXES) {
        db.exec(`DROP INDEX IF EXISTS ${index}`);
      }

      // 8. Validate foreign keys before committing.
      const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new Error(`Tasks ledger migration foreign key violation (${fkViolations.length})`);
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
}
