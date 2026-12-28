import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';

export const QuietHoursConfigSchema = z.strictObject({
  enabled: z.boolean(),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(0).max(1439),
  timezone: z.string().min(1).max(100),
});
export type QuietHoursConfig = z.infer<typeof QuietHoursConfigSchema>;

export const DeliveryChannelSchema = z.enum(['desktop', 'telegram', 'both']);
export type DeliveryChannel = z.infer<typeof DeliveryChannelSchema>;

export const BriefingDeliveryChannelSchema = z.enum(['default', 'desktop', 'telegram', 'both']);
export type BriefingDeliveryChannel = z.infer<typeof BriefingDeliveryChannelSchema>;

export const OverrideScopeKindSchema = z.enum(['topic', 'routine']);
export type OverrideScopeKind = z.infer<typeof OverrideScopeKindSchema>;

export const OverrideModeSchema = z.enum(['allow', 'digest', 'muted']);
export type OverrideMode = z.infer<typeof OverrideModeSchema>;

export const ProactivityUrgencySchema = z.enum(['urgent', 'normal', 'digest']);
export type ProactivityUrgency = z.infer<typeof ProactivityUrgencySchema>;

export const ProactivityDecisionSchema = z.enum([
  'pending',
  'delivered',
  'buffered_digest',
  'deferred_quiet',
  'suppressed_muted',
  'suppressed_budget',
  'suppressed_dedup',
  'suppressed_no_channel',
  'failed',
]);
export type ProactivityDecision = z.infer<typeof ProactivityDecisionSchema>;

export const ProactivitySourceKindSchema = z.enum([
  'routine',
  'reminder',
  'presence',
  'briefing',
  'task',
  'system',
]);
export type ProactivitySourceKind = z.infer<typeof ProactivitySourceKindSchema>;

export const DigestSourceKindSchema = z.enum(['routine', 'reminder', 'presence', 'task', 'system']);
export type DigestSourceKind = z.infer<typeof DigestSourceKindSchema>;

export const DigestItemStatusSchema = z.enum(['pending', 'included', 'expired', 'dropped']);
export type DigestItemStatus = z.infer<typeof DigestItemStatusSchema>;

export const BriefingScheduleSchema = z.strictObject({
  morningEnabled: z.boolean(),
  morningMinute: z.number().int().min(0).max(1439),
  eveningEnabled: z.boolean(),
  eveningMinute: z.number().int().min(0).max(1439),
  delivery: BriefingDeliveryChannelSchema,
});
export type BriefingSchedule = z.infer<typeof BriefingScheduleSchema>;

export const ProactivityPreferencesSchema = z.strictObject({
  quietHours: QuietHoursConfigSchema,
  maxPerHour: z.number().int().min(0).max(100),
  maxPerDay: z.number().int().min(0).max(500),
  defaultDelivery: DeliveryChannelSchema,
  briefings: BriefingScheduleSchema,
  updatedAt: z.iso.datetime(),
});
export type ProactivityPreferences = z.infer<typeof ProactivityPreferencesSchema>;

export const ProactivityOverrideSchema = z.strictObject({
  scopeKind: OverrideScopeKindSchema,
  scopeId: z.string().min(1).max(200),
  mode: OverrideModeSchema,
  deliveryChannel: DeliveryChannelSchema.nullable(),
  mutedUntil: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
});
export type ProactivityOverride = z.infer<typeof ProactivityOverrideSchema>;

export const ProactivityUsageSchema = z.strictObject({
  hourUsed: z.number().int().nonnegative(),
  dayUsed: z.number().int().nonnegative(),
  inQuietHours: z.boolean(),
  pendingDigestCount: z.number().int().nonnegative(),
});
export type ProactivityUsage = z.infer<typeof ProactivityUsageSchema>;

