import type { DatabaseSync } from 'node:sqlite';
import { ModuleError, type Notice } from '@wivyn/protocol';
import {
  type Briefing,
  type BriefingKind,
  type BriefingOutcome,
  type BriefingSections,
  type BriefingSnapshotHashes,
  type DeliveryChannel,
  type DigestItem,
  type DigestItemRecord,
  type DigestItemStatus,
  type DigestSourceKind,
  normalizeTopicSlug,
  type OverrideMode,
  type OverrideScopeKind,
  type ProactiveDispatchRecord,
  type ProactiveLedgerEntry,
  type ProactivityDecision,
  type ProactivityOverride,
  type ProactivityPreferences,
  type ProactivitySourceKind,
  type ProactivityUrgency,
  type TelegramDispatchPayload,
} from './schema.js';

export type DbRow = Record<string, string | number | null>;

export const optStr = (v: string | number | null | undefined): string | null =>
  v === null || v === undefined ? null : String(v);
export const optNum = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined ? null : Number(v);
export const isoOrNull = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

export function parseChannelArray(raw: string | number | null | undefined): DeliveryChannel[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is DeliveryChannel => item === 'desktop' || item === 'telegram' || item === 'both',
    );
  } catch {
    return [];
  }
}

export function parseSnapshotHashes(raw: string | number | null | undefined): BriefingSnapshotHashes {
  if (typeof raw !== 'string') return { tasks: {}, routines: {}, workstreams: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<BriefingSnapshotHashes>;
    const toRecord = (val: unknown): Record<string, string> => {
      if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    };
    return {
      tasks: toRecord(parsed.tasks),
      routines: toRecord(parsed.routines),
      workstreams: toRecord(parsed.workstreams),
    };
  } catch {
    return { tasks: {}, routines: {}, workstreams: {} };
  }
}

export function toPreferences(row: DbRow): ProactivityPreferences {
  return {
    quietHours: {
      enabled: Number(row.quiet_enabled) !== 0,
      startMinute: Number(row.quiet_start_minute),
      endMinute: Number(row.quiet_end_minute),
      timezone: String(row.timezone),
    },
    maxPerHour: Number(row.max_per_hour),
    maxPerDay: Number(row.max_per_day),
    defaultDelivery: row.default_delivery as DeliveryChannel,
    briefings: {
      morningEnabled: Number(row.briefing_morning_enabled) !== 0,
      morningMinute: Number(row.briefing_morning_minute),
      eveningEnabled: Number(row.briefing_evening_enabled) !== 0,
      eveningMinute: Number(row.briefing_evening_minute),
      delivery: row.briefing_delivery as ProactivityPreferences['briefings']['delivery'],
    },
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
  };
}

export function toOverride(row: DbRow): ProactivityOverride {
  const dc = optStr(row.delivery_channel);
  return {
    scopeKind: row.scope_kind as OverrideScopeKind,
    scopeId: String(row.scope_id),
    mode: row.mode as OverrideMode,
    deliveryChannel: dc === null ? null : (dc as DeliveryChannel),
    mutedUntil: isoOrNull(optNum(row.muted_until)),
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
  };
}

