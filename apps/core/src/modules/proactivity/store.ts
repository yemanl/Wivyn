import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { ModuleError, type Notice } from '@wivyn/protocol';
import {
  type Briefing,
  type BriefingCursorRecord,
  type BriefingKind,
  type BriefingOutcome,
  type BriefingSections,
  type DeliveryChannel,
  DIGEST_MAX_AGE_MS,
  type DigestItem,
  type DigestItemRecord,
  type DigestItemStatus,
  type DigestSourceKind,
  MAX_BODY_PREVIEW_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  type OverrideScopeKind,
  type PendingBriefingCommitRecord,
  PROACTIVITY_SCHEMA,
  type ProactiveDispatchRecord,
  type ProactiveLedgerEntry,
  type ProactivityDecision,
  type ProactivityOverride,
  type ProactivityPreferences,
  type ProactivityPreferencesPatch,
  type ProactivitySourceKind,
  type ProactivityUrgency,
  type SetOverrideInput,
  type TelegramDispatchPayload,
} from './schema.js';
import {
  type DbRow,
  ensureProactivityColumns,
  normalizeScopeId,
  optNum,
  optStr,
  parseOptionalTimestamp,
  parseSnapshotHashes,
  toBriefing,
  toDigestItem,
  toDigestItemRecord,
  toDispatchRecord,
  toLedgerEntry,
  toOverride,
  toPreferences,
} from './store-helpers.js';
import { assertValidTimeZone, defaultTimeZone, startOfDayMsInTimeZone } from './time.js';