export const DigestItemSchema = z.strictObject({
  id: z.string().min(1).max(200),
  dedupKey: z.string().min(1).max(300),
  sourceKind: DigestSourceKindSchema,
  sourceId: z.string().min(1).max(200),
  topic: z.string().min(1).max(64).nullable(),
  title: z.string().min(1).max(300),
  summary: z.string().max(2_000),
  conversationId: ConversationIdSchema.nullable(),
  requestId: z.string().min(1).max(200).nullable(),
  deliveryChannel: DeliveryChannelSchema,
  deliveryTarget: z.string().min(1).max(64).nullable(),
  reason: z.string().min(1).max(200),
  status: DigestItemStatusSchema,
  briefingId: z.string().min(1).max(200).nullable(),
  createdAt: z.iso.datetime(),
  includedAt: z.iso.datetime().nullable(),
});
export type DigestItem = z.infer<typeof DigestItemSchema>;

export const BriefingKindSchema = z.enum(['morning', 'evening', 'on_demand']);
export type BriefingKind = z.infer<typeof BriefingKindSchema>;

export const BriefingOutcomeSchema = z.enum(['delivered', 'silent_no_changes', 'deferred', 'failed']);
export type BriefingOutcome = z.infer<typeof BriefingOutcomeSchema>;

export const BriefingDigestEntrySchema = z.strictObject({
  id: z.string().min(1).max(200),
  sourceKind: DigestSourceKindSchema,
  sourceId: z.string().min(1).max(200),
  topic: z.string().min(1).max(64).nullable(),
  title: z.string().min(1).max(300),
  summary: z.string().max(2_000),
  reason: z.string().min(1).max(200),
  createdAt: z.iso.datetime(),
});
export type BriefingDigestEntry = z.infer<typeof BriefingDigestEntrySchema>;

export const BriefingTaskChangeSchema = z.strictObject({
  taskId: z.string().min(1).max(200),
  description: z.string().max(500),
  status: z.enum(['queued', 'running', 'finished', 'failed', 'stopped']),
  summary: z.string().max(1_000).nullable(),
  error: z.string().max(1_000).nullable(),
  updatedAt: z.iso.datetime(),
});
export type BriefingTaskChange = z.infer<typeof BriefingTaskChangeSchema>;

export const BriefingRoutineRunChangeSchema = z.strictObject({
  runId: z.string().min(1).max(200),
  automationId: z.string().min(1).max(200),
  automationName: z.string().max(200),
  status: z.enum(['succeeded', 'failed']),
  summary: z.string().max(1_000).nullable(),
  error: z.string().max(1_000).nullable(),
  finishedAt: z.iso.datetime(),
});
export type BriefingRoutineRunChange = z.infer<typeof BriefingRoutineRunChangeSchema>;

export const BriefingRoutineDeactivationSchema = z.strictObject({
  automationId: z.string().min(1).max(200),
  automationName: z.string().max(200),
  disabledReason: z.string().max(500),
  disabledAt: z.iso.datetime().nullable(),
});
export type BriefingRoutineDeactivation = z.infer<typeof BriefingRoutineDeactivationSchema>;

export const BriefingWorkstreamChangeSchema = z.strictObject({
  path: z.string().min(1).max(200),
  name: z.string().max(200),
  lifecycleStatus: z.enum(['active', 'paused', 'completed', 'archived']),
  goal: z.string().max(500).nullable(),
  summary: z.string().max(500).nullable(),
  updatedAt: z.iso.datetime(),
});
export type BriefingWorkstreamChange = z.infer<typeof BriefingWorkstreamChangeSchema>;

export const BriefingMemoryFactChangeSchema = z.strictObject({
  id: z.string().min(1).max(200),
  recordPath: z.string().min(1).max(200),
  type: z.enum(['world', 'user_profile', 'behavior', 'workstream']),
  status: z.enum(['active', 'superseded', 'forgotten', 'archived']),
  fact: z.string().max(1_000),
  date: z.string().min(1).max(32),
  updatedAt: z.iso.datetime(),
});
export type BriefingMemoryFactChange = z.infer<typeof BriefingMemoryFactChangeSchema>;