export function parseStringArray(raw: string | number | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export function toDigestItem(row: DbRow): DigestItem {
  const convId = optStr(row.conversation_id);
  const dc = optStr(row.delivery_channel);
  const deliveryChannel: DeliveryChannel =
    dc === 'desktop' || dc === 'telegram' || dc === 'both' ? dc : 'desktop';
  return {
    id: String(row.id),
    dedupKey: String(row.dedup_key),
    sourceKind: row.source_kind as DigestSourceKind,
    sourceId: String(row.source_id),
    topic: optStr(row.topic),
    title: String(row.title),
    summary: String(row.summary),
    conversationId: convId === null ? null : (convId as DigestItem['conversationId']),
    requestId: optStr(row.request_id),
    deliveryChannel,
    deliveryTarget: optStr(row.delivery_target),
    reason: String(row.reason),
    status: row.status as DigestItemStatus,
    briefingId: optStr(row.briefing_id),
    createdAt: new Date(Number(row.created_at)).toISOString(),
    includedAt: isoOrNull(optNum(row.included_at)),
  };
}

export function toDigestItemRecord(row: DbRow): DigestItemRecord {
  return {
    ...toDigestItem(row),
    automationId: optStr(row.automation_id),
  };
}

export function toDispatchRecord(row: DbRow): ProactiveDispatchRecord {
  let desktopPayload: Notice | null = null;
  const dpRaw = optStr(row.desktop_payload_json);
  if (dpRaw) {
    try {
      desktopPayload = JSON.parse(dpRaw) as Notice;
    } catch {
      desktopPayload = null;
    }
  }
  let telegramPayload: TelegramDispatchPayload | null = null;
  const tpRaw = optStr(row.telegram_payload_json);
  if (tpRaw) {
    try {
      telegramPayload = JSON.parse(tpRaw) as TelegramDispatchPayload;
    } catch {
      telegramPayload = null;
    }
  }
  return {
    ledgerId: String(row.ledger_id),
    dedupKey: String(row.dedup_key),
    sourceKind: row.source_kind as ProactivitySourceKind,
    sourceId: String(row.source_id),
    desktopPending: Number(row.desktop_pending) !== 0,
    desktopDelivered: Number(row.desktop_delivered) !== 0,
    desktopPayload,
    telegramPendingChats: parseStringArray(row.telegram_pending_chats_json),
    telegramDeliveredChats: parseStringArray(row.telegram_delivered_chats_json),
    telegramPayload,
    countsTowardBudget: Number(row.counts_toward_budget) !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function toBriefing(row: DbRow): Briefing {
  const sectionsRaw = optStr(row.sections_json);
  let sections: BriefingSections | null = null;
  if (sectionsRaw) {
    try {
      sections = JSON.parse(sectionsRaw) as BriefingSections;
    } catch {
      sections = null;
    }
  }
  return {
    id: String(row.id),
    kind: row.kind as BriefingKind,
    slotKey: optStr(row.slot_key),
    windowStartAt: new Date(Number(row.window_start_at)).toISOString(),
    windowEndAt: new Date(Number(row.window_end_at)).toISOString(),
    outcome: row.outcome as BriefingOutcome,
    digestItemCount: Number(row.digest_item_count),
    taskChangeCount: Number(row.task_change_count),
    routineChangeCount: Number(row.routine_change_count),
    memoryChangeCount: Number(row.memory_change_count),
    fingerprint: optStr(row.fingerprint),
    sections,
    renderedText: optStr(row.rendered_text),
    deliveryChannels: parseChannelArray(row.delivery_channels_json),
    createdAt: new Date(Number(row.created_at)).toISOString(),
  };
}

export function toLedgerEntry(row: DbRow): ProactiveLedgerEntry {
  const convId = optStr(row.conversation_id);
  return {
    id: String(row.id),
    dedupKey: String(row.dedup_key),
    sourceKind: row.source_kind as ProactivitySourceKind,
    sourceId: String(row.source_id),
    topic: optStr(row.topic),
    urgency: row.urgency as ProactivityUrgency,
    decision: row.decision as ProactivityDecision,
    reason: String(row.reason),
    channelsAttempted: parseChannelArray(row.channels_attempted_json),
    channelsDelivered: parseChannelArray(row.channels_delivered_json),
    countsTowardBudget: Number(row.counts_toward_budget) !== 0,
    conversationId: convId === null ? null : (convId as ProactiveLedgerEntry['conversationId']),
    requestId: optStr(row.request_id),
    title: String(row.title),
    bodyPreview: optStr(row.body_preview),
    createdAt: new Date(Number(row.created_at)).toISOString(),
  };
}

export function normalizeScopeId(scopeKind: OverrideScopeKind, rawScopeId: string): string {
  if (scopeKind === 'topic') {
    const slug = normalizeTopicSlug(rawScopeId);
    if (!slug) throw new ModuleError('invalid_topic');
    return slug;
  }
  const trimmed = rawScopeId.trim();
  if (!trimmed || trimmed.length > 200) throw new ModuleError('invalid_scope_id');
  return trimmed;
}

export function parseOptionalTimestamp(raw: string | null | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new ModuleError('invalid_timestamp');
  return Math.round(parsed);
}


export function ensureProactivityColumns(db: DatabaseSync): void {
  const ensureColumn = (table: string, col: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === col)) {
      db.exec(ddl);
    }
  };
  ensureColumn('digest_items', 'automation_id', 'ALTER TABLE digest_items ADD COLUMN automation_id TEXT');
  ensureColumn(
    'digest_items',
    'delivery_channel',
    "ALTER TABLE digest_items ADD COLUMN delivery_channel TEXT NOT NULL DEFAULT 'desktop'",
  );
  ensureColumn('digest_items', 'delivery_target', 'ALTER TABLE digest_items ADD COLUMN delivery_target TEXT');
  ensureColumn(
    'briefing_cursors',
    'task_watermark_id',
    "ALTER TABLE briefing_cursors ADD COLUMN task_watermark_id TEXT NOT NULL DEFAULT ''",
  );
  ensureColumn(
    'briefing_cursors',
    'routine_run_watermark_id',
    "ALTER TABLE briefing_cursors ADD COLUMN routine_run_watermark_id TEXT NOT NULL DEFAULT ''",
  );
  ensureColumn(
    'briefing_cursors',
    'routine_decision_watermark_id',
    "ALTER TABLE briefing_cursors ADD COLUMN routine_decision_watermark_id TEXT NOT NULL DEFAULT ''",
  );
  ensureColumn(
    'briefing_cursors',
    'memory_record_watermark_path',
    "ALTER TABLE briefing_cursors ADD COLUMN memory_record_watermark_path TEXT NOT NULL DEFAULT ''",
  );
  ensureColumn(
    'briefing_cursors',
    'memory_fact_watermark_id',
    "ALTER TABLE briefing_cursors ADD COLUMN memory_fact_watermark_id TEXT NOT NULL DEFAULT ''",
  );
}