export async function openProactivityStore(directory: string, now: () => number) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'proactivity.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(PROACTIVITY_SCHEMA);

  ensureProactivityColumns(db);

  // Ensure singleton preferences row exists.
  const existingPrefs = db.prepare('SELECT id FROM proactivity_preferences WHERE id = 1').get();
  if (!existingPrefs) {
    db.prepare(
      `INSERT INTO proactivity_preferences (
        id, quiet_enabled, quiet_start_minute, quiet_end_minute, timezone,
        max_per_hour, max_per_day, default_delivery,
        briefing_morning_enabled, briefing_morning_minute,
        briefing_evening_enabled, briefing_evening_minute,
        briefing_delivery, updated_at
      ) VALUES (1, 1, 1380, 480, ?, 4, 16, 'desktop', 1, 510, 0, 1140, 'default', ?)`,
    ).run(defaultTimeZone(), now());
  }

  let txDepth = 0;

  function inTransaction<T>(fn: () => T): T {
    if (txDepth === 0) {
      db.exec('BEGIN IMMEDIATE');
      txDepth = 1;
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      } finally {
        txDepth = 0;
      }
    }
    const sp = `sp_proact_${txDepth}`;
    db.exec(`SAVEPOINT ${sp}`);
    txDepth += 1;
    try {
      const value = fn();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return value;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // Ignore rollback failure.
      }
      throw error;
    } finally {
      txDepth -= 1;
    }
  }

  function getPreferences(): ProactivityPreferences {
    const row = db.prepare('SELECT * FROM proactivity_preferences WHERE id = 1').get() as DbRow;
    return toPreferences(row);
  }

  function pruneExpiredOverrides(nowMs: number): void {
    db.prepare('DELETE FROM proactivity_overrides WHERE muted_until IS NOT NULL AND muted_until <= ?').run(
      nowMs,
    );
  }

  function listOverrides(nowMs = now()): ProactivityOverride[] {
    pruneExpiredOverrides(nowMs);
    const rows = db
      .prepare('SELECT * FROM proactivity_overrides ORDER BY scope_kind ASC, scope_id ASC LIMIT 200')
      .all() as DbRow[];
    return rows.map(toOverride);
  }

  function getActiveOverride(
    scopeKind: OverrideScopeKind,
    scopeId: string,
    nowMs = now(),
  ): ProactivityOverride | undefined {
    const row = db
      .prepare('SELECT * FROM proactivity_overrides WHERE scope_kind = ? AND scope_id = ?')
      .get(scopeKind, scopeId) as DbRow | undefined;
    if (!row) return undefined;
    const mutedUntil = optNum(row.muted_until);
    if (mutedUntil !== null && mutedUntil <= nowMs) {
      db.prepare('DELETE FROM proactivity_overrides WHERE scope_kind = ? AND scope_id = ?').run(
        scopeKind,
        scopeId,
      );
      return undefined;
    }
    return toOverride(row);
  }

  function setOverride(input: SetOverrideInput): ProactivityOverride {
    const ts = now();
    const scopeId = normalizeScopeId(input.scopeKind, input.scopeId);
    const mutedUntil = parseOptionalTimestamp(input.mutedUntil);
    const deliveryChannel = input.deliveryChannel ?? null;
    db.prepare(
      `INSERT INTO proactivity_overrides (scope_kind, scope_id, mode, delivery_channel, muted_until, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope_kind, scope_id) DO UPDATE SET
         mode = excluded.mode,
         delivery_channel = excluded.delivery_channel,
         muted_until = excluded.muted_until,
         updated_at = excluded.updated_at`,
    ).run(input.scopeKind, scopeId, input.mode, deliveryChannel, mutedUntil, ts);
    const row = db
      .prepare('SELECT * FROM proactivity_overrides WHERE scope_kind = ? AND scope_id = ?')
      .get(input.scopeKind, scopeId) as DbRow;
    return toOverride(row);
  }

  function removeOverride(scopeKind: OverrideScopeKind, rawScopeId: string): boolean {
    const scopeId = normalizeScopeId(scopeKind, rawScopeId);
    const res = db
      .prepare('DELETE FROM proactivity_overrides WHERE scope_kind = ? AND scope_id = ?')
      .run(scopeKind, scopeId);
    return Number(res.changes) > 0;
  }

  function updatePreferences(patch: ProactivityPreferencesPatch): ProactivityPreferences {
    return inTransaction(() => {
      const current = getPreferences();
      const nextQuietEnabled = patch.quietHours?.enabled ?? current.quietHours.enabled;
      const nextQuietStart = patch.quietHours?.startMinute ?? current.quietHours.startMinute;
      const nextQuietEnd = patch.quietHours?.endMinute ?? current.quietHours.endMinute;
      const nextTimezone =
        patch.quietHours?.timezone !== undefined
          ? assertValidTimeZone(patch.quietHours.timezone)
          : current.quietHours.timezone;
      const nextMaxPerHour = patch.maxPerHour ?? current.maxPerHour;
      const nextMaxPerDay = patch.maxPerDay ?? current.maxPerDay;
      const nextDefaultDelivery = patch.defaultDelivery ?? current.defaultDelivery;
      const nextMorningEnabled = patch.briefings?.morningEnabled ?? current.briefings.morningEnabled;
      const nextMorningMinute = patch.briefings?.morningMinute ?? current.briefings.morningMinute;
      const nextEveningEnabled = patch.briefings?.eveningEnabled ?? current.briefings.eveningEnabled;
      const nextEveningMinute = patch.briefings?.eveningMinute ?? current.briefings.eveningMinute;
      const nextBriefingDelivery = patch.briefings?.delivery ?? current.briefings.delivery;

      if (
        !Number.isInteger(nextQuietStart) ||
        nextQuietStart < 0 ||
        nextQuietStart > 1439 ||
        !Number.isInteger(nextQuietEnd) ||
        nextQuietEnd < 0 ||
        nextQuietEnd > 1439 ||
        !Number.isInteger(nextMorningMinute) ||
        nextMorningMinute < 0 ||
        nextMorningMinute > 1439 ||
        !Number.isInteger(nextEveningMinute) ||
        nextEveningMinute < 0 ||
        nextEveningMinute > 1439
      ) {
        throw new ModuleError('invalid_minute_of_day');
      }
      if (
        !Number.isInteger(nextMaxPerHour) ||
        nextMaxPerHour < 0 ||
        nextMaxPerHour > 100 ||
        !Number.isInteger(nextMaxPerDay) ||
        nextMaxPerDay < 0 ||
        nextMaxPerDay > 500
      ) {
        throw new ModuleError('invalid_budget_limit');
      }

      const ts = now();
      db.prepare(
        `UPDATE proactivity_preferences SET
          quiet_enabled = ?,
          quiet_start_minute = ?,
          quiet_end_minute = ?,
          timezone = ?,
          max_per_hour = ?,
          max_per_day = ?,
          default_delivery = ?,
          briefing_morning_enabled = ?,
          briefing_morning_minute = ?,
          briefing_evening_enabled = ?,
          briefing_evening_minute = ?,
          briefing_delivery = ?,
          updated_at = ?
        WHERE id = 1`,
      ).run(
        nextQuietEnabled ? 1 : 0,
        nextQuietStart,
        nextQuietEnd,
        nextTimezone,
        nextMaxPerHour,
        nextMaxPerDay,
        nextDefaultDelivery,
        nextMorningEnabled ? 1 : 0,
        nextMorningMinute,
        nextEveningEnabled ? 1 : 0,
        nextEveningMinute,
        nextBriefingDelivery,
        ts,
      );

      if (patch.removeOverrides) {
        for (const rm of patch.removeOverrides) {
          removeOverride(rm.scopeKind, rm.scopeId);
        }
      }
      if (patch.setOverrides) {
        for (const ov of patch.setOverrides) {
          setOverride(ov);
        }
      }

      return getPreferences();
    });
  }

  function countBudgetUsage(nowMs: number, timeZone: string): { hourUsed: number; dayUsed: number } {
    const hourCutoff = nowMs - 3_600_000;
    const dayStart = startOfDayMsInTimeZone(nowMs, timeZone);
    const budgetPred = `(
      (decision = 'delivered' AND counts_toward_budget = 1)
      OR (decision = 'pending' AND id IN (SELECT ledger_id FROM proactive_dispatches WHERE counts_toward_budget = 1))
    )`;
    const hourRow = db
      .prepare(`SELECT COUNT(*) AS count FROM proactive_ledger WHERE ${budgetPred} AND created_at > ?`)
      .get(hourCutoff) as { count: number } | undefined;
    const dayRow = db
      .prepare(`SELECT COUNT(*) AS count FROM proactive_ledger WHERE ${budgetPred} AND created_at >= ?`)
      .get(dayStart) as { count: number } | undefined;
    return {
      hourUsed: Number(hourRow?.count ?? 0),
      dayUsed: Number(dayRow?.count ?? 0),
    };
  }

  function findTerminalLedgerByDedupKey(dedupKey: string): ProactiveLedgerEntry | undefined {
    const row = db
      .prepare(
        `SELECT * FROM proactive_ledger
         WHERE dedup_key = ? AND decision IN ('delivered', 'buffered_digest')
         LIMIT 1`,
      )
      .get(dedupKey) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function findTerminalOrPendingLedgerByDedupKey(dedupKey: string): ProactiveLedgerEntry | undefined {
    const row = db
      .prepare(
        `SELECT * FROM proactive_ledger
         WHERE dedup_key = ? AND decision IN ('pending', 'delivered', 'buffered_digest')
         LIMIT 1`,
      )
      .get(dedupKey) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function hasMutedLedgerByDedupKey(dedupKey: string): boolean {
    const row = db
      .prepare(
        `SELECT 1 FROM proactive_ledger WHERE dedup_key = ? AND decision = 'suppressed_muted' LIMIT 1`,
      )
      .get(dedupKey);
    return Boolean(row);
  }

  function hasAnyLedgerEntryForDedupKey(dedupKey: string): boolean {
    const row = db
      .prepare('SELECT 1 FROM proactive_ledger WHERE dedup_key = ? LIMIT 1')
      .get(dedupKey);
    return Boolean(row);
  }

  function findLatestLedgerByDedupKey(dedupKey: string): ProactiveLedgerEntry | undefined {
    const row = db
      .prepare(
        `SELECT * FROM proactive_ledger
         WHERE dedup_key = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(dedupKey) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function findRecentDeferredQuietLedger(
    dedupKey: string,
    windowStartMs: number,
  ): ProactiveLedgerEntry | undefined {
    const row = db
      .prepare(
        `SELECT * FROM proactive_ledger
         WHERE dedup_key = ? AND decision = 'deferred_quiet' AND created_at >= ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(dedupKey, windowStartMs) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function wasRoutineRunHandled(automationId: string, runId: string): boolean {
    const dedupKey = `routine:${automationId}:${runId}`;
    const ledgerRow = db
      .prepare(
        `SELECT 1 FROM proactive_ledger
         WHERE dedup_key = ? AND decision IN ('pending', 'delivered', 'buffered_digest', 'suppressed_muted')
         LIMIT 1`,
      )
      .get(dedupKey);
    if (ledgerRow) return true;
    const digestRow = db
      .prepare('SELECT 1 FROM digest_items WHERE dedup_key = ? LIMIT 1')
      .get(dedupKey);
    return Boolean(digestRow);
  }

  function wasTaskHandled(taskId: string): boolean {
    const dedupKey = `task:${taskId}`;
    const ledgerRow = db
      .prepare(
        `SELECT 1 FROM proactive_ledger
         WHERE dedup_key = ? AND decision IN ('buffered_digest', 'suppressed_muted')
         LIMIT 1`,
      )
      .get(dedupKey);
    if (ledgerRow) return true;
    const digestRow = db
      .prepare("SELECT 1 FROM digest_items WHERE source_kind = 'task' AND source_id = ? LIMIT 1")
      .get(taskId);
    return Boolean(digestRow);
  }

  function insertLedgerRow(input: {
    id?: string;
    dedupKey: string;
    sourceKind: ProactivitySourceKind;
    sourceId: string;
    topic: string | null;
    urgency: ProactivityUrgency;
    decision: ProactivityDecision;
    reason: string;
    channelsAttempted: readonly DeliveryChannel[];
    channelsDelivered: readonly DeliveryChannel[];
    countsTowardBudget: boolean;
    conversationId: string | null;
    requestId: string | null;
    title: string;
    bodyPreview: string | null;
    createdAt: number;
  }): ProactiveLedgerEntry {
    const id = input.id ?? randomUUID();
    const title = input.title.slice(0, MAX_TITLE_CHARS) || '(untitled)';
    const bodyPreview =
      input.bodyPreview === null ? null : input.bodyPreview.slice(0, MAX_BODY_PREVIEW_CHARS);
    db.prepare(
      `INSERT INTO proactive_ledger (
        id, dedup_key, source_kind, source_id, topic, urgency, decision, reason,
        channels_attempted_json, channels_delivered_json, counts_toward_budget,
        conversation_id, request_id, title, body_preview, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.dedupKey,
      input.sourceKind,
      input.sourceId,
      input.topic,
      input.urgency,
      input.decision,
      input.reason,
      JSON.stringify(input.channelsAttempted),
      JSON.stringify(input.channelsDelivered),
      input.countsTowardBudget ? 1 : 0,
      input.conversationId,
      input.requestId,
      title,
      bodyPreview,
      input.createdAt,
    );
    return toLedgerEntry(db.prepare('SELECT * FROM proactive_ledger WHERE id = ?').get(id) as DbRow);
  }

  function updateLedgerDelivery(
    id: string,
    update: {
      channelsDelivered: readonly DeliveryChannel[];
      decision?: ProactivityDecision;
      reason?: string;
      countsTowardBudget?: boolean;
    },
  ): ProactiveLedgerEntry | undefined {
    const sets = ['channels_delivered_json = ?'];
    const params: SQLInputValue[] = [JSON.stringify(update.channelsDelivered)];
    if (update.decision !== undefined) {
      sets.push('decision = ?');
      params.push(update.decision);
    }
    if (update.reason !== undefined) {
      sets.push('reason = ?');
      params.push(update.reason);
    }
    if (update.countsTowardBudget !== undefined) {
      sets.push('counts_toward_budget = ?');
      params.push(update.countsTowardBudget ? 1 : 0);
    }
    params.push(id);
    db.prepare(`UPDATE proactive_ledger SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    const row = db.prepare('SELECT * FROM proactive_ledger WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function getLedgerEntry(id: string): ProactiveLedgerEntry | undefined {
    const row = db.prepare('SELECT * FROM proactive_ledger WHERE id = ?').get(id) as DbRow | undefined;
    return row ? toLedgerEntry(row) : undefined;
  }

  function listLedger(options?: {
    sourceKind?: ProactivitySourceKind;
    decision?: ProactivityDecision;
    limit?: number;
    offset?: number;
  }): ProactiveLedgerEntry[] {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const offset = Math.max(options?.offset ?? 0, 0);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options?.sourceKind) {
      clauses.push('source_kind = ?');
      params.push(options.sourceKind);
    }
    if (options?.decision) {
      clauses.push('decision = ?');
      params.push(options.decision);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);
    const rows = db
      .prepare(
        `SELECT * FROM proactive_ledger ${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...params) as DbRow[];
    return rows.map(toLedgerEntry);
  }

  function insertDigestItem(input: {
    dedupKey: string;
    sourceKind: DigestSourceKind;
    sourceId: string;
    automationId?: string | null;
    topic: string | null;
    title: string;
    summary: string;
    conversationId: string | null;
    requestId: string | null;
    deliveryChannel: DeliveryChannel;
    deliveryTarget: string | null;
    reason: string;
    createdAt: number;
  }): boolean {
    const id = randomUUID();
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO digest_items (
          id, dedup_key, source_kind, source_id, automation_id, topic, title, summary,
          conversation_id, request_id, delivery_channel, delivery_target, reason,
          status, briefing_id, created_at, included_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
      )
      .run(
        id,
        input.dedupKey,
        input.sourceKind,
        input.sourceId,
        input.automationId ?? null,
        input.topic,
        input.title.slice(0, MAX_TITLE_CHARS) || '(untitled)',
        input.summary.slice(0, MAX_SUMMARY_CHARS),
        input.conversationId,
        input.requestId,
        input.deliveryChannel,
        input.deliveryTarget,
        input.reason,
        input.createdAt,
      );
    return Number(res.changes) > 0;
  }

  function expireOldDigestItems(nowMs: number): number {
    const cutoff = nowMs - DIGEST_MAX_AGE_MS;
    const res = db
      .prepare("UPDATE digest_items SET status = 'expired' WHERE status = 'pending' AND created_at < ?")
      .run(cutoff);
    return Number(res.changes);
  }

  function listPendingDigestItems(limit = 500): DigestItemRecord[] {
    const bounded = Math.min(Math.max(limit, 1), 1_000);
    const rows = db
      .prepare(
        `SELECT * FROM digest_items
         WHERE status = 'pending'
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(bounded) as DbRow[];
    return rows.map(toDigestItemRecord);
  }

  function insertDispatch(input: {
    ledgerId: string;
    dedupKey: string;
    sourceKind: ProactivitySourceKind;
    sourceId: string;
    desktopPending: boolean;
    desktopDelivered: boolean;
    desktopPayload: Notice | null;
    telegramPendingChats: readonly string[];
    telegramDeliveredChats: readonly string[];
    telegramPayload: TelegramDispatchPayload | null;
    countsTowardBudget: boolean;
    createdAt: number;
  }): ProactiveDispatchRecord {
    db.prepare(
      `INSERT INTO proactive_dispatches (
        ledger_id, dedup_key, source_kind, source_id,
        desktop_pending, desktop_delivered, desktop_payload_json,
        telegram_pending_chats_json, telegram_delivered_chats_json, telegram_payload_json,
        counts_toward_budget, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.ledgerId,
      input.dedupKey,
      input.sourceKind,
      input.sourceId,
      input.desktopPending ? 1 : 0,
      input.desktopDelivered ? 1 : 0,
      input.desktopPayload ? JSON.stringify(input.desktopPayload) : null,
      JSON.stringify(input.telegramPendingChats),
      JSON.stringify(input.telegramDeliveredChats),
      input.telegramPayload ? JSON.stringify(input.telegramPayload) : null,
      input.countsTowardBudget ? 1 : 0,
      input.createdAt,
      input.createdAt,
    );
    return getDispatch(input.ledgerId)!;
  }

  function getDispatch(ledgerId: string): ProactiveDispatchRecord | undefined {
    const row = db
      .prepare('SELECT * FROM proactive_dispatches WHERE ledger_id = ?')
      .get(ledgerId) as DbRow | undefined;
    return row ? toDispatchRecord(row) : undefined;
  }

  function listPendingDispatches(limit = 200): ProactiveDispatchRecord[] {
    const rows = db
      .prepare('SELECT * FROM proactive_dispatches ORDER BY created_at ASC LIMIT ?')
      .all(limit) as DbRow[];
    return rows.map(toDispatchRecord);
  }

  function updateDispatch(
    ledgerId: string,
    patch: {
      desktopPending?: boolean;
      desktopDelivered?: boolean;
      telegramPendingChats?: readonly string[];
      telegramDeliveredChats?: readonly string[];
      updatedAt: number;
    },
  ): ProactiveDispatchRecord | undefined {
    const cur = getDispatch(ledgerId);
    if (!cur) return undefined;
    db.prepare(
      `UPDATE proactive_dispatches
       SET desktop_pending = ?, desktop_delivered = ?,
           telegram_pending_chats_json = ?, telegram_delivered_chats_json = ?,
           updated_at = ?
       WHERE ledger_id = ?`,
    ).run(
      (patch.desktopPending ?? cur.desktopPending) ? 1 : 0,
      (patch.desktopDelivered ?? cur.desktopDelivered) ? 1 : 0,
      JSON.stringify(patch.telegramPendingChats ?? cur.telegramPendingChats),
      JSON.stringify(patch.telegramDeliveredChats ?? cur.telegramDeliveredChats),
      patch.updatedAt,
      ledgerId,
    );
    return getDispatch(ledgerId);
  }

  function deleteDispatch(ledgerId: string): void {
    db.prepare('DELETE FROM proactive_dispatches WHERE ledger_id = ?').run(ledgerId);
  }

  function savePendingBriefingCommit(input: {
    briefingId: string;
    ledgerId: string;
    payloadJson: string;
    createdAt: number;
  }): void {
    db.prepare(
      `INSERT INTO briefing_pending_commits (briefing_id, ledger_id, payload_json, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(briefing_id) DO UPDATE SET
         ledger_id = excluded.ledger_id,
         payload_json = excluded.payload_json`,
    ).run(input.briefingId, input.ledgerId, input.payloadJson, input.createdAt);
  }

  function listPendingBriefingCommits(): PendingBriefingCommitRecord[] {
    const rows = db
      .prepare('SELECT * FROM briefing_pending_commits ORDER BY created_at ASC')
      .all() as DbRow[];
    return rows.map(row => ({
      briefingId: String(row.briefing_id),
      ledgerId: String(row.ledger_id),
      payloadJson: String(row.payload_json),
      createdAt: Number(row.created_at),
    }));
  }

  function deletePendingBriefingCommit(briefingId: string): void {
    db.prepare('DELETE FROM briefing_pending_commits WHERE briefing_id = ?').run(briefingId);
  }

  function countPendingDigestItems(): number {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM digest_items WHERE status = 'pending'")
      .get() as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  function listDigestItems(options?: {
    status?: DigestItemStatus;
    topic?: string;
    limit?: number;
    offset?: number;
  }): DigestItem[] {
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const offset = Math.max(options?.offset ?? 0, 0);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options?.topic) {
      clauses.push('topic = ?');
      params.push(options.topic);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);
    const rows = db
      .prepare(
        `SELECT * FROM digest_items ${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...params) as DbRow[];
    return rows.map(toDigestItem);
  }

  function markDigestItemsIncluded(
    ids: readonly string[],
    briefingId: string,
    includedAt: number,
  ): void {
    if (ids.length === 0) return;
    const stmt = db.prepare(
      `UPDATE digest_items
       SET status = 'included', briefing_id = ?, included_at = ?
       WHERE id = ? AND status = 'pending'`,
    );
    for (const id of ids) {
      stmt.run(briefingId, includedAt, id);
    }
  }

  function getBriefingCursor(key = 'default'): BriefingCursorRecord {
    const row = db.prepare('SELECT * FROM briefing_cursors WHERE key = ?').get(key) as DbRow | undefined;
    if (!row) {
      return {
        key,
        lastBriefingId: null,
        lastDeliveredFingerprint: null,
        lastCheckedAt: 0,
        lastDeliveredAt: null,
        taskWatermarkMs: 0,
        taskWatermarkId: '',
        routineRunWatermarkMs: 0,
        routineRunWatermarkId: '',
        routineDecisionWatermarkMs: 0,
        routineDecisionWatermarkId: '',
        memoryRecordWatermarkMs: 0,
        memoryRecordWatermarkPath: '',
        memoryFactWatermarkMs: 0,
        memoryFactWatermarkId: '',
        snapshotHashes: { tasks: {}, routines: {}, workstreams: {} },
        updatedAt: 0,
      };
    }
    return {
      key: String(row.key),
      lastBriefingId: optStr(row.last_briefing_id),
      lastDeliveredFingerprint: optStr(row.last_delivered_fingerprint),
      lastCheckedAt: Number(row.last_checked_at),
      lastDeliveredAt: optNum(row.last_delivered_at),
      taskWatermarkMs: Number(row.task_watermark_ms),
      taskWatermarkId: optStr(row.task_watermark_id) ?? '',
      routineRunWatermarkMs: Number(row.routine_run_watermark_ms),
      routineRunWatermarkId: optStr(row.routine_run_watermark_id) ?? '',
      routineDecisionWatermarkMs: Number(row.routine_decision_watermark_ms),
      routineDecisionWatermarkId: optStr(row.routine_decision_watermark_id) ?? '',
      memoryRecordWatermarkMs: Number(row.memory_record_watermark_ms),
      memoryRecordWatermarkPath: optStr(row.memory_record_watermark_path) ?? '',
      memoryFactWatermarkMs: Number(row.memory_fact_watermark_ms),
      memoryFactWatermarkId: optStr(row.memory_fact_watermark_id) ?? '',
      snapshotHashes: parseSnapshotHashes(row.snapshot_hashes_json),
      updatedAt: Number(row.updated_at),
    };
  }

  function saveBriefingCursor(cursor: BriefingCursorRecord): void {
    db.prepare(
      `INSERT INTO briefing_cursors (
        key, last_briefing_id, last_delivered_fingerprint, last_checked_at, last_delivered_at,
        task_watermark_ms, task_watermark_id,
        routine_run_watermark_ms, routine_run_watermark_id,
        routine_decision_watermark_ms, routine_decision_watermark_id,
        memory_record_watermark_ms, memory_record_watermark_path,
        memory_fact_watermark_ms, memory_fact_watermark_id,
        snapshot_hashes_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        last_briefing_id = excluded.last_briefing_id,
        last_delivered_fingerprint = excluded.last_delivered_fingerprint,
        last_checked_at = excluded.last_checked_at,
        last_delivered_at = excluded.last_delivered_at,
        task_watermark_ms = excluded.task_watermark_ms,
        task_watermark_id = excluded.task_watermark_id,
        routine_run_watermark_ms = excluded.routine_run_watermark_ms,
        routine_run_watermark_id = excluded.routine_run_watermark_id,
        routine_decision_watermark_ms = excluded.routine_decision_watermark_ms,
        routine_decision_watermark_id = excluded.routine_decision_watermark_id,
        memory_record_watermark_ms = excluded.memory_record_watermark_ms,
        memory_record_watermark_path = excluded.memory_record_watermark_path,
        memory_fact_watermark_ms = excluded.memory_fact_watermark_ms,
        memory_fact_watermark_id = excluded.memory_fact_watermark_id,
        snapshot_hashes_json = excluded.snapshot_hashes_json,
        updated_at = excluded.updated_at`,
    ).run(
      cursor.key,
      cursor.lastBriefingId,
      cursor.lastDeliveredFingerprint,
      cursor.lastCheckedAt,
      cursor.lastDeliveredAt,
      cursor.taskWatermarkMs,
      cursor.taskWatermarkId,
      cursor.routineRunWatermarkMs,
      cursor.routineRunWatermarkId,
      cursor.routineDecisionWatermarkMs,
      cursor.routineDecisionWatermarkId,
      cursor.memoryRecordWatermarkMs,
      cursor.memoryRecordWatermarkPath,
      cursor.memoryFactWatermarkMs,
      cursor.memoryFactWatermarkId,
      JSON.stringify(cursor.snapshotHashes),
      cursor.updatedAt,
    );
  }

  function insertBriefing(input: {
    id: string;
    kind: BriefingKind;
    slotKey: string | null;
    windowStartAt: number;
    windowEndAt: number;
    outcome: BriefingOutcome;
    digestItemCount: number;
    taskChangeCount: number;
    routineChangeCount: number;
    memoryChangeCount: number;
    fingerprint: string | null;
    sections: BriefingSections | null;
    renderedText: string | null;
    deliveryChannels: readonly DeliveryChannel[];
    createdAt: number;
  }): Briefing {
    db.prepare(
      `INSERT INTO briefings (
        id, kind, slot_key, window_start_at, window_end_at, outcome,
        digest_item_count, task_change_count, routine_change_count, memory_change_count,
        fingerprint, sections_json, rendered_text, delivery_channels_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id,
      input.kind,
      input.slotKey,
      input.windowStartAt,
      input.windowEndAt,
      input.outcome,
      input.digestItemCount,
      input.taskChangeCount,
      input.routineChangeCount,
      input.memoryChangeCount,
      input.fingerprint,
      input.sections === null ? null : JSON.stringify(input.sections),
      input.renderedText,
      JSON.stringify(input.deliveryChannels),
      input.createdAt,
    );
    return toBriefing(db.prepare('SELECT * FROM briefings WHERE id = ?').get(input.id) as DbRow);
  }

  function updateBriefingDelivery(
    id: string,
    outcome: BriefingOutcome,
    deliveryChannels: readonly DeliveryChannel[],
  ): void {
    db.prepare(
      'UPDATE briefings SET outcome = ?, delivery_channels_json = ? WHERE id = ?',
    ).run(outcome, JSON.stringify(deliveryChannels), id);
  }

  function hasBriefingSlot(slotKey: string): boolean {
    const row = db.prepare('SELECT 1 FROM briefings WHERE slot_key = ? LIMIT 1').get(slotKey);
    return Boolean(row);
  }

  function listBriefings(options?: {
    kind?: BriefingKind;
    outcome?: BriefingOutcome;
    limit?: number;
    offset?: number;
  }): Briefing[] {
    const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
    const offset = Math.max(options?.offset ?? 0, 0);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options?.kind) {
      clauses.push('kind = ?');
      params.push(options.kind);
    }
    if (options?.outcome) {
      clauses.push('outcome = ?');
      params.push(options.outcome);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);
    const rows = db
      .prepare(`SELECT * FROM briefings ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params) as DbRow[];
    return rows.map(toBriefing);
  }

  function close(): void {
    db.close();
  }

  return {
    inTransaction,
    getPreferences,
    updatePreferences,
    listOverrides,
    getActiveOverride,
    setOverride,
    removeOverride,
    countBudgetUsage,
    findTerminalLedgerByDedupKey,
    findTerminalOrPendingLedgerByDedupKey,
    hasMutedLedgerByDedupKey,
    hasAnyLedgerEntryForDedupKey,
    findLatestLedgerByDedupKey,
    findRecentDeferredQuietLedger,
    wasRoutineRunHandled,
    wasTaskHandled,
    insertLedgerRow,
    updateLedgerDelivery,
    getLedgerEntry,
    listLedger,
    insertDigestItem,
    expireOldDigestItems,
    listPendingDigestItems,
    countPendingDigestItems,
    listDigestItems,
    markDigestItemsIncluded,
    insertDispatch,
    getDispatch,
    listPendingDispatches,
    updateDispatch,
    deleteDispatch,
    savePendingBriefingCommit,
    listPendingBriefingCommits,
    deletePendingBriefingCommit,
    getBriefingCursor,
    saveBriefingCursor,
    insertBriefing,
    updateBriefingDelivery,
    hasBriefingSlot,
    listBriefings,
    close,
  };
}

export type ProactivityStore = Awaited<ReturnType<typeof openProactivityStore>>;