export const BriefingConnectorHealthStatusSchema = z.enum(['needs_auth', 'degraded', 'error']);
export type BriefingConnectorHealthStatus = z.infer<typeof BriefingConnectorHealthStatusSchema>;

export const BriefingConnectorHealthSchema = z.strictObject({
  name: z.string().min(1).max(200),
  status: BriefingConnectorHealthStatusSchema,
  toolCount: z.number().int().nonnegative(),
  lastError: z.string().max(500).nullable(),
  authHint: z.string().max(300).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
});
export type BriefingConnectorHealth = z.infer<typeof BriefingConnectorHealthSchema>;

export const BriefingNoiseCountersSchema = z.strictObject({
  silentRoutineRuns: z.number().int().nonnegative(),
  skippedRoutineRuns: z.number().int().nonnegative(),
  droppedEventDecisions: z.number().int().nonnegative(),
  activeTasksUnchanged: z.number().int().nonnegative(),
});
export type BriefingNoiseCounters = z.infer<typeof BriefingNoiseCountersSchema>;

export const BriefingSectionsSchema = z.strictObject({
  digestItems: z.array(BriefingDigestEntrySchema).max(50),
  taskChanges: z.array(BriefingTaskChangeSchema).max(50),
  routineRuns: z.array(BriefingRoutineRunChangeSchema).max(50),
  routineDeactivations: z.array(BriefingRoutineDeactivationSchema).max(50),
  workstreams: z.array(BriefingWorkstreamChangeSchema).max(50),
  memoryFacts: z.array(BriefingMemoryFactChangeSchema).max(50),
  connectorHealth: z.array(BriefingConnectorHealthSchema).max(50),
  noiseCounters: BriefingNoiseCountersSchema,
});
export type BriefingSections = z.infer<typeof BriefingSectionsSchema>;

export const BriefingSchema = z.strictObject({
  id: z.string().min(1).max(200),
  kind: BriefingKindSchema,
  slotKey: z.string().max(64).nullable(),
  windowStartAt: z.iso.datetime(),
  windowEndAt: z.iso.datetime(),
  outcome: BriefingOutcomeSchema,
  digestItemCount: z.number().int().nonnegative(),
  taskChangeCount: z.number().int().nonnegative(),
  routineChangeCount: z.number().int().nonnegative(),
  memoryChangeCount: z.number().int().nonnegative(),
  connectorIssueCount: z.number().int().nonnegative(),
  fingerprint: z.string().max(128).nullable(),
  sections: BriefingSectionsSchema.nullable(),
  renderedText: z.string().max(4_000).nullable(),
  deliveryChannels: z.array(DeliveryChannelSchema).max(4),
  createdAt: z.iso.datetime(),
});
export type Briefing = z.infer<typeof BriefingSchema>;

export const ProactiveLedgerEntrySchema = z.strictObject({
  id: z.string().min(1).max(200),
  dedupKey: z.string().min(1).max(300),
  sourceKind: ProactivitySourceKindSchema,
  sourceId: z.string().min(1).max(200),
  topic: z.string().min(1).max(64).nullable(),
  urgency: ProactivityUrgencySchema,
  decision: ProactivityDecisionSchema,
  reason: z.string().min(1).max(500),
  channelsAttempted: z.array(DeliveryChannelSchema).max(4),
  channelsDelivered: z.array(DeliveryChannelSchema).max(4),
  countsTowardBudget: z.boolean(),
  conversationId: ConversationIdSchema.nullable(),
  requestId: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(300),
  bodyPreview: z.string().max(500).nullable(),
  createdAt: z.iso.datetime(),
});
export type ProactiveLedgerEntry = z.infer<typeof ProactiveLedgerEntrySchema>;

export const QuietHoursPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  startMinute: z.number().int().min(0).max(1439).optional(),
  endMinute: z.number().int().min(0).max(1439).optional(),
  timezone: z.string().min(1).max(100).optional(),
});
export type QuietHoursPatch = z.infer<typeof QuietHoursPatchSchema>;

