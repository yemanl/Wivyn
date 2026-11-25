import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ModuleError } from '@wivyn/protocol';
import {
  type DbRow,
  type EventKitInboundEvent,
  type EventKitOutboxEntry,
  type EventKitWriteAck,
  MINUTE_MS,
  parseIsoMs,
  rowToBlock,
  rowToItem,
  rowToOutbox,
  rowToPrefs,
  SCHEDULE_SCHEMA,
  type ScheduleEntityKind,
  type ScheduleItem,
  type SchedulePrefs,
  type SchedulePrefsPatch,
  SQL_UPSERT_BLOCK,
  SQL_UPSERT_ITEM,
  SQL_UPSERT_OUTBOX,
  SQL_UPSERT_PREFS,
  type TimeBlock,
  type UpsertScheduleItemInput,
  type UpsertTimeBlockInput,
} from './schema.js';

export function openScheduleStore(directory: string, now: () => number, onChange: () => void = () => {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'schedule.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEDULE_SCHEMA);

  const stmtPrefs = db.prepare(SQL_UPSERT_PREFS);
  const stmtOutbox = db.prepare(SQL_UPSERT_OUTBOX);
  const stmtItem = db.prepare(SQL_UPSERT_ITEM);
  const stmtBlock = db.prepare(SQL_UPSERT_BLOCK);
  const stmtPrevOutbox = db.prepare(
    'SELECT id, external_id FROM eventkit_outbox WHERE entity_kind=? AND entity_id=?',
  );

  function inTx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function writeBlock(b: TimeBlock) {
    stmtBlock.run(
      b.id,
      b.itemId,
      b.title,
      Date.parse(b.startAt),
      Date.parse(b.endAt),
      b.locked ? 1 : 0,
      b.status,
      b.externalId,
    );
  }

  function getPrefs(): SchedulePrefs {
    return rowToPrefs(db.prepare('SELECT * FROM schedule_prefs WHERE id = 1').get() as DbRow | undefined);
  }

  function setPrefs(patch: SchedulePrefsPatch): SchedulePrefs {
    const cur = getPrefs();
    const next: SchedulePrefs = {
      dayStartMinute: patch.dayStartMinute ?? cur.dayStartMinute,
      dayEndMinute: patch.dayEndMinute ?? cur.dayEndMinute,
      bufferMinutes: patch.bufferMinutes ?? cur.bufferMinutes,
      highEnergyStartMinute: patch.highEnergyStartMinute ?? cur.highEnergyStartMinute,
      highEnergyEndMinute: patch.highEnergyEndMinute ?? cur.highEnergyEndMinute,
      eventKitSyncEnabled: patch.eventKitSyncEnabled ?? cur.eventKitSyncEnabled,
      eventKitCalendarName: patch.eventKitCalendarName ?? cur.eventKitCalendarName,
    };
    if (next.dayStartMinute >= next.dayEndMinute) throw new ModuleError('invalid_day_window');
    if (next.highEnergyStartMinute >= next.highEnergyEndMinute)
      throw new ModuleError('invalid_energy_window');
    stmtPrefs.run(
      next.dayStartMinute,
      next.dayEndMinute,
      next.bufferMinutes,
      next.highEnergyStartMinute,
      next.highEnergyEndMinute,
      next.eventKitSyncEnabled ? 1 : 0,
      next.eventKitCalendarName,
      now(),
    );
    onChange();
    return getPrefs();
  }

  function enqueueDelete(kind: ScheduleEntityKind, entityId: string, ext: string | null, title: string) {
    if (!getPrefs().eventKitSyncEnabled) return;
    const prev = stmtPrevOutbox.get(kind, entityId) as { id: string; external_id: string | null } | undefined;
    const extId = ext ?? prev?.external_id ?? null;
    if (!extId) {
      if (prev) db.prepare('DELETE FROM eventkit_outbox WHERE id=?').run(prev.id);
      return;
    }
    stmtOutbox.run(randomUUID(), 'delete', kind, entityId, extId, title, '', '', null, null, 0, now());
  }

  function enqueueUpsert(
    kind: ScheduleEntityKind,
    entityId: string,
    ext: string | null,
    title: string,
    notes: string,
    location: string,
    startAt: number,
    endAt: number,
  ) {
    if (!getPrefs().eventKitSyncEnabled) return;
    const prev = stmtPrevOutbox.get(kind, entityId) as { id: string; external_id: string | null } | undefined;
    const extId = ext ?? prev?.external_id ?? null;
    stmtOutbox.run(
      randomUUID(),
      'upsert',
      kind,
      entityId,
      extId,
      title,
      notes,
      location,
      startAt,
      endAt,
      0,
      now(),
    );
  }

  function syncItemOutbox(item: ScheduleItem): void {
    if (item.status === 'cancelled') {
      enqueueDelete('item', item.id, item.externalId, item.title);
      return;
    }
    const startMs = parseIsoMs(item.startAt);
    const endMs = parseIsoMs(item.endAt);
    const dueMs = parseIsoMs(item.dueAt);
    const anchorStart = startMs ?? (item.kind === 'deadline' ? dueMs : null);
    if (anchorStart === null) return;
    const anchorEnd =
      startMs !== null
        ? (endMs ?? startMs + item.durationMinutes * MINUTE_MS)
        : anchorStart + Math.min(item.durationMinutes, 30) * MINUTE_MS;
    enqueueUpsert(
      'item',
      item.id,
      item.externalId,
      item.title,
      item.notes,
      item.location,
      anchorStart,
      anchorEnd,
    );
  }

  function syncBlockOutbox(block: TimeBlock): void {
    if (block.status === 'skipped') {
      enqueueDelete('block', block.id, block.externalId, block.title);
      return;
    }
    const item = block.itemId ? getItem(block.itemId) : null;
    enqueueUpsert(
      'block',
      block.id,
      block.externalId,
      block.title,
      item?.notes ?? '',
      item?.location ?? '',
      Date.parse(block.startAt),
      Date.parse(block.endAt),
    );
  }

  function getItem(id: string): ScheduleItem | null {
    const row = db.prepare('SELECT * FROM schedule_items WHERE id = ?').get(id) as DbRow | undefined;
    return row ? rowToItem(row) : null;
  }

  function getItemByExternalId(externalId: string): ScheduleItem | null {
    const row = db.prepare('SELECT * FROM schedule_items WHERE external_id = ?').get(externalId) as
      | DbRow
      | undefined;
    return row ? rowToItem(row) : null;
  }

  function listItems(opts: { includeCompleted?: boolean } = {}): ScheduleItem[] {
    const where = opts.includeCompleted ? '' : `WHERE status IN ('pending', 'scheduled')`;
    const sql = `SELECT * FROM schedule_items ${where} ORDER BY COALESCE(start_at, due_at, created_at) ASC, id ASC LIMIT 500`;
    return (db.prepare(sql).all() as DbRow[]).map(rowToItem);
  }

  function listItemsInRange(startMs: number, endMs: number, includeCompleted = false): ScheduleItem[] {
    const statusFilter = includeCompleted ? '' : `AND status IN ('pending', 'scheduled')`;
    const sql = `SELECT * FROM schedule_items
      WHERE ((start_at IS NOT NULL AND start_at < ? AND COALESCE(end_at, start_at + duration_minutes * 60000) > ?)
        OR (due_at IS NOT NULL AND due_at >= ? AND due_at < ?)
        OR (start_at IS NULL AND due_at IS NULL AND status IN ('pending', 'scheduled'))) ${statusFilter}
      ORDER BY COALESCE(start_at, due_at, created_at) ASC, id ASC LIMIT 500`;
    return (db.prepare(sql).all(endMs, startMs, startMs, endMs) as DbRow[]).map(rowToItem);
  }

  function listDeadlinesInRange(fromMs: number, toMs: number): ScheduleItem[] {
    const sql = `SELECT * FROM schedule_items
      WHERE due_at IS NOT NULL AND due_at >= ? AND due_at <= ? AND status IN ('pending', 'scheduled')
      ORDER BY due_at ASC, id ASC LIMIT 200`;
    return (db.prepare(sql).all(fromMs, toMs) as DbRow[]).map(rowToItem);
  }

  function saveItemUnwrapped(input: UpsertScheduleItemInput, skipOutbox: boolean): ScheduleItem {
    const existing = input.id ? getItem(input.id) : null;
    const id = existing?.id ?? input.id ?? randomUUID();
    const ts = now();
    const startMs = input.startAt !== undefined ? parseIsoMs(input.startAt) : parseIsoMs(existing?.startAt);
    let endMs = input.endAt !== undefined ? parseIsoMs(input.endAt) : parseIsoMs(existing?.endAt);
    const dueMs = input.dueAt !== undefined ? parseIsoMs(input.dueAt) : parseIsoMs(existing?.dueAt);

    let durationMinutes = input.durationMinutes ?? existing?.durationMinutes ?? 60;
    if (startMs !== null && endMs !== null) {
      if (endMs <= startMs) throw new ModuleError('invalid_time_range');
      if (input.durationMinutes === undefined) {
        durationMinutes = Math.max(1, Math.min(1_440, Math.round((endMs - startMs) / MINUTE_MS)));
      }
    } else if (startMs !== null && endMs === null && input.kind === 'event') {
      endMs = startMs + durationMinutes * MINUTE_MS;
    }

    const next: ScheduleItem = {
      id,
      kind: input.kind,
      title: input.title.trim(),
      notes: input.notes ?? existing?.notes ?? '',
      location: input.location ?? existing?.location ?? '',
      startAt: startMs === null ? null : new Date(startMs).toISOString(),
      endAt: endMs === null ? null : new Date(endMs).toISOString(),
      dueAt: dueMs === null ? null : new Date(dueMs).toISOString(),
      durationMinutes,
      priority: input.priority ?? existing?.priority ?? 'normal',
      energy: input.energy ?? existing?.energy ?? 'medium',
      status:
        input.status ??
        existing?.status ??
        (input.kind === 'event' && startMs !== null ? 'scheduled' : 'pending'),
      checklist: input.checklist ?? existing?.checklist ?? [],
      source: input.source ?? existing?.source ?? 'manual',
      sourceSnippet: input.sourceSnippet ?? existing?.sourceSnippet ?? '',
      externalId: input.externalId !== undefined ? input.externalId : (existing?.externalId ?? null),
      createdAt: existing?.createdAt ?? new Date(ts).toISOString(),
      updatedAt: new Date(ts).toISOString(),
    };
    if (!next.title) throw new ModuleError('empty_title');

    const p = [
      next.id,
      next.kind,
      next.title,
      next.notes,
      next.location,
      startMs,
      endMs,
      dueMs,
      next.durationMinutes,
      next.priority,
      next.energy,
      next.status,
      JSON.stringify(next.checklist),
      next.source,
      next.sourceSnippet,
      next.externalId,
      Date.parse(next.createdAt),
      ts,
    ] as const;
    stmtItem.run(...p);
    if (!skipOutbox) syncItemOutbox(next);
    return next;
  }

  function upsertItem(input: UpsertScheduleItemInput, opts: { skipOutbox?: boolean } = {}): ScheduleItem {
    const saved = inTx(() => saveItemUnwrapped(input, opts.skipOutbox ?? false));
    onChange();
    return saved;
  }

  function deleteItem(id: string, opts: { skipOutbox?: boolean } = {}): boolean {
    const existing = getItem(id);
    if (!existing) return false;
    inTx(() => {
      if (!opts.skipOutbox) {
        const blocks = (db.prepare('SELECT * FROM time_blocks WHERE item_id = ?').all(id) as DbRow[]).map(
          rowToBlock,
        );
        for (const b of blocks) enqueueDelete('block', b.id, b.externalId, b.title);
        enqueueDelete('item', existing.id, existing.externalId, existing.title);
      }
      db.prepare('DELETE FROM schedule_items WHERE id = ?').run(id);
    });
    onChange();
    return true;
  }

  function getBlock(id: string): TimeBlock | null {
    const row = db.prepare('SELECT * FROM time_blocks WHERE id = ?').get(id) as DbRow | undefined;
    return row ? rowToBlock(row) : null;
  }

  function listBlocks(opts: { includeSkipped?: boolean } = {}): TimeBlock[] {
    const where = opts.includeSkipped ? '' : `WHERE status != 'skipped'`;
    return (
      db
        .prepare(`SELECT * FROM time_blocks ${where} ORDER BY start_at ASC, id ASC LIMIT 500`)
        .all() as DbRow[]
    ).map(rowToBlock);
  }

  function listBlocksInRange(startMs: number, endMs: number, includeSkipped = false): TimeBlock[] {
    const filter = includeSkipped ? '' : `AND status != 'skipped'`;
    const sql = `SELECT * FROM time_blocks WHERE start_at < ? AND end_at > ? ${filter} ORDER BY start_at ASC, id ASC LIMIT 500`;
    return (db.prepare(sql).all(endMs, startMs) as DbRow[]).map(rowToBlock);
  }

  function upsertBlock(input: UpsertTimeBlockInput, opts: { skipOutbox?: boolean } = {}): TimeBlock {
    const existing = input.id ? getBlock(input.id) : null;
    const startMs = parseIsoMs(input.startAt);
    const endMs = parseIsoMs(input.endAt);
    if (startMs === null || endMs === null || endMs <= startMs) throw new ModuleError('invalid_time_range');

    const next: TimeBlock = {
      id: existing?.id ?? input.id ?? randomUUID(),
      itemId: input.itemId !== undefined ? input.itemId : (existing?.itemId ?? null),
      title: input.title.trim(),
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(endMs).toISOString(),
      locked: input.locked ?? existing?.locked ?? false,
      status: input.status ?? existing?.status ?? 'planned',
      externalId: input.externalId !== undefined ? input.externalId : (existing?.externalId ?? null),
    };
    if (!next.title) throw new ModuleError('empty_title');

    inTx(() => {
      writeBlock(next);
      if (!opts.skipOutbox) syncBlockOutbox(next);
    });
    onChange();
    return next;
  }

  function deleteBlock(id: string, opts: { skipOutbox?: boolean } = {}): boolean {
    const existing = getBlock(id);
    if (!existing) return false;
    inTx(() => {
      if (!opts.skipOutbox) enqueueDelete('block', existing.id, existing.externalId, existing.title);
      db.prepare('DELETE FROM time_blocks WHERE id = ?').run(id);
    });
    onChange();
    return true;
  }

  function replaceUnlockedBlocksForDay(
    dayStartMs: number,
    dayEndMs: number,
    proposed: readonly TimeBlock[],
  ): TimeBlock[] {
    const ts = now();
    inTx(() => {
      const oldBlocks = (
        db
          .prepare(
            `SELECT * FROM time_blocks WHERE start_at >= ? AND start_at < ? AND locked = 0 AND status = 'planned'`,
          )
          .all(dayStartMs, dayEndMs) as DbRow[]
      ).map(rowToBlock);
      for (const old of oldBlocks) {
        enqueueDelete('block', old.id, old.externalId, old.title);
        db.prepare('DELETE FROM time_blocks WHERE id = ?').run(old.id);
      }
      for (const block of proposed) {
        writeBlock(block);
        if (block.itemId) {
          db.prepare(
            `UPDATE schedule_items SET status = 'scheduled', updated_at = ? WHERE id = ? AND status = 'pending'`,
          ).run(ts, block.itemId);
        }
        syncBlockOutbox(block);
      }
    });
    onChange();
    return [...proposed];
  }

  function pendingEventKitWrites(limit = 100): EventKitOutboxEntry[] {
    const rows = db
      .prepare('SELECT * FROM eventkit_outbox ORDER BY created_at ASC, id ASC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as DbRow[];
    return rows.map(rowToOutbox);
  }

  function ackEventKitWrites(acks: readonly EventKitWriteAck[]): { acknowledged: number } {
    let acknowledged = 0;
    inTx(() => {
      for (const ack of acks) {
        if (ack.ok === false) continue;
        const row = db
          .prepare('SELECT id, op, entity_kind, entity_id FROM eventkit_outbox WHERE id=?')
          .get(ack.id) as { id: string; op: string; entity_kind: string; entity_id: string } | undefined;
        if (!row) continue;
        if (row.op === 'upsert' && ack.externalId) {
          if (row.entity_kind === 'item') {
            db.prepare('UPDATE schedule_items SET external_id=?, updated_at=? WHERE id=?').run(
              ack.externalId,
              now(),
              row.entity_id,
            );
          } else {
            db.prepare('UPDATE time_blocks SET external_id=? WHERE id=?').run(ack.externalId, row.entity_id);
          }
        }
        db.prepare('DELETE FROM eventkit_outbox WHERE id=?').run(row.id);
        acknowledged++;
      }
    });
    if (acknowledged > 0) onChange();
    return { acknowledged };
  }

  function syncFromEventKit(
    events: readonly EventKitInboundEvent[],
    deletedExternalIds: readonly string[] = [],
  ): { created: number; updated: number; deleted: number } {
    let created = 0;
    let updated = 0;
    let deleted = 0;

    inTx(() => {
      for (const ev of events) {
        const startMs = parseIsoMs(ev.startAt);
        const endMs = parseIsoMs(ev.endAt);
        if (startMs === null || endMs === null || endMs <= startMs)
          throw new ModuleError('invalid_time_range');
        const dur = Math.max(1, Math.min(1_440, Math.round((endMs - startMs) / MINUTE_MS)));

        const block = db.prepare('SELECT id FROM time_blocks WHERE external_id=?').get(ev.externalId) as
          | { id: string }
          | undefined;
        if (block) {
          db.prepare('UPDATE time_blocks SET title=?, start_at=?, end_at=? WHERE id=?').run(
            ev.title.trim(),
            startMs,
            endMs,
            block.id,
          );
          updated++;
          continue;
        }

        const item = getItemByExternalId(ev.externalId);
        if (item) {
          const status = item.status === 'cancelled' ? 'scheduled' : item.status;
          saveItemUnwrapped(
            {
              id: item.id,
              kind: item.kind,
              title: ev.title,
              notes: ev.notes ?? item.notes,
              location: ev.location ?? item.location,
              startAt: ev.startAt,
              endAt: ev.endAt,
              durationMinutes: dur,
              status,
              externalId: ev.externalId,
            },
            true,
          );
          updated++;
          continue;
        }

        saveItemUnwrapped(
          {
            kind: 'event',
            title: ev.title,
            ...(ev.notes !== undefined ? { notes: ev.notes } : {}),
            ...(ev.location !== undefined ? { location: ev.location } : {}),
            startAt: ev.startAt,
            endAt: ev.endAt,
            durationMinutes: dur,
            status: 'scheduled',
            source: 'eventkit',
            externalId: ev.externalId,
          },
          true,
        );
        created++;
      }

      for (const extId of deletedExternalIds) {
        const blockDel = Number(db.prepare('DELETE FROM time_blocks WHERE external_id=?').run(extId).changes);
        deleted +=
          blockDel > 0
            ? blockDel
            : Number(db.prepare('DELETE FROM schedule_items WHERE external_id=?').run(extId).changes);
      }
    });

    if (created + updated + deleted > 0) onChange();
    return { created, updated, deleted };
  }

  return {
    getPrefs,
    setPrefs,
    getItem,
    getItemByExternalId,
    listItems,
    listItemsInRange,
    listDeadlinesInRange,
    upsertItem,
    deleteItem,
    getBlock,
    listBlocks,
    listBlocksInRange,
    upsertBlock,
    deleteBlock,
    replaceUnlockedBlocksForDay,
    pendingEventKitWrites,
    ackEventKitWrites,
    syncFromEventKit,
    close: () => db.close(),
  };
}

export type ScheduleStore = ReturnType<typeof openScheduleStore>;
