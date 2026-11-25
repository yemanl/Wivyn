import { ConversationIdSchema, defineContract } from '@wivyn/protocol';
import { z } from 'zod';

export const AUTOMATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS standing_orders (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL,
  boundaries TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK(mode IN ('script_only', 'agent', 'code_dry_run')),
  schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('cron', 'interval', 'once')),
  cron_expr TEXT,
  interval_minutes INTEGER,
  run_at INTEGER,
  script_path TEXT,
  prompt TEXT,
  cwd TEXT,
  conversation_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
  idle_only INTEGER NOT NULL DEFAULT 0,
  active_hours_start_minute INTEGER,
  active_hours_end_minute INTEGER,
  last_run_at INTEGER,
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS automations_due ON automations(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'silent', 'failed', 'skipped')),
  reason TEXT,
  summary TEXT,
  stdout TEXT,
  conversation_id TEXT,
  staged_branch TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  error TEXT
);

CREATE INDEX IF NOT EXISTS automation_runs_by_automation
  ON automation_runs(automation_id, started_at DESC);
CREATE INDEX IF NOT EXISTS automation_runs_started
  ON automation_runs(started_at DESC);
`;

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

export const automationsContract = defineContract({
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

export type AutomationMode = z.infer<typeof AutomationModeSchema>;
export type AutomationScheduleKind = z.infer<typeof AutomationScheduleKindSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
export type StandingOrder = z.infer<typeof StandingOrderSchema>;
export type Automation = z.infer<typeof AutomationSchema>;
export type AutomationRun = z.infer<typeof AutomationRunSchema>;
export type CreateAutomationInput = z.input<typeof automationsContract.methods.create.input>;
export type UpdateAutomationInput = z.input<typeof automationsContract.methods.update.input>;
export type UpsertStandingOrderInput = z.input<typeof automationsContract.methods.upsertStandingOrder.input>;
