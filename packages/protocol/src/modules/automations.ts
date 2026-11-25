import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';

export const AutomationIdSchema = z.string().min(1).max(200);
export const AutomationModeSchema = z.enum(['script_only', 'agent', 'code_dry_run']);
export const AutomationScheduleKindSchema = z.enum(['cron', 'interval', 'once']);
export const AutomationRunStatusSchema = z.enum(['running', 'succeeded', 'silent', 'failed', 'skipped']);

export const StandingOrderSchema = z.strictObject({
  id: AutomationIdSchema,
  title: z.string().min(1).max(200),
  scope: z.string().max(200),
  instructions: z.string().min(1).max(4_000),
  boundaries: z.string().max(2_000),
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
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
});

export type AutomationMode = z.infer<typeof AutomationModeSchema>;
export type AutomationScheduleKind = z.infer<typeof AutomationScheduleKindSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
export type StandingOrder = z.infer<typeof StandingOrderSchema>;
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
        scheduleKind: AutomationScheduleKindSchema,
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
        limit: z.number().int().min(1).max(200).optional(),
      }),
      output: z.strictObject({
        runs: z.array(AutomationRunSchema).max(200),
      }),
    },
    standingOrders: {
      input: z.strictObject({
        includeDisabled: z.boolean().optional(),
      }),
      output: z.strictObject({
        orders: z.array(StandingOrderSchema).max(200),
      }),
    },
    upsertStandingOrder: {
      input: z.strictObject({
        id: AutomationIdSchema.optional(),
        title: z.string().min(1).max(200),
        scope: z.string().max(200).optional(),
        instructions: z.string().min(1).max(4_000),
        boundaries: z.string().max(2_000).optional(),
        enabled: z.boolean().optional(),
      }),
      output: StandingOrderSchema,
    },
    deleteStandingOrder: {
      input: z.strictObject({ id: AutomationIdSchema }),
      output: z.strictObject({ deleted: z.boolean() }),
    },
  },
  events: {
    changed: z.strictObject({}),
    runCompleted: AutomationRunSchema,
  },
});
