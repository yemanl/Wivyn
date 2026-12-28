import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';

export const EVENT_INGEST_RESULT_LIMIT = 200;
export const EVENT_ID_MAX_CHARS = 300;

export const AutomationIdSchema = z.string().min(1).max(200);
export const AutomationModeSchema = z.enum(['script_only', 'agent', 'code_dry_run']);
export const AutomationScheduleKindSchema = z.enum(['cron', 'interval', 'once']);
export const AutomationRunStatusSchema = z.enum(['running', 'succeeded', 'silent', 'failed', 'skipped']);
export const AutomationRunTriggerKindSchema = z.enum(['schedule', 'event', 'manual']);
export const AutomationEventDecisionKindSchema = z.enum(['allowed', 'dropped']);
export const AutomationDeliverySchema = z.enum(['immediate', 'digest', 'muted']);
export const AutomationDeliveryChannelSchema = z.enum(['default', 'desktop', 'telegram', 'both']);
export const AutomationUrgencySchema = z.enum(['urgent', 'normal']);

export const EventFilterOpSchema = z.enum([
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'starts_with',
  'ends_with',
  'exists',
  'not_exists',
  'gt',
  'gte',
  'lt',
  'lte',
]);

export const EventFilterModeSchema = z.enum(['all', 'any']);

export const EventFilterRuleSchema = z.strictObject({
  field: z.string().min(1).max(200),
  op: EventFilterOpSchema,
  value: z.unknown().optional(),
  caseInsensitive: z.boolean().optional(),
});

export const EventFilterSchema = z.strictObject({
  mode: EventFilterModeSchema.optional(),
  rules: z.array(EventFilterRuleSchema).min(1).max(32),
});

export const AutomationTriggerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('schedule'),
  }),
  z.strictObject({
    kind: z.literal('event'),
    source: z.string().min(1).max(100),
    eventTypes: z.array(z.string().min(1).max(200)).max(64).optional(),
    filter: EventFilterSchema.optional(),
  }),
]);

export const AutomationUntilSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('event'),
    source: z.string().min(1).max(100),
    eventTypes: z.array(z.string().min(1).max(200)).max(64).optional(),
    filter: EventFilterSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('first_success'),
  }),
]);

export const AutomationEventDecisionSchema = z.strictObject({
  id: AutomationIdSchema,
  automationId: AutomationIdSchema,
  source: z.string().min(1).max(100),
  eventType: z.string().min(1).max(200),
  eventId: z.string().min(1).max(EVENT_ID_MAX_CHARS),
  subject: z.string().max(500).nullable(),
  decision: AutomationEventDecisionKindSchema,
  reason: z.string().max(500),
  runId: AutomationIdSchema.nullable(),
  payloadPreview: z.string().max(2_000).nullable(),
  decidedAt: z.iso.datetime(),
});

export const RoutineEventInputSchema = z.strictObject({
  source: z.string().min(1).max(100),
  type: z.string().min(1).max(200),
  eventId: z.string().min(1).max(EVENT_ID_MAX_CHARS),
  subject: z.string().max(500).nullable().optional(),
  occurredAt: z.iso.datetime().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  wait: z.boolean().optional(),
});


export const AutomationSchema = z.strictObject({
  id: AutomationIdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(1_000),
  mode: AutomationModeSchema,
  scheduleKind: AutomationScheduleKindSchema,
  cronExpr: z.string().max(120).nullable(),
  intervalMinutes: z.number().int().min(1).max(525_600).nullable(),
  runAt: z.iso.datetime().nullable(),
  scriptPath: z.string().max(500).nullable(),
  prompt: z.string().max(8_000).nullable(),
  cwd: z.string().max(1_000).nullable(),
  conversationId: ConversationIdSchema.nullable(),
  enabled: z.boolean(),
  respectQuietHours: z.boolean(),
  idleOnly: z.boolean(),
  activeHoursStartMinute: z.number().int().min(0).max(1439).nullable(),
  activeHoursEndMinute: z.number().int().min(0).max(1439).nullable(),
  lastRunAt: z.iso.datetime().nullable(),
  nextRunAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  trigger: AutomationTriggerSchema.optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
  maxRuns: z.number().int().min(1).max(1_000_000).nullable().optional(),
  until: AutomationUntilSchema.nullable().optional(),
  runCount: z.number().int().min(0).optional(),
  disabledAt: z.iso.datetime().nullable().optional(),
  disabledReason: z.string().max(500).nullable().optional(),
  delivery: AutomationDeliverySchema.optional(),
  deliveryChannel: AutomationDeliveryChannelSchema.optional(),
  deliveryTarget: z.string().min(1).max(64).nullable().optional(),
  topic: z.string().min(1).max(64).nullable().optional(),
  urgency: AutomationUrgencySchema.optional(),
});

