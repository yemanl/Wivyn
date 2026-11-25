import { defineContract, ModuleError } from '@wivyn/protocol';
import { z } from 'zod';

export const ScheduleIdSchema = z.string().min(1).max(200);
export const ScheduleItemKindSchema = z.enum(['event', 'deadline', 'task']);
export const SchedulePrioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
export const ScheduleEnergySchema = z.enum(['high', 'medium', 'low']);
export const ScheduleItemStatusSchema = z.enum(['pending', 'scheduled', 'done', 'cancelled']);
export const ScheduleSourceSchema = z.enum(['chat', 'quick_capture', 'telegram', 'eventkit', 'manual']);
export const TimeBlockStatusSchema = z.enum(['planned', 'done', 'skipped']);
export const ScheduleEntityKindSchema = z.enum(['item', 'block']);
export const EventKitOutboxOpSchema = z.enum(['upsert', 'delete']);

export const ScheduleItemSchema = z.strictObject({
  id: ScheduleIdSchema,
  kind: ScheduleItemKindSchema,
  title: z.string().min(1).max(300),
  notes: z.string().max(4_000),
  location: z.string().max(500),
  startAt: z.iso.datetime().nullable(),
  endAt: z.iso.datetime().nullable(),
  dueAt: z.iso.datetime().nullable(),
  durationMinutes: z.number().int().min(1).max(1_440),
  priority: SchedulePrioritySchema,
  energy: ScheduleEnergySchema,
  status: ScheduleItemStatusSchema,
  checklist: z.array(z.string().min(1).max(300)).max(50),
  source: ScheduleSourceSchema,
  sourceSnippet: z.string().max(1_000),
  externalId: ScheduleIdSchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const TimeBlockSchema = z.strictObject({
  id: ScheduleIdSchema,
  itemId: ScheduleIdSchema.nullable(),
  title: z.string().min(1).max(300),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  locked: z.boolean(),
  status: TimeBlockStatusSchema,
  externalId: ScheduleIdSchema.nullable(),
});

export const SchedulePrefsSchema = z.strictObject({
  dayStartMinute: z.number().int().min(0).max(1_439),
  dayEndMinute: z.number().int().min(1).max(1_440),
  bufferMinutes: z.number().int().min(0).max(120),
  highEnergyStartMinute: z.number().int().min(0).max(1_439),
  highEnergyEndMinute: z.number().int().min(1).max(1_440),
  eventKitSyncEnabled: z.boolean(),
  eventKitCalendarName: z.string().min(1).max(120),
});

export const SchedulePrefsPatchSchema = z.strictObject({
  dayStartMinute: z.number().int().min(0).max(1_439).optional(),
  dayEndMinute: z.number().int().min(1).max(1_440).optional(),
  bufferMinutes: z.number().int().min(0).max(120).optional(),
  highEnergyStartMinute: z.number().int().min(0).max(1_439).optional(),
  highEnergyEndMinute: z.number().int().min(1).max(1_440).optional(),
  eventKitSyncEnabled: z.boolean().optional(),
  eventKitCalendarName: z.string().min(1).max(120).optional(),
});

export const ScheduleConflictSchema = z.strictObject({
  entityKind: ScheduleEntityKindSchema,
  id: ScheduleIdSchema,
  title: z.string().min(1).max(300),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  overlapMinutes: z.number().int().min(1),
});

export const ScheduleOverviewSchema = z.strictObject({
  date: z.string().min(10).max(10),
  rangeStart: z.iso.datetime(),
  rangeEnd: z.iso.datetime(),
  items: z.array(ScheduleItemSchema).max(500),
  blocks: z.array(TimeBlockSchema).max(500),
  deadlines: z.array(ScheduleItemSchema).max(200),
  prefs: SchedulePrefsSchema,
});

export const SchedulePlanDayResultSchema = z.strictObject({
  date: z.string().min(10).max(10),
  applied: z.boolean(),
  blocks: z.array(TimeBlockSchema).max(200),
  unplacedIds: z.array(ScheduleIdSchema).max(200),
  summary: z.string().max(2_000),
});

export const ScheduleRescheduleResultSchema = z.strictObject({
  targetKind: ScheduleEntityKindSchema,
  targetId: ScheduleIdSchema,
  targetStartAt: z.iso.datetime(),
  targetEndAt: z.iso.datetime(),
  movedBlocks: z.array(TimeBlockSchema).max(200),
  conflicts: z.array(ScheduleConflictSchema).max(100),
  summary: z.string().max(2_000),
});

export const EventKitOutboxEntrySchema = z.strictObject({
  id: ScheduleIdSchema,
  op: EventKitOutboxOpSchema,
  entityKind: ScheduleEntityKindSchema,
  entityId: ScheduleIdSchema,
  externalId: ScheduleIdSchema.nullable(),
  title: z.string().max(300),
  notes: z.string().max(4_000),
  location: z.string().max(500),
  startAt: z.iso.datetime().nullable(),
  endAt: z.iso.datetime().nullable(),
  allDay: z.boolean(),
});

export const EventKitInboundEventSchema = z.strictObject({
  externalId: ScheduleIdSchema,
  title: z.string().min(1).max(300),
  notes: z.string().max(4_000).optional(),
  location: z.string().max(500).optional(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  allDay: z.boolean().optional(),
});

export const EventKitWriteAckSchema = z.strictObject({
  id: ScheduleIdSchema,
  externalId: ScheduleIdSchema.nullable().optional(),
  ok: z.boolean().optional(),
  error: z.string().max(1_000).optional(),
});

export const scheduleContract = defineContract({
  name: 'schedule',
  methods: {
    overview: {
      input: z.strictObject({
        date: z.string().min(10).max(10).optional(),
        days: z.number().int().min(1).max(31).optional(),
        includeCompleted: z.boolean().optional(),
      }),
      output: ScheduleOverviewSchema,
    },
    upsertItem: {
      input: z.strictObject({
        id: ScheduleIdSchema.optional(),
        kind: ScheduleItemKindSchema,
        title: z.string().min(1).max(300),
        notes: z.string().max(4_000).optional(),
        location: z.string().max(500).optional(),
        startAt: z.iso.datetime().nullable().optional(),
        endAt: z.iso.datetime().nullable().optional(),
        dueAt: z.iso.datetime().nullable().optional(),
        durationMinutes: z.number().int().min(1).max(1_440).optional(),
        priority: SchedulePrioritySchema.optional(),
        energy: ScheduleEnergySchema.optional(),
        status: ScheduleItemStatusSchema.optional(),
        checklist: z.array(z.string().min(1).max(300)).max(50).optional(),
        source: ScheduleSourceSchema.optional(),
        sourceSnippet: z.string().max(1_000).optional(),
        externalId: ScheduleIdSchema.nullable().optional(),
      }),
      output: z.strictObject({
        item: ScheduleItemSchema,
        conflicts: z.array(ScheduleConflictSchema).max(100),
      }),
    },
    deleteItem: {
      input: z.strictObject({ id: ScheduleIdSchema }),
      output: z.strictObject({ deleted: z.boolean() }),
    },
    planDay: {
      input: z.strictObject({
        date: z.string().min(10).max(10),
        apply: z.boolean().optional(),
      }),
      output: SchedulePlanDayResultSchema,
    },
    reschedule: {
      input: z.strictObject({
        targetId: ScheduleIdSchema,
        targetKind: ScheduleEntityKindSchema,
        newStartAt: z.iso.datetime().optional(),
        newEndAt: z.iso.datetime().optional(),
        shiftMinutes: z.number().int().min(-10_080).max(10_080).optional(),
        lockTarget: z.boolean().optional(),
      }),
      output: ScheduleRescheduleResultSchema,
    },
    prefs: {
      input: z.strictObject({ prefs: SchedulePrefsPatchSchema.optional() }),
      output: SchedulePrefsSchema,
    },
    syncFromEventKit: {
      input: z.strictObject({
        events: z.array(EventKitInboundEventSchema).max(500),
        deletedExternalIds: z.array(ScheduleIdSchema).max(500).optional(),
      }),
      output: z.strictObject({
        created: z.number().int().min(0),
        updated: z.number().int().min(0),
        deleted: z.number().int().min(0),
      }),
    },
    pendingEventKitWrites: {
      input: z.strictObject({ limit: z.number().int().min(1).max(200).optional() }),
      output: z.strictObject({ writes: z.array(EventKitOutboxEntrySchema).max(200) }),
    },
    ackEventKitWrites: {
      input: z.strictObject({ acks: z.array(EventKitWriteAckSchema).max(200) }),
      output: z.strictObject({ acknowledged: z.number().int().min(0) }),
    },
  },
  events: {
    changed: z.strictObject({}),
  },
});

export type ScheduleItemKind = z.infer<typeof ScheduleItemKindSchema>;
export type SchedulePriority = z.infer<typeof SchedulePrioritySchema>;
export type ScheduleEnergy = z.infer<typeof ScheduleEnergySchema>;
export type ScheduleItemStatus = z.infer<typeof ScheduleItemStatusSchema>;
export type ScheduleSource = z.infer<typeof ScheduleSourceSchema>;
export type TimeBlockStatus = z.infer<typeof TimeBlockStatusSchema>;
export type ScheduleEntityKind = z.infer<typeof ScheduleEntityKindSchema>;
export type EventKitOutboxOp = z.infer<typeof EventKitOutboxOpSchema>;
export type ScheduleItem = z.infer<typeof ScheduleItemSchema>;
export type TimeBlock = z.infer<typeof TimeBlockSchema>;
export type SchedulePrefs = z.infer<typeof SchedulePrefsSchema>;
export type SchedulePrefsPatch = z.infer<typeof SchedulePrefsPatchSchema>;
export type ScheduleConflict = z.infer<typeof ScheduleConflictSchema>;
export type ScheduleOverview = z.infer<typeof ScheduleOverviewSchema>;
export type SchedulePlanDayResult = z.infer<typeof SchedulePlanDayResultSchema>;
export type ScheduleRescheduleResult = z.infer<typeof ScheduleRescheduleResultSchema>;
export type EventKitOutboxEntry = z.infer<typeof EventKitOutboxEntrySchema>;
export type EventKitInboundEvent = z.infer<typeof EventKitInboundEventSchema>;
export type EventKitWriteAck = z.infer<typeof EventKitWriteAckSchema>;

export type UpsertScheduleItemInput = z.input<typeof scheduleContract.methods.upsertItem.input>;

export type UpsertTimeBlockInput = {
  id?: string | undefined;
  itemId?: string | null | undefined;
  title: string;
  startAt: string;
  endAt: string;
  locked?: boolean | undefined;
  status?: TimeBlockStatus | undefined;
  externalId?: string | null | undefined;
};

export type RescheduleOpts = {
  newStartAt?: string | undefined;
  newEndAt?: string | undefined;
  shiftMinutes?: number | undefined;
  lockTarget?: boolean | undefined;
};

export type ReminderSuggestion = {
  itemId: string;
  itemTitle: string;
  dueAt: string;
  at: string;
  atMs: number;
  label: string;
};

export type CaptureItemsResult = {
  items: ScheduleItem[];
  conflicts: Array<{ itemId: string; conflicts: ScheduleConflict[] }>;
  reminderSuggestions: ReminderSuggestion[];
};

export type ScheduleOverviewInput = {
  date?: string | undefined;
  days?: number | undefined;
  includeCompleted?: boolean | undefined;
};

export const DEFAULT_SCHEDULE_PREFS: SchedulePrefs = {
  dayStartMinute: 540,
  dayEndMinute: 1350,
  bufferMinutes: 15,
  highEnergyStartMinute: 570,
  highEnergyEndMinute: 720,
  eventKitSyncEnabled: true,
  eventKitCalendarName: 'Wivyn',
};

export const SCHEDULE_SCHEMA = `
CREATE TABLE IF NOT EXISTS schedule_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('event', 'deadline', 'task')),
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at INTEGER,
  end_at INTEGER,
  due_at INTEGER,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low', 'normal', 'high', 'urgent')),
  energy TEXT NOT NULL DEFAULT 'medium' CHECK(energy IN ('high', 'medium', 'low')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'scheduled', 'done', 'cancelled')),
  checklist_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('chat', 'quick_capture', 'telegram', 'eventkit', 'manual')),
  source_snippet TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS schedule_items_time ON schedule_items(status, start_at, due_at);
CREATE UNIQUE INDEX IF NOT EXISTS schedule_items_external ON schedule_items(external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS time_blocks (
  id TEXT PRIMARY KEY,
  item_id TEXT REFERENCES schedule_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned', 'done', 'skipped')),
  external_id TEXT
);
CREATE INDEX IF NOT EXISTS time_blocks_range ON time_blocks(start_at, end_at);
CREATE INDEX IF NOT EXISTS time_blocks_item ON time_blocks(item_id);
CREATE UNIQUE INDEX IF NOT EXISTS time_blocks_external ON time_blocks(external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS schedule_prefs (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  day_start_minute INTEGER NOT NULL,
  day_end_minute INTEGER NOT NULL,
  buffer_minutes INTEGER NOT NULL,
  high_energy_start_minute INTEGER NOT NULL,
  high_energy_end_minute INTEGER NOT NULL,
  eventkit_sync_enabled INTEGER NOT NULL,
  eventkit_calendar_name TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS eventkit_outbox (
  id TEXT PRIMARY KEY,
  op TEXT NOT NULL CHECK(op IN ('upsert', 'delete')),
  entity_kind TEXT NOT NULL CHECK(entity_kind IN ('item', 'block')),
  entity_id TEXT NOT NULL,
  external_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at INTEGER,
  end_at INTEGER,
  all_day INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS eventkit_outbox_entity ON eventkit_outbox(entity_kind, entity_id);
CREATE INDEX IF NOT EXISTS eventkit_outbox_order ON eventkit_outbox(created_at, id);
`;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export function parseIsoMs(iso: string | null | undefined, code = 'invalid_datetime'): number | null {
  if (iso === null || iso === undefined) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new ModuleError(code);
  return ms;
}

export function formatLocalDate(ms: number): string {
  const d = new Date(ms);
  const year = String(d.getFullYear()).padStart(4, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalDateStart(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new ModuleError('invalid_date');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    throw new ModuleError('invalid_date');
  }
  return parsed.getTime();
}

export function formatLocalTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function itemIntervalMs(item: ScheduleItem): { startMs: number; endMs: number } | null {
  if (!item.startAt) return null;
  const startMs = Date.parse(item.startAt);
  if (!Number.isFinite(startMs)) return null;
  const rawEnd = item.endAt ? Date.parse(item.endAt) : startMs + item.durationMinutes * MINUTE_MS;
  const endMs =
    Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : startMs + item.durationMinutes * MINUTE_MS;
  return { startMs, endMs };
}

export type DbRow = Record<string, unknown>;

const isoOrNull = (val: unknown): string | null =>
  val === null || val === undefined ? null : new Date(Number(val)).toISOString();

function parseChecklist(raw: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function rowToItem(r: DbRow): ScheduleItem {
  return {
    id: String(r.id),
    kind: r.kind as ScheduleItemKind,
    title: String(r.title),
    notes: String(r.notes),
    location: String(r.location),
    startAt: isoOrNull(r.start_at),
    endAt: isoOrNull(r.end_at),
    dueAt: isoOrNull(r.due_at),
    durationMinutes: Number(r.duration_minutes),
    priority: r.priority as SchedulePriority,
    energy: r.energy as ScheduleEnergy,
    status: r.status as ScheduleItemStatus,
    checklist: parseChecklist(r.checklist_json),
    source: r.source as ScheduleSource,
    sourceSnippet: String(r.source_snippet),
    externalId: r.external_id === null ? null : String(r.external_id),
    createdAt: new Date(Number(r.created_at)).toISOString(),
    updatedAt: new Date(Number(r.updated_at)).toISOString(),
  };
}

export function rowToBlock(r: DbRow): TimeBlock {
  return {
    id: String(r.id),
    itemId: r.item_id === null ? null : String(r.item_id),
    title: String(r.title),
    startAt: new Date(Number(r.start_at)).toISOString(),
    endAt: new Date(Number(r.end_at)).toISOString(),
    locked: Number(r.locked) !== 0,
    status: r.status as TimeBlockStatus,
    externalId: r.external_id === null ? null : String(r.external_id),
  };
}

export function rowToOutbox(r: DbRow): EventKitOutboxEntry {
  return {
    id: String(r.id),
    op: r.op as EventKitOutboxOp,
    entityKind: r.entity_kind as ScheduleEntityKind,
    entityId: String(r.entity_id),
    externalId: r.external_id === null ? null : String(r.external_id),
    title: String(r.title),
    notes: String(r.notes),
    location: String(r.location),
    startAt: isoOrNull(r.start_at),
    endAt: isoOrNull(r.end_at),
    allDay: Number(r.all_day) !== 0,
  };
}

export function rowToPrefs(r: DbRow | undefined): SchedulePrefs {
  if (!r) return { ...DEFAULT_SCHEDULE_PREFS };
  return {
    dayStartMinute: Number(r.day_start_minute),
    dayEndMinute: Number(r.day_end_minute),
    bufferMinutes: Number(r.buffer_minutes),
    highEnergyStartMinute: Number(r.high_energy_start_minute),
    highEnergyEndMinute: Number(r.high_energy_end_minute),
    eventKitSyncEnabled: Number(r.eventkit_sync_enabled) !== 0,
    eventKitCalendarName: String(r.eventkit_calendar_name),
  };
}

export const SQL_UPSERT_PREFS = `INSERT INTO schedule_prefs(
  id, day_start_minute, day_end_minute, buffer_minutes, high_energy_start_minute,
  high_energy_end_minute, eventkit_sync_enabled, eventkit_calendar_name, updated_at
) VALUES(1, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
  day_start_minute=excluded.day_start_minute, day_end_minute=excluded.day_end_minute,
  buffer_minutes=excluded.buffer_minutes, high_energy_start_minute=excluded.high_energy_start_minute,
  high_energy_end_minute=excluded.high_energy_end_minute, eventkit_sync_enabled=excluded.eventkit_sync_enabled,
  eventkit_calendar_name=excluded.eventkit_calendar_name, updated_at=excluded.updated_at`;

export const SQL_UPSERT_OUTBOX = `INSERT INTO eventkit_outbox(
  id, op, entity_kind, entity_id, external_id, title, notes, location, start_at, end_at, all_day, created_at
) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entity_kind, entity_id) DO UPDATE SET
  op=excluded.op, external_id=excluded.external_id, title=excluded.title, notes=excluded.notes,
  location=excluded.location, start_at=excluded.start_at, end_at=excluded.end_at,
  all_day=excluded.all_day, created_at=excluded.created_at`;

export const SQL_UPSERT_ITEM = `INSERT INTO schedule_items(
  id, kind, title, notes, location, start_at, end_at, due_at, duration_minutes,
  priority, energy, status, checklist_json, source, source_snippet, external_id, created_at, updated_at
) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
  kind=excluded.kind, title=excluded.title, notes=excluded.notes, location=excluded.location,
  start_at=excluded.start_at, end_at=excluded.end_at, due_at=excluded.due_at,
  duration_minutes=excluded.duration_minutes, priority=excluded.priority, energy=excluded.energy,
  status=excluded.status, checklist_json=excluded.checklist_json, source=excluded.source,
  source_snippet=excluded.source_snippet, external_id=excluded.external_id, updated_at=excluded.updated_at`;

export const SQL_UPSERT_BLOCK = `INSERT INTO time_blocks(
  id, item_id, title, start_at, end_at, locked, status, external_id
) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
  item_id=excluded.item_id, title=excluded.title, start_at=excluded.start_at, end_at=excluded.end_at,
  locked=excluded.locked, status=excluded.status, external_id=excluded.external_id`;
