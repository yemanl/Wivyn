import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { EVENT_ID_MAX_CHARS, ModuleError } from '@wivyn/protocol';
import type { AutomationEventDecision } from './schema.js';
import type { RoutineEvent } from './webhook.js';

export const MAX_DEFERRED_EVENTS_PER_AUTOMATION = 1_000;
export const MAX_DEFERRED_BYTES_PER_AUTOMATION = 4 * 1024 * 1024;
export const MAX_DEFERRED_BYTES_TOTAL = 16 * 1024 * 1024;
export const DEFERRED_REF_OVERHEAD_BYTES = 256;

export type DeferredQueueLimits = {
  readonly maxEventsPerAutomation?: number;
  readonly maxBytesPerAutomation?: number;
  readonly maxBytesTotal?: number;
};

export type DeferredEventRecord = {
  readonly id: string;
  readonly automationId: string;
  readonly event: RoutineEvent;
  readonly payloadPreview: string | null;
  readonly enqueuedAtMs: number;
  readonly lifecycleGen: number;
  readonly payloadId: string | null;
  readonly byteSize: number;
};

export type DisposedDeferredEvent = {
  readonly deferredId: string;
  readonly decision: AutomationEventDecision;
};

type DbRow = Record<string, string | number | null>;

type RecordDroppedFn = (input: {
  automationId: string;
  source: string;
  eventType: string;
  eventId: string;
  subject?: string | null;
  reason: string;
  payloadPreview?: string | null;
  decidedAtMs?: number;
}) => AutomationEventDecision;

const optStr = (v: string | number | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v);

function assertValidEventIdLocal(eventId: string): string {
  if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > EVENT_ID_MAX_CHARS) {
    throw new ModuleError('invalid_event_id');
  }
  return eventId;
}

function isUniqueError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { errcode?: number; message?: string };
  if (err.errcode === 2067 || err.errcode === 1555) return true;
  return typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message);
}

export function droppedReasonForStop(disableReason: string | null): string {
  if (disableReason === 'expired') return 'routine_expired';
  return disableReason || 'routine_disabled';
}

export function computeDeferredEventByteSize(parts: {
  source: string;
  eventType: string;
  eventId: string;
  subject: string | null;
  payloadJson: string;
  metadataJson: string | null;
  payloadPreview: string | null;
}): number {
  return (
    Buffer.byteLength(parts.source, 'utf8') +
    Buffer.byteLength(parts.eventType, 'utf8') +
    Buffer.byteLength(parts.eventId, 'utf8') +
    (parts.subject !== null ? Buffer.byteLength(parts.subject, 'utf8') : 0) +
    Buffer.byteLength(parts.payloadJson, 'utf8') +
    (parts.metadataJson !== null ? Buffer.byteLength(parts.metadataJson, 'utf8') : 0) +
    (parts.payloadPreview !== null ? Buffer.byteLength(parts.payloadPreview, 'utf8') : 0)
  );
}

export function toDeferredEvent(row: DbRow): DeferredEventRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.payload_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }
  let metadata: Record<string, string> | undefined;
  const rawMeta = optStr(row.metadata_json);
  if (rawMeta !== null) {
    try {
      const parsed = JSON.parse(rawMeta) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, string>;
      }
    } catch {
      metadata = undefined;
    }
  }
  const subject = optStr(row.subject);
  return {
    id: String(row.id),
    automationId: String(row.automation_id),
    event: {
      source: String(row.source),
      type: String(row.event_type),
      eventId: String(row.event_id),
      ...(subject !== null ? { subject } : {}),
      occurredAtMs: Number(row.occurred_at),
      payload,
      ...(metadata !== undefined ? { metadata } : {}),
    },
    payloadPreview: optStr(row.payload_preview),
    enqueuedAtMs: Number(row.enqueued_at),
    lifecycleGen: Number(row.lifecycle_gen ?? 1),
    payloadId: optStr(row.payload_id),
    byteSize: Number(row.byte_size ?? 0),
  };
}

