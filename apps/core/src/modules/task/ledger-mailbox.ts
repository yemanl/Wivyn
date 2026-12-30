import type { DatabaseSync } from 'node:sqlite';
import {
  type DbRow,
  type MailboxBatchDeliveryKind,
  type MailboxBatchRecord,
  type MailboxBatchReportMeta,
  type MailboxMessageKind,
  type MailboxMessageRecord,
  reportRequestIdFor,
  type SubagentFileChangeRecord,
  toFileChangeRecord,
  toMailboxBatchRecord,
  toMailboxRecord,
} from './ledger-schema.js';

// The unique message key reserves each row for one batch, including across restarts.
// Triggers cover retirement from the interruption and failure paths as well as ACKs.
export function installMailboxClaims(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subagent_mailbox_claims (
      message_id TEXT PRIMARY KEY REFERENCES subagent_mailbox(message_id) ON DELETE CASCADE,
      batch_id TEXT NOT NULL REFERENCES subagent_mailbox_batches(batch_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS mailbox_claim_batch ON subagent_mailbox_claims(batch_id);
    INSERT OR IGNORE INTO subagent_mailbox_claims
      SELECT m.message_id, b.batch_id FROM subagent_mailbox_batches b, json_each(b.message_ids_json) ids
      JOIN subagent_mailbox m ON m.message_id = ids.value
      WHERE b.status = 'pending' AND m.delivered_at IS NULL ORDER BY b.rowid;
    CREATE TRIGGER IF NOT EXISTS claim_mailbox_batch AFTER INSERT ON subagent_mailbox_batches
    WHEN NEW.status = 'pending' BEGIN
      INSERT INTO subagent_mailbox_claims(message_id, batch_id)
        SELECT m.message_id, NEW.batch_id FROM json_each(NEW.message_ids_json) ids
        JOIN subagent_mailbox m ON m.message_id = ids.value
        WHERE m.tree_id = NEW.tree_id AND m.recipient_agent_id = NEW.recipient_agent_id
          AND m.delivered_at IS NULL;
      SELECT CASE WHEN changes() != json_array_length(NEW.message_ids_json)
        THEN RAISE(ABORT, 'Mailbox rows unavailable') END;
    END;
    CREATE TRIGGER IF NOT EXISTS release_mailbox_batch AFTER UPDATE OF status ON subagent_mailbox_batches
    WHEN NEW.status != 'pending' BEGIN
      DELETE FROM subagent_mailbox_claims WHERE batch_id = NEW.batch_id;
    END;
  `);
}

export type EnqueueMailboxInput = {
  readonly messageId: string;
  readonly treeId: string;
  readonly recipientAgentId: string;
  readonly recipientPath: string;
  readonly senderAgentId: string;
  readonly senderPath: string;
  readonly kind: MailboxMessageKind;
  readonly body: string;
  readonly triggerTurn: boolean;
  readonly wakeParent: boolean;
  readonly subagentTurnNumber?: number | null | undefined;
  readonly originRequestId?: string | null | undefined;
  readonly routeKey?: string | null | undefined;
  readonly provenanceJson: string;
  readonly submissionId?: string | null | undefined;
};

export type CreateMailboxBatchInput = {
  readonly batchId: string;
  readonly treeId: string;
  readonly recipientAgentId: string;
  readonly deliveryKind: MailboxBatchDeliveryKind;
  readonly submissionId: string;
  readonly messageIds: readonly string[];
  readonly renderedPayload: string;
  readonly reportMeta?: MailboxBatchReportMeta | null | undefined;
};

export type RecordFileChangeInput = {
  readonly treeId: string;
  readonly ownerConversationId: string;
  readonly agentId: string;
  readonly agentPath: string;
  readonly turnNumber: number;
  readonly originRequestId: string | null;
  readonly filePath: string;
  readonly toolName: string;
  readonly parentEntryId: number | null;
};

export function createMailboxAndEvidenceStore(
  db: DatabaseSync,
  now: () => number,
  inTransaction: <T>(fn: () => T) => T,
) {
  function enqueueMailboxMessage(input: EnqueueMailboxInput): {
    readonly record: MailboxMessageRecord;
    readonly inserted: boolean;
  } {
    const ts = now();
    return inTransaction(() => {
      const existing = db
        .prepare('SELECT * FROM subagent_mailbox WHERE message_id = ?')
        .get(input.messageId) as DbRow | undefined;
      if (existing) return { record: toMailboxRecord(existing), inserted: false };
      db.prepare(
        `INSERT INTO subagent_mailbox (
          message_id, tree_id, recipient_agent_id, recipient_path,
          sender_agent_id, sender_path, kind, body,
          trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
          route_key, provenance_json, delivered_at, submission_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      ).run(
        input.messageId,
        input.treeId,
        input.recipientAgentId,
        input.recipientPath,
        input.senderAgentId,
        input.senderPath,
        input.kind,
        input.body,
        input.triggerTurn ? 1 : 0,
        input.wakeParent ? 1 : 0,
        input.subagentTurnNumber ?? null,
        input.originRequestId ?? null,
        input.routeKey ?? null,
        input.provenanceJson,
        input.submissionId ?? null,
        ts,
      );
      const inserted = db
        .prepare('SELECT * FROM subagent_mailbox WHERE message_id = ?')
        .get(input.messageId) as DbRow;
      return { record: toMailboxRecord(inserted), inserted: true };
    });
  }

  function getMailboxMessage(messageId: string): MailboxMessageRecord | undefined {
    const row = db
      .prepare('SELECT * FROM subagent_mailbox WHERE message_id = ?')
      .get(messageId) as DbRow | undefined;
    return row ? toMailboxRecord(row) : undefined;
  }

  function getMailboxMessagesByIds(messageIds: readonly string[]): MailboxMessageRecord[] {
    if (messageIds.length === 0) return [];
    const placeholders = messageIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT * FROM subagent_mailbox
         WHERE message_id IN (${placeholders})
         ORDER BY seq ASC`,
      )
      .all(...messageIds) as DbRow[];
    return rows.map(toMailboxRecord);
  }

  function listUndeliveredMailbox(
    treeId: string,
    recipientAgentId: string,
    options?: { readonly kinds?: readonly MailboxMessageKind[] | undefined },
  ): MailboxMessageRecord[] {
    if (options?.kinds && options.kinds.length > 0) {
      const placeholders = options.kinds.map(() => '?').join(', ');
      const rows = db
        .prepare(
          `SELECT * FROM subagent_mailbox
           WHERE tree_id = ? AND recipient_agent_id = ? AND delivered_at IS NULL
           AND message_id NOT IN (SELECT message_id FROM subagent_mailbox_claims)
             AND kind IN (${placeholders})
           ORDER BY seq ASC`,
        )
        .all(treeId, recipientAgentId, ...options.kinds) as DbRow[];
      return rows.map(toMailboxRecord);
    }
    const rows = db
      .prepare(
        `SELECT * FROM subagent_mailbox
         WHERE tree_id = ? AND recipient_agent_id = ? AND delivered_at IS NULL
           AND message_id NOT IN (SELECT message_id FROM subagent_mailbox_claims)
         ORDER BY seq ASC`,
      )
      .all(treeId, recipientAgentId) as DbRow[];
    return rows.map(toMailboxRecord);
  }

  function hasUndeliveredMailbox(treeId: string, recipientAgentId: string): boolean {
    const row = db
      .prepare(
        `SELECT 1 AS found FROM subagent_mailbox
         WHERE tree_id = ? AND recipient_agent_id = ? AND delivered_at IS NULL
         LIMIT 1`,
      )
      .get(treeId, recipientAgentId) as { found?: number } | undefined;
    return Boolean(row?.found);
  }

  function listTreesWithPendingParentWake(): string[] {
    const rows = db
      .prepare(
        `SELECT DISTINCT tree_id FROM (
           SELECT tree_id, seq AS ord FROM subagent_mailbox
           WHERE wake_parent = 1 AND delivered_at IS NULL
           UNION ALL
           SELECT tree_id, created_at AS ord FROM subagent_mailbox_batches
           WHERE delivery_kind = 'parent_wake' AND status = 'pending'
         )
         ORDER BY ord ASC`,
      )
      .all() as Array<{ tree_id: string }>;
    return rows.map(r => r.tree_id);
  }

  function listPendingParentWakeMessages(treeId: string): MailboxMessageRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_mailbox
         WHERE tree_id = ? AND recipient_agent_id = ? AND wake_parent = 1 AND delivered_at IS NULL
         ORDER BY seq ASC`,
      )
      .all(treeId, treeId) as DbRow[];
    return rows.map(toMailboxRecord);
  }

  function markMailboxDelivered(
    messageIds: readonly string[],
    submissionId?: string | null,
  ): number {
    if (messageIds.length === 0) return 0;
    const ts = now();
    return inTransaction(() => {
      let updated = 0;
      const stmt = db.prepare(
        `UPDATE subagent_mailbox
         SET delivered_at = COALESCE(delivered_at, ?),
             submission_id = COALESCE(?, submission_id)
         WHERE message_id = ? AND delivered_at IS NULL`,
      );
      for (const id of messageIds) {
        const res = stmt.run(ts, submissionId ?? null, id);
        updated += Number(res.changes);
      }
      return updated;
    });
  }

  /** Durably retires suppressed mailbox rows (e.g., cancelled origin, shutdown sender, archived parent). */
  function retireMailboxMessages(messageIds: readonly string[], reason: string): number {
    if (messageIds.length === 0) return 0;
    const ts = now();
    return inTransaction(() => {
      let updated = 0;
      const stmt = db.prepare(
        `UPDATE subagent_mailbox
         SET delivered_at = COALESCE(delivered_at, ?),
             wake_parent = 0,
             submission_id = ?
         WHERE message_id = ? AND delivered_at IS NULL`,
      );
      for (const id of messageIds) {
        const res = stmt.run(ts, reason, id);
        updated += Number(res.changes);
      }
      return updated;
    });
  }

  function createMailboxBatch(input: CreateMailboxBatchInput): {
    readonly record: MailboxBatchRecord;
    readonly inserted: boolean;
  } {
    const ts = now();
    return inTransaction(() => {
      const existing = db
        .prepare('SELECT * FROM subagent_mailbox_batches WHERE batch_id = ? OR submission_id = ? LIMIT 1')
        .get(input.batchId, input.submissionId) as DbRow | undefined;
      if (existing) return { record: toMailboxBatchRecord(existing), inserted: false };
      db.prepare(
        `INSERT INTO subagent_mailbox_batches (
          batch_id, tree_id, recipient_agent_id, delivery_kind, submission_id,
          message_ids_json, rendered_payload, report_meta_json, status, created_at, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      ).run(
        input.batchId,
        input.treeId,
        input.recipientAgentId,
        input.deliveryKind,
        input.submissionId,
        JSON.stringify([...input.messageIds]),
        input.renderedPayload,
        input.reportMeta ? JSON.stringify(input.reportMeta) : null,
        ts,
      );
      const inserted = db
        .prepare('SELECT * FROM subagent_mailbox_batches WHERE batch_id = ?')
        .get(input.batchId) as DbRow;
      return { record: toMailboxBatchRecord(inserted), inserted: true };
    });
  }

  function getMailboxBatchBySubmission(submissionId: string): MailboxBatchRecord | undefined {
    const row = db
      .prepare('SELECT * FROM subagent_mailbox_batches WHERE submission_id = ?')
      .get(submissionId) as DbRow | undefined;
    return row ? toMailboxBatchRecord(row) : undefined;
  }

  function listPendingMailboxBatches(filter?: {
    readonly treeId?: string | undefined;
    readonly recipientAgentId?: string | undefined;
    readonly deliveryKind?: MailboxBatchDeliveryKind | undefined;
  }): MailboxBatchRecord[] {
    const clauses = ["status = 'pending'"];
    const params: Array<string> = [];
    if (filter?.treeId !== undefined) {
      clauses.push('tree_id = ?');
      params.push(filter.treeId);
    }
    if (filter?.recipientAgentId !== undefined) {
      clauses.push('recipient_agent_id = ?');
      params.push(filter.recipientAgentId);
    }
    if (filter?.deliveryKind !== undefined) {
      clauses.push('delivery_kind = ?');
      params.push(filter.deliveryKind);
    }
    const rows = db
      .prepare(
        `SELECT * FROM subagent_mailbox_batches
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(...params) as DbRow[];
    return rows.map(toMailboxBatchRecord);
  }

  /**
   * Atomically marks a durable delivery batch `delivered`, acknowledges every exact mailbox row
   * in that batch, and marks `FINAL_ANSWER` senders reported (H2).
   */
  function acknowledgeMailboxBatch(
    batchId: string,
    options?: { readonly markReported?: boolean | undefined; readonly joinedWrite?: boolean },
  ): boolean {
    const ts = now();
    return inTransaction(() => {
      const row = db
        .prepare('SELECT * FROM subagent_mailbox_batches WHERE batch_id = ?')
        .get(batchId) as DbRow | undefined;
      if (!row) return false;
      const batch = toMailboxBatchRecord(row);
      if (batch.status === 'retired') return false;
      if (batch.status === 'pending') {
        db.prepare(
          `UPDATE subagent_mailbox_batches
           SET status = 'delivered', delivered_at = COALESCE(delivered_at, ?)
           WHERE batch_id = ?`,
        ).run(ts, batchId);
      }

      const markMsg = db.prepare(
        `UPDATE subagent_mailbox
         SET delivered_at = COALESCE(delivered_at, ?),
             submission_id = ?
         WHERE message_id = ?`,
      );
      for (const id of batch.messageIds) {
        markMsg.run(ts, batch.submissionId, id);
      }

      if (batch.deliveryKind === 'passive_write' && batch.recipientAgentId !== batch.treeId) {
        const markChildMsgTurn = db.prepare(
          `UPDATE subagent_mailbox
           SET subagent_turn_number = (
             SELECT CASE WHEN status IN ('pending_init', 'running') THEN turn_count ELSE turn_count + 1 END
             FROM subagents WHERE id = recipient_agent_id
           )
           WHERE message_id = ? AND kind = 'MESSAGE'`,
        );
        for (const id of batch.messageIds) {
          markChildMsgTurn.run(id);
        }
      }

      // A queued follow-up admitted while the original child is running joins
      // that turn. A passive write is consumed here and must never be promoted.
      if (batch.deliveryKind === 'child_turn') {
        db.prepare(`UPDATE subagent_submissions SET pi_submitted = 1,
            turn_number = (SELECT turn_count FROM subagents WHERE id = agent_id),
            status = CASE WHEN ? THEN 'completed' ELSE status END,
            ended_at = CASE WHEN ? THEN ? ELSE ended_at END
          WHERE agent_id = ? AND submission_id = ? AND status = 'queued'`)
          .run(options?.joinedWrite ? 1 : 0, options?.joinedWrite ? 1 : 0, ts, batch.recipientAgentId, batch.submissionId);
        db.prepare(`UPDATE subagent_mailbox SET subagent_turn_number =
          (SELECT turn_number FROM subagent_submissions WHERE agent_id = ? AND submission_id = ?)
          WHERE submission_id = ? AND kind = 'NEW_TASK' AND recipient_agent_id = ?`)
          .run(batch.recipientAgentId, batch.submissionId, batch.submissionId, batch.recipientAgentId);
      }

      if (options?.markReported) {
        const msgs = getMailboxMessagesByIds(batch.messageIds);
        for (const msg of msgs) {
          if (msg.kind !== 'FINAL_ANSWER') continue;
          const targetReportId =
            msg.subagentTurnNumber !== null
              ? reportRequestIdFor(msg.senderAgentId, msg.subagentTurnNumber)
              : reportRequestIdFor(msg.senderAgentId, 1);
          db.prepare(
            'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE report_request_id = ?',
          ).run(ts, targetReportId);
          db.prepare(
            `UPDATE subagents SET reported_at = COALESCE(reported_at, ?)
             WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL
               AND (? IS NULL OR turn_count = ?)`,
          ).run(ts, msg.senderAgentId, msg.subagentTurnNumber, msg.subagentTurnNumber);
        }
      }
      return true;
    });
  }

  function retireMailboxBatch(
    batchId: string,
    reason: string,
    options?: { readonly retireMessages?: boolean | undefined; readonly markReportedNote?: string | undefined },
  ): boolean {
    const ts = now();
    return inTransaction(() => {
      const row = db
        .prepare('SELECT * FROM subagent_mailbox_batches WHERE batch_id = ?')
        .get(batchId) as DbRow | undefined;
      if (!row) return false;
      const batch = toMailboxBatchRecord(row);
      if (batch.status !== 'pending') return false;
      db.prepare(
        `UPDATE subagent_mailbox_batches
         SET status = 'retired', delivered_at = COALESCE(delivered_at, ?)
         WHERE batch_id = ?`,
      ).run(ts, batchId);

      if (options?.retireMessages) {
        const stmt = db.prepare(
          `UPDATE subagent_mailbox
           SET delivered_at = COALESCE(delivered_at, ?),
               wake_parent = 0,
               submission_id = ?
           WHERE message_id = ? AND delivered_at IS NULL`,
        );
        for (const id of batch.messageIds) {
          stmt.run(ts, reason, id);
        }
        if (options.markReportedNote) {
          const msgs = getMailboxMessagesByIds(batch.messageIds);
          for (const msg of msgs) {
            if (msg.kind !== 'FINAL_ANSWER') continue;
            const targetReportId =
              msg.subagentTurnNumber !== null
                ? reportRequestIdFor(msg.senderAgentId, msg.subagentTurnNumber)
                : reportRequestIdFor(msg.senderAgentId, 1);
            db.prepare(
              'UPDATE subagent_reports SET reported_at = COALESCE(reported_at, ?) WHERE report_request_id = ?',
            ).run(ts, targetReportId);
            db.prepare(
              `UPDATE subagents SET reported_at = COALESCE(reported_at, ?), error = COALESCE(error, ?)
               WHERE id = ? AND status IN ('completed', 'errored') AND reported_at IS NULL`,
            ).run(ts, options.markReportedNote, msg.senderAgentId);
          }
        }
      }
      return true;
    });
  }

  function deletePendingMailboxBatch(batchId: string): boolean {
    const res = db
      .prepare("DELETE FROM subagent_mailbox_batches WHERE batch_id = ? AND status = 'pending'")
      .run(batchId);
    return Number(res.changes) > 0;
  }

  function listMailboxByTree(treeId: string, limit = 200): MailboxMessageRecord[] {
    const rows = db
      .prepare('SELECT * FROM subagent_mailbox WHERE tree_id = ? ORDER BY seq ASC LIMIT ?')
      .all(treeId, limit) as DbRow[];
    return rows.map(toMailboxRecord);
  }

  function recordSubagentFileChange(input: RecordFileChangeInput): SubagentFileChangeRecord {
    const ts = now();
    const res = db
      .prepare(
        `INSERT INTO subagent_file_changes (
          tree_id, owner_conversation_id, agent_id, agent_path,
          turn_number, origin_request_id, file_path, tool_name, parent_entry_id, changed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.treeId,
        input.ownerConversationId,
        input.agentId,
        input.agentPath,
        input.turnNumber,
        input.originRequestId,
        input.filePath,
        input.toolName,
        input.parentEntryId,
        ts,
      );
    const row = db
      .prepare('SELECT * FROM subagent_file_changes WHERE id = ?')
      .get(Number(res.lastInsertRowid)) as DbRow;
    return toFileChangeRecord(row);
  }

  function listFileChangesByRequest(
    ownerConversationId: string,
    originRequestId: string,
  ): SubagentFileChangeRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_file_changes
         WHERE owner_conversation_id = ? AND origin_request_id = ?
         ORDER BY id ASC`,
      )
      .all(ownerConversationId, originRequestId) as DbRow[];
    return rows.map(toFileChangeRecord);
  }

  function listFileChangesByAgentTurn(
    agentId: string,
    turnNumber: number,
  ): SubagentFileChangeRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM subagent_file_changes
         WHERE agent_id = ? AND turn_number = ?
         ORDER BY id ASC`,
      )
      .all(agentId, turnNumber) as DbRow[];
    return rows.map(toFileChangeRecord);
  }

  return {
    enqueueMailboxMessage,
    getMailboxMessage,
    getMailboxMessagesByIds,
    listUndeliveredMailbox,
    hasUndeliveredMailbox,
    listTreesWithPendingParentWake,
    listPendingParentWakeMessages,
    markMailboxDelivered,
    retireMailboxMessages,
    createMailboxBatch,
    getMailboxBatchBySubmission,
    listPendingMailboxBatches,
    acknowledgeMailboxBatch,
    retireMailboxBatch,
    deletePendingMailboxBatch,
    listMailboxByTree,
    recordSubagentFileChange,
    finishShellObservation(id: number, parentEntryId: number) {
      db.prepare("UPDATE subagent_file_changes SET parent_entry_id = ? WHERE id = ? AND file_path = ''")
        .run(parentEntryId, id);
    },
    listFileChangesByRequest,
    listFileChangesByAgentTurn,
  };
}