export const AutomationRunSchema = z.strictObject({
  id: AutomationIdSchema,
  automationId: AutomationIdSchema,
  status: AutomationRunStatusSchema,
  reason: z.string().max(500).nullable(),
  summary: z.string().max(2_000).nullable(),
  stdout: z.string().max(64_000).nullable(),
  conversationId: ConversationIdSchema.nullable(),
  stagedBranch: z.string().max(200).nullable(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  error: z.string().max(2_000).nullable(),
  triggerKind: AutomationRunTriggerKindSchema.nullable().optional(),
  eventSource: z.string().max(100).nullable().optional(),
  eventType: z.string().max(200).nullable().optional(),
  eventId: z.string().max(EVENT_ID_MAX_CHARS).nullable().optional(),
  requestId: z.string().max(200).nullable().optional(),
  silentReason: z.string().max(500).nullable().optional(),
});

export type AutomationMode = z.infer<typeof AutomationModeSchema>;
export type AutomationScheduleKind = z.infer<typeof AutomationScheduleKindSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
export type AutomationRunTriggerKind = z.infer<typeof AutomationRunTriggerKindSchema>;
export type AutomationEventDecisionKind = z.infer<typeof AutomationEventDecisionKindSchema>;
export type EventFilterOp = z.infer<typeof EventFilterOpSchema>;
export type EventFilterMode = z.infer<typeof EventFilterModeSchema>;
export type EventFilterRule = z.infer<typeof EventFilterRuleSchema>;
export type EventFilter = z.infer<typeof EventFilterSchema>;
export type AutomationTrigger = z.infer<typeof AutomationTriggerSchema>;
export type AutomationUntil = z.infer<typeof AutomationUntilSchema>;
export type AutomationEventDecision = z.infer<typeof AutomationEventDecisionSchema>;
export type RoutineEventInput = z.infer<typeof RoutineEventInputSchema>;
export type AutomationDelivery = z.infer<typeof AutomationDeliverySchema>;
export type AutomationDeliveryChannel = z.infer<typeof AutomationDeliveryChannelSchema>;
export type AutomationUrgency = z.infer<typeof AutomationUrgencySchema>;
export type Automation = z.infer<typeof AutomationSchema>;
export type AutomationRun = z.infer<typeof AutomationRunSchema>;

export const automations = defineContract({
  name: 'automations',
  methods: {
    list: {
      input: z.strictObject({
        includeDisabled: z.boolean().optional(),
      }),
      output: z.strictObject({
        automations: z.array(AutomationSchema).max(200),
      }),
    },
    create: {
      input: z.strictObject({
        name: z.string().min(1).max(200),
        description: z.string().max(1_000).optional(),
        mode: AutomationModeSchema,
        scheduleKind: AutomationScheduleKindSchema.optional(),
        cronExpr: z.string().max(120).nullable().optional(),
        intervalMinutes: z.number().int().min(1).max(525_600).nullable().optional(),
        runAt: z.iso.datetime().nullable().optional(),
        scriptPath: z.string().max(500).nullable().optional(),
        prompt: z.string().max(8_000).nullable().optional(),
        cwd: z.string().max(1_000).nullable().optional(),
        conversationId: ConversationIdSchema.nullable().optional(),
        enabled: z.boolean().optional(),
        respectQuietHours: z.boolean().optional(),
        idleOnly: z.boolean().optional(),
        activeHoursStartMinute: z.number().int().min(0).max(1439).nullable().optional(),
        activeHoursEndMinute: z.number().int().min(0).max(1439).nullable().optional(),
        trigger: AutomationTriggerSchema.optional(),
        expiresAt: z.iso.datetime().nullable().optional(),
        maxRuns: z.number().int().min(1).max(1_000_000).nullable().optional(),
        until: AutomationUntilSchema.nullable().optional(),
        delivery: AutomationDeliverySchema.optional(),
        deliveryChannel: AutomationDeliveryChannelSchema.optional(),
        deliveryTarget: z.string().min(1).max(64).nullable().optional(),
        topic: z.string().min(1).max(64).nullable().optional(),
        urgency: AutomationUrgencySchema.optional(),
      }),
      output: AutomationSchema,
    },
    update: {
      input: z.strictObject({
        id: AutomationIdSchema,
        name: z.string().min(1).max(200).optional(),
        description: z.string().max(1_000).optional(),
        mode: AutomationModeSchema.optional(),
        scheduleKind: AutomationScheduleKindSchema.optional(),
        cronExpr: z.string().max(120).nullable().optional(),
        intervalMinutes: z.number().int().min(1).max(525_600).nullable().optional(),
        runAt: z.iso.datetime().nullable().optional(),
        scriptPath: z.string().max(500).nullable().optional(),
        prompt: z.string().max(8_000).nullable().optional(),
        cwd: z.string().max(1_000).nullable().optional(),
        conversationId: ConversationIdSchema.nullable().optional(),
        enabled: z.boolean().optional(),
        respectQuietHours: z.boolean().optional(),
        idleOnly: z.boolean().optional(),
        activeHoursStartMinute: z.number().int().min(0).max(1439).nullable().optional(),
        activeHoursEndMinute: z.number().int().min(0).max(1439).nullable().optional(),
        trigger: AutomationTriggerSchema.optional(),
        expiresAt: z.iso.datetime().nullable().optional(),
        maxRuns: z.number().int().min(1).max(1_000_000).nullable().optional(),
        until: AutomationUntilSchema.nullable().optional(),
        clearExpiresAt: z.boolean().optional(),
        clearMaxRuns: z.boolean().optional(),
        clearUntil: z.boolean().optional(),
        delivery: AutomationDeliverySchema.optional(),
        deliveryChannel: AutomationDeliveryChannelSchema.optional(),
        deliveryTarget: z.string().min(1).max(64).nullable().optional(),
        topic: z.string().min(1).max(64).nullable().optional(),
        clearDeliveryTarget: z.boolean().optional(),
        clearTopic: z.boolean().optional(),
        urgency: AutomationUrgencySchema.optional(),
      }),
      output: AutomationSchema,
    },
    delete: {
      input: z.strictObject({ id: AutomationIdSchema }),
      output: z.strictObject({ deleted: z.boolean() }),
    },
    runNow: {
      input: z.strictObject({ id: AutomationIdSchema }),
      output: AutomationRunSchema,
    },
    runs: {
      input: z.strictObject({
        automationId: AutomationIdSchema.optional(),
        eventSource: z.string().min(1).max(100).optional(),
        eventId: z.string().min(1).max(EVENT_ID_MAX_CHARS).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
        status: AutomationRunStatusSchema.optional(),
      }),
      output: z.strictObject({
        runs: z.array(AutomationRunSchema).max(200),
        total: z.number().int().nonnegative().optional(),
        truncated: z.boolean().optional(),
      }),
    },
    ingestEvent: {
      input: RoutineEventInputSchema,
      output: z.strictObject({
        decisions: z.array(AutomationEventDecisionSchema).max(EVENT_INGEST_RESULT_LIMIT),
        runs: z.array(AutomationRunSchema).max(EVENT_INGEST_RESULT_LIMIT),
        totalDecisions: z.number().int().nonnegative().optional(),
        totalRuns: z.number().int().nonnegative().optional(),
        deferredCount: z.number().int().nonnegative().optional(),
        cancelledCount: z.number().int().nonnegative().optional(),
        truncated: z.boolean().optional(),
      }),
    },
    eventDecisions: {
      input: z.strictObject({
        automationId: AutomationIdSchema.optional(),
        source: z.string().min(1).max(100).optional(),
        eventId: z.string().min(1).max(EVENT_ID_MAX_CHARS).optional(),
        decision: AutomationEventDecisionKindSchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      }),
      output: z.strictObject({
        decisions: z.array(AutomationEventDecisionSchema).max(200),
      }),
    },
  },
  events: {
    changed: z.strictObject({}),
    runCompleted: AutomationRunSchema,
  },
});