export const BriefingSchedulePatchSchema = z.strictObject({
  morningEnabled: z.boolean().optional(),
  morningMinute: z.number().int().min(0).max(1439).optional(),
  eveningEnabled: z.boolean().optional(),
  eveningMinute: z.number().int().min(0).max(1439).optional(),
  delivery: BriefingDeliveryChannelSchema.optional(),
});
export type BriefingSchedulePatch = z.infer<typeof BriefingSchedulePatchSchema>;

export const SetOverrideInputSchema = z.strictObject({
  scopeKind: OverrideScopeKindSchema,
  scopeId: z.string().min(1).max(200),
  mode: OverrideModeSchema,
  deliveryChannel: DeliveryChannelSchema.nullable().optional(),
  mutedUntil: z.iso.datetime().nullable().optional(),
});
export type SetOverrideInput = z.infer<typeof SetOverrideInputSchema>;

export const RemoveOverrideInputSchema = z.strictObject({
  scopeKind: OverrideScopeKindSchema,
  scopeId: z.string().min(1).max(200),
});
export type RemoveOverrideInput = z.infer<typeof RemoveOverrideInputSchema>;

/** Unified proactive outreach policy, quiet hours, overrides, digest batching, briefings, and ledger. */
export const proactivity = defineContract({
  name: 'proactivity',
  methods: {
    preferences: {
      input: z.strictObject({}),
      output: z.strictObject({
        preferences: ProactivityPreferencesSchema,
        overrides: z.array(ProactivityOverrideSchema).max(200),
        usage: ProactivityUsageSchema,
      }),
    },
    updatePreferences: {
      input: z.strictObject({
        quietHours: QuietHoursPatchSchema.optional(),
        maxPerHour: z.number().int().min(0).max(100).optional(),
        maxPerDay: z.number().int().min(0).max(500).optional(),
        defaultDelivery: DeliveryChannelSchema.optional(),
        briefings: BriefingSchedulePatchSchema.optional(),
        setOverrides: z.array(SetOverrideInputSchema).max(50).optional(),
        removeOverrides: z.array(RemoveOverrideInputSchema).max(50).optional(),
      }),
      output: z.strictObject({
        preferences: ProactivityPreferencesSchema,
        overrides: z.array(ProactivityOverrideSchema).max(200),
        usage: ProactivityUsageSchema,
      }),
    },
    setOverride: {
      input: SetOverrideInputSchema,
      output: ProactivityOverrideSchema,
    },
    removeOverride: {
      input: RemoveOverrideInputSchema,
      output: z.strictObject({
        removed: z.boolean(),
      }),
    },
    generateBriefing: {
      input: z.strictObject({
        kind: BriefingKindSchema.optional(),
        force: z.boolean().optional(),
        deliver: z.boolean().optional(),
      }),
      output: BriefingSchema,
    },
    briefings: {
      input: z.strictObject({
        kind: BriefingKindSchema.optional(),
        outcome: BriefingOutcomeSchema.optional(),
        limit: z.number().int().min(1).max(100).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      output: z.strictObject({
        briefings: z.array(BriefingSchema).max(100),
      }),
    },
    digestItems: {
      input: z.strictObject({
        status: DigestItemStatusSchema.optional(),
        topic: z.string().min(1).max(64).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      output: z.strictObject({
        items: z.array(DigestItemSchema).max(200),
      }),
    },
    ledger: {
      input: z.strictObject({
        sourceKind: ProactivitySourceKindSchema.optional(),
        decision: ProactivityDecisionSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      output: z.strictObject({
        entries: z.array(ProactiveLedgerEntrySchema).max(200),
      }),
    },
  },
  events: {
    changed: z.strictObject({}),
    briefing: BriefingSchema,
    dispatched: ProactiveLedgerEntrySchema,
  },
});