export function migrateDeferredEventsSchema(db: DatabaseSync): void {
  const defCols = new Set(
    (db.prepare('PRAGMA table_info(automation_deferred_events)').all() as Array<{ name: string }>).map(
      c => c.name,
    ),
  );
  const defMigrations: Array<[string, string]> = [
    ['lifecycle_gen', 'ALTER TABLE automation_deferred_events ADD COLUMN lifecycle_gen INTEGER NOT NULL DEFAULT 1'],
    ['payload_id', 'ALTER TABLE automation_deferred_events ADD COLUMN payload_id TEXT'],
    ['byte_size', 'ALTER TABLE automation_deferred_events ADD COLUMN byte_size INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, ddl] of defMigrations) {
    if (!defCols.has(col)) db.exec(ddl);
  }

  // Migrate any legacy inline deferred rows into shared automation_deferred_payloads.
  const legacyRows = db
    .prepare('SELECT * FROM automation_deferred_events WHERE payload_id IS NULL')
    .all() as DbRow[];
  for (const row of legacyRows) {
    const payloadId = randomUUID();
    const source = String(row.source);
    const eventType = String(row.event_type);
    const eventId = String(row.event_id);
    const subject = optStr(row.subject);
    const payloadJson = String(row.payload_json ?? '{}');
    const metadataJson = optStr(row.metadata_json);
    const payloadPreview = optStr(row.payload_preview);
    const occurredAt = Number(row.occurred_at);
    const enqueuedAt = Number(row.enqueued_at);
    const byteSize = computeDeferredEventByteSize({
      source,
      eventType,
      eventId,
      subject,
      payloadJson,
      metadataJson,
      payloadPreview,
    });
    db.prepare(
      `INSERT INTO automation_deferred_payloads (
        id, source, event_type, event_id, subject, occurred_at,
        payload_json, metadata_json, payload_preview, byte_size, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      payloadId,
      source,
      eventType,
      eventId,
      subject,
      occurredAt,
      payloadJson,
      metadataJson,
      payloadPreview,
      byteSize,
      enqueuedAt,
    );
    db.prepare(
      `UPDATE automation_deferred_events
       SET payload_id = ?, byte_size = ?, payload_json = '{}', metadata_json = NULL,
           subject = NULL, payload_preview = NULL
       WHERE id = ?`,
    ).run(payloadId, byteSize, String(row.id));
  }
}

const DEFERRED_SELECT = `
SELECT
  e.id,
  e.automation_id,
  e.enqueued_at,
  e.lifecycle_gen,
  e.payload_id,
  e.byte_size,
  COALESCE(p.source, e.source) AS source,
  COALESCE(p.event_type, e.event_type) AS event_type,
  COALESCE(p.event_id, e.event_id) AS event_id,
  CASE WHEN p.id IS NOT NULL THEN p.subject ELSE e.subject END AS subject,
  COALESCE(p.occurred_at, e.occurred_at) AS occurred_at,
  CASE WHEN p.id IS NOT NULL THEN p.payload_json ELSE e.payload_json END AS payload_json,
  CASE WHEN p.id IS NOT NULL THEN p.metadata_json ELSE e.metadata_json END AS metadata_json,
  CASE WHEN p.id IS NOT NULL THEN p.payload_preview ELSE e.payload_preview END AS payload_preview
FROM automation_deferred_events e
LEFT JOIN automation_deferred_payloads p ON p.id = e.payload_id`;

export function createDeferredEventOps(
  db: DatabaseSync,
  now: () => number,
  recordDroppedEventDecision: RecordDroppedFn,
  limits: DeferredQueueLimits = {},
) {
  const maxEventsPerAutomation = limits.maxEventsPerAutomation ?? MAX_DEFERRED_EVENTS_PER_AUTOMATION;
  const maxBytesPerAutomation = limits.maxBytesPerAutomation ?? MAX_DEFERRED_BYTES_PER_AUTOMATION;
  const maxBytesTotal = limits.maxBytesTotal ?? MAX_DEFERRED_BYTES_TOTAL;

  function hasDeferredEvent(automationId: string, source: string, eventId: string): boolean {
    const validId = assertValidEventIdLocal(eventId);
    const row = db
      .prepare(
        `SELECT 1 AS found FROM automation_deferred_events
         WHERE automation_id = ? AND source = ? AND event_id = ?
         LIMIT 1`,
      )
      .get(automationId, source.slice(0, 100), validId) as { found: number } | undefined;
    return Boolean(row?.found);
  }

  function countDeferredEvents(automationId?: string): number {
    const row = automationId
      ? (db
          .prepare('SELECT COUNT(*) AS count FROM automation_deferred_events WHERE automation_id = ?')
          .get(automationId) as { count: number } | undefined)
      : (db.prepare('SELECT COUNT(*) AS count FROM automation_deferred_events').get() as
          | { count: number }
          | undefined);
    return Number(row?.count ?? 0);
  }

  function deferredBytesForAutomation(automationId: string): number {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(byte_size + ?), 0) AS total
         FROM automation_deferred_events
         WHERE automation_id = ?`,
      )
      .get(DEFERRED_REF_OVERHEAD_BYTES, automationId) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  function deferredBytesTotal(): number {
    const payloadRow = db
      .prepare('SELECT COALESCE(SUM(byte_size), 0) AS total FROM automation_deferred_payloads')
      .get() as { total: number } | undefined;
    const refRow = db.prepare('SELECT COUNT(*) AS count FROM automation_deferred_events').get() as
      | { count: number }
      | undefined;
    return Number(payloadRow?.total ?? 0) + Number(refRow?.count ?? 0) * DEFERRED_REF_OVERHEAD_BYTES;
  }

  function countDeferredPayloads(): number {
    const row = db.prepare('SELECT COUNT(*) AS count FROM automation_deferred_payloads').get() as
      | { count: number }
      | undefined;
    return Number(row?.count ?? 0);
  }

  function gcDeferredPayloads(): number {
    return Number(
      db
        .prepare(
          `DELETE FROM automation_deferred_payloads
           WHERE NOT EXISTS (
             SELECT 1 FROM automation_deferred_events WHERE payload_id = automation_deferred_payloads.id
           )`,
        )
        .run().changes,
    );
  }

  function enqueueDeferredEvent(input: {
    automationId: string;
    event: RoutineEvent;
    payloadPreview: string | null;
    enqueuedAtMs?: number;
    lifecycleGen?: number;
    sharedPayloadId?: string;
  }): { queued: boolean; id: string | null; duplicate: boolean } {
    const validEventId = assertValidEventIdLocal(input.event.eventId);
    const source = input.event.source.slice(0, 100);
    const eventType = input.event.type.slice(0, 200);
    if (hasDeferredEvent(input.automationId, source, validEventId)) {
      return { queued: false, id: null, duplicate: true };
    }
    if (countDeferredEvents(input.automationId) >= maxEventsPerAutomation) {
      throw new ModuleError('automation_deferred_queue_full');
    }

    const subjectVal =
      input.event.subject !== undefined && input.event.subject !== null
        ? input.event.subject.slice(0, 500)
        : null;
    const payloadJson = JSON.stringify(input.event.payload ?? {});
    const metadataJson = input.event.metadata !== undefined ? JSON.stringify(input.event.metadata) : null;
    const previewVal =
      input.payloadPreview !== undefined && input.payloadPreview !== null
        ? input.payloadPreview.slice(0, 2_000)
        : null;
    const payloadBytes = computeDeferredEventByteSize({
      source,
      eventType,
      eventId: validEventId,
      subject: subjectVal,
      payloadJson,
      metadataJson,
      payloadPreview: previewVal,
    });

    const perAutoAddition = payloadBytes + DEFERRED_REF_OVERHEAD_BYTES;
    if (deferredBytesForAutomation(input.automationId) + perAutoAddition > maxBytesPerAutomation) {
      throw new ModuleError('automation_deferred_queue_full');
    }

    const payloadId = input.sharedPayloadId ?? randomUUID();
    const existingPayload = db
      .prepare('SELECT 1 AS found FROM automation_deferred_payloads WHERE id = ? LIMIT 1')
      .get(payloadId) as { found: number } | undefined;
    const globalAddition = existingPayload?.found
      ? DEFERRED_REF_OVERHEAD_BYTES
      : payloadBytes + DEFERRED_REF_OVERHEAD_BYTES;

    if (deferredBytesTotal() + globalAddition > maxBytesTotal) {
      throw new ModuleError('automation_deferred_queue_full');
    }

    const id = randomUUID();
    const enqueuedAtMs = input.enqueuedAtMs ?? now();
    const lifecycleGen = input.lifecycleGen ?? 1;

    try {
      if (!existingPayload?.found) {
        db.prepare(
          `INSERT INTO automation_deferred_payloads (
            id, source, event_type, event_id, subject, occurred_at,
            payload_json, metadata_json, payload_preview, byte_size, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          payloadId,
          source,
          eventType,
          validEventId,
          subjectVal,
          input.event.occurredAtMs,
          payloadJson,
          metadataJson,
          previewVal,
          payloadBytes,
          enqueuedAtMs,
        );
      }

      db.prepare(
        `INSERT INTO automation_deferred_events (
          id, automation_id, source, event_type, event_id, subject,
          occurred_at, payload_json, metadata_json, payload_preview,
          enqueued_at, lifecycle_gen, payload_id, byte_size
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, '{}', NULL, NULL, ?, ?, ?, ?)`,
      ).run(
        id,
        input.automationId,
        source,
        eventType,
        validEventId,
        input.event.occurredAtMs,
        enqueuedAtMs,
        lifecycleGen,
        payloadId,
        payloadBytes,
      );
      return { queued: true, id, duplicate: false };
    } catch (error) {
      if (!existingPayload?.found) {
        gcDeferredPayloads();
      }
      if (isUniqueError(error)) {
        return { queued: false, id: null, duplicate: true };
      }
      throw error;
    }
  }

  function getDeferredEvent(id: string): DeferredEventRecord | undefined {
    const row = db.prepare(`${DEFERRED_SELECT} WHERE e.id = ? LIMIT 1`).get(id) as DbRow | undefined;
    return row ? toDeferredEvent(row) : undefined;
  }

  function peekDeferredEvent(automationId: string): DeferredEventRecord | undefined {
    const row = db
      .prepare(
        `${DEFERRED_SELECT}
         WHERE e.automation_id = ?
         ORDER BY e.enqueued_at ASC, e.rowid ASC
         LIMIT 1`,
      )
      .get(automationId) as DbRow | undefined;
    return row ? toDeferredEvent(row) : undefined;
  }

  function listDeferredEventsForAutomation(automationId: string): DeferredEventRecord[] {
    const rows = db
      .prepare(
        `${DEFERRED_SELECT}
         WHERE e.automation_id = ?
         ORDER BY e.enqueued_at ASC, e.rowid ASC`,
      )
      .all(automationId) as DbRow[];
    return rows.map(toDeferredEvent);
  }

  function listDeferredEventIdsForAutomation(automationId: string): string[] {
    return (
      db
        .prepare(
          `SELECT id FROM automation_deferred_events
           WHERE automation_id = ?
           ORDER BY enqueued_at ASC, rowid ASC`,
        )
        .all(automationId) as Array<{ id: string }>
    ).map(r => r.id);
  }

  function listAutomationIdsWithDeferredEvents(): string[] {
    return (
      db
        .prepare('SELECT DISTINCT automation_id FROM automation_deferred_events ORDER BY automation_id ASC')
        .all() as Array<{ automation_id: string }>
    ).map(r => r.automation_id);
  }

  function deleteDeferredEvent(id: string): boolean {
    const row = db
      .prepare('SELECT payload_id FROM automation_deferred_events WHERE id = ?')
      .get(id) as { payload_id: string | null } | undefined;
    const deleted = Number(db.prepare('DELETE FROM automation_deferred_events WHERE id = ?').run(id).changes) > 0;
    if (deleted && row?.payload_id) {
      db.prepare(
        `DELETE FROM automation_deferred_payloads
         WHERE id = ?
           AND NOT EXISTS (SELECT 1 FROM automation_deferred_events WHERE payload_id = ?)`,
      ).run(row.payload_id, row.payload_id);
    }
    return deleted;
  }

  function disposeDeferredEventsForStop(
    automationId: string,
    disableReason: string | null,
    decidedAtMs: number,
    excludeDeferredId?: string,
  ): DisposedDeferredEvent[] {
    const queued = listDeferredEventsForAutomation(automationId).filter(
      item => !excludeDeferredId || item.id !== excludeDeferredId,
    );
    if (queued.length === 0) return [];
    const reason = droppedReasonForStop(disableReason);
    const disposed: DisposedDeferredEvent[] = [];
    for (const item of queued) {
      const decision = recordDroppedEventDecision({
        automationId,
        source: item.event.source,
        eventType: item.event.type,
        eventId: item.event.eventId,
        subject: item.event.subject !== undefined ? item.event.subject : null,
        reason,
        payloadPreview: item.payloadPreview,
        decidedAtMs,
      });
      disposed.push({ deferredId: item.id, decision });
    }
    if (excludeDeferredId) {
      db.prepare('DELETE FROM automation_deferred_events WHERE automation_id = ? AND id != ?').run(
        automationId,
        excludeDeferredId,
      );
    } else {
      db.prepare('DELETE FROM automation_deferred_events WHERE automation_id = ?').run(automationId);
    }
    gcDeferredPayloads();
    return disposed;
  }

  return {
    hasDeferredEvent,
    countDeferredEvents,
    deferredBytesForAutomation,
    deferredBytesTotal,
    countDeferredPayloads,
    gcDeferredPayloads,
    enqueueDeferredEvent,
    getDeferredEvent,
    peekDeferredEvent,
    listDeferredEventsForAutomation,
    listDeferredEventIdsForAutomation,
    listAutomationIdsWithDeferredEvents,
    deleteDeferredEvent,
    disposeDeferredEventsForStop,
  };
}
