import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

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

export const schedule = defineContract({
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
