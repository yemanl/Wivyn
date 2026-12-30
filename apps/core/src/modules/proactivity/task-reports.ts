import { taskReportKey } from '../../runtime/task-report.js';
import type { DatabaseSync } from 'node:sqlite';
import type { TaskApi, TaskContributor } from '../task/index.js';

export function taskTurnId({ agentId, turnNumber }: TaskContributor) {
  return `${agentId}:${turnNumber}`;
}

export function taskReportStore(db: DatabaseSync) {
  function recordTaskReport(key: string, turns: string[]) {
    const add = db.prepare('INSERT OR IGNORE INTO task_report_turns(turn_id,dedup_key) VALUES (?,?)');
    for (const turn of turns) add.run(turn, key);
  }

  function wasTaskHandled(turn: string) {
    return Boolean(
      db
        .prepare(`
      SELECT 1 FROM task_report_turns t JOIN proactive_ledger l USING (dedup_key)
      WHERE t.turn_id=? AND l.decision IN ('pending','delivered','buffered_digest','suppressed_muted')
      UNION ALL SELECT 1 FROM task_report_turns t JOIN digest_items d USING (dedup_key)
      WHERE t.turn_id=? LIMIT 1`)
        .get(turn, turn),
    );
  }

  function taskSubmissionRoutes(turn: string) {
    return db
      .prepare(`SELECT route FROM task_report_turns t JOIN outreach_routes r
      ON r.source='submission:' || t.dedup_key WHERE turn_id=?`)
      .all(turn)
      .map(row => JSON.parse(String(row.route)) as import('./schema.js').Route);
  }

  function taskClaimed(turn: string) {
    return Boolean(
      db
        .prepare(`
      SELECT 1 FROM briefing_versions WHERE key='terminal:' || ?
      UNION ALL SELECT 1 FROM briefing_pending_commits, json_each(payload_json, '$.terminalTasks')
      WHERE value=? LIMIT 1`)
        .get(turn, turn),
    );
  }

  // Only a stored report request can identify which turn an old agent-wide decision covered.
  function migrateTaskReports(tasks: TaskApi) {
    const rows = db
      .prepare(`SELECT id, dedup_key, conversation_id, request_id FROM proactive_ledger
      WHERE source_kind='task' AND dedup_key='task:' || source_id
      AND conversation_id IS NOT NULL AND request_id IS NOT NULL`)
      .all();
    for (const row of rows) {
      const conversationId = String(row.conversation_id);
      const requestId = String(row.request_id);
      const key = taskReportKey(conversationId, requestId);
      const old = String(row.dedup_key);
      db.prepare('UPDATE OR IGNORE proactive_ledger SET dedup_key=? WHERE id=?').run(key, row.id!);
      db.prepare('UPDATE proactive_dispatches SET dedup_key=? WHERE ledger_id=?').run(key, row.id!);
      db.prepare(`UPDATE OR IGNORE digest_items SET dedup_key=?
        WHERE dedup_key=? AND conversation_id=? AND request_id=?`).run(key, old, conversationId, requestId);
      db.prepare(
        `INSERT OR IGNORE INTO outreach_routes SELECT ?, route FROM outreach_routes WHERE source=?`,
      ).run('submission:' + key, 'submission:' + old);
      recordTaskReport(key, tasks.taskContributorsForReport(conversationId, requestId).map(taskTurnId));
    }

    // Migrate legacy pre-Chunk 3 terminal briefing claims (`terminal:<agentId>` in
    // `briefing_versions` and bare `<agentId>` entries in `briefing_pending_commits`)
    // to turn-scoped `<agentId>:<turnCount>` keys so historical claims are preserved
    // without suppressing future turns when an agent is reused.
    const legacyVersions = db
      .prepare(
        `SELECT key, version FROM briefing_versions
         WHERE key LIKE 'terminal:%' AND instr(substr(key, 10), ':') = 0`,
      )
      .all() as Array<{ key: string; version: string }>;
    const pendingCommits = db
      .prepare('SELECT briefing_id, payload_json FROM briefing_pending_commits')
      .all() as Array<{ briefing_id: string; payload_json: string }>;

    if (legacyVersions.length === 0 && pendingCommits.length === 0) return;

    const turnByAgentId = new Map<string, number>();
    let sinceMs = -1;
    let afterId: string | undefined;
    for (;;) {
      const batch = tasks.listTasksForBriefing({
        includeActive: true,
        order: 'asc',
        sinceMs,
        ...(afterId !== undefined ? { afterId } : {}),
        limit: 200,
      });
      for (const task of batch) {
        sinceMs = task.endedAt ?? task.startedAt ?? task.createdAt;
        afterId = task.id;
        turnByAgentId.set(task.id, task.turnCount);
      }
      if (batch.length < 200) break;
    }

    for (const row of legacyVersions) {
      const agentId = row.key.slice('terminal:'.length);
      const turnCount = turnByAgentId.get(agentId);
      if (turnCount === undefined) continue;
      const migratedKey = `terminal:${taskTurnId({ agentId, turnNumber: turnCount })}`;
      db.prepare('INSERT OR IGNORE INTO briefing_versions(key, version) VALUES (?, ?)').run(
        migratedKey,
        row.version,
      );
      db.prepare('DELETE FROM briefing_versions WHERE key = ?').run(row.key);
    }

    for (const row of pendingCommits) {
      const payload = JSON.parse(row.payload_json) as {
        versions?: Array<[string, string]>;
        terminalTasks?: string[];
      };
      let changed = false;
      if (Array.isArray(payload.versions)) {
        payload.versions = payload.versions.map(([k, v]) => {
          if (k.startsWith('terminal:') && !k.slice('terminal:'.length).includes(':')) {
            const agentId = k.slice('terminal:'.length);
            const turnCount = turnByAgentId.get(agentId);
            if (turnCount !== undefined) {
              changed = true;
              return [`terminal:${taskTurnId({ agentId, turnNumber: turnCount })}`, v];
            }
          }
          return [k, v];
        });
      }
      if (Array.isArray(payload.terminalTasks)) {
        payload.terminalTasks = payload.terminalTasks.map(entry => {
          if (!entry.includes(':')) {
            const turnCount = turnByAgentId.get(entry);
            if (turnCount !== undefined) {
              changed = true;
              return taskTurnId({ agentId: entry, turnNumber: turnCount });
            }
          }
          return entry;
        });
      }
      if (changed) {
        db.prepare('UPDATE briefing_pending_commits SET payload_json = ? WHERE briefing_id = ?').run(
          JSON.stringify(payload),
          row.briefing_id,
        );
      }
    }
  }

  return { recordTaskReport, wasTaskHandled, taskSubmissionRoutes, taskClaimed, migrateTaskReports };
}
