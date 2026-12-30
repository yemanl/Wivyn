import {
  type Automation,
  type AutomationDelivery,
  AutomationDeliverySchema,
  type AutomationDeliveryChannel,
  AutomationDeliveryChannelSchema,
  type AutomationUrgency,
  AutomationUrgencySchema,
  type AutomationEventDecision,
  type AutomationEventDecisionKind,
  AutomationEventDecisionKindSchema,
  AutomationEventDecisionSchema,
  AutomationIdSchema,
  type AutomationMode,
  AutomationModeSchema,
  type AutomationRun,
  type AutomationRunStatus,
  AutomationRunStatusSchema,
  type AutomationRunTriggerKind,
  AutomationRunTriggerKindSchema,
  AutomationRunSchema,
  type AutomationScheduleKind,
  AutomationScheduleKindSchema,
  AutomationSchema,
  type AutomationTrigger,
  AutomationTriggerSchema,
  type AutomationUntil,
  AutomationUntilSchema,
  automations as automationsContract,
  type EventFilter,
  type EventFilterMode,
  EventFilterModeSchema,
  type EventFilterOp,
  EventFilterOpSchema,
  type EventFilterRule,
  EventFilterRuleSchema,
  EventFilterSchema,
  type RoutineEventInput,
  RoutineEventInputSchema,
} from '@wivyn/protocol';
import { z } from 'zod';

export {
  automationsContract,
  AutomationDeliveryChannelSchema,
  AutomationDeliverySchema,
  AutomationEventDecisionKindSchema,
  AutomationUrgencySchema,
  AutomationEventDecisionSchema,
  AutomationIdSchema,
  AutomationModeSchema,
  AutomationRunSchema,
  AutomationRunStatusSchema,
  AutomationRunTriggerKindSchema,
  AutomationScheduleKindSchema,
  AutomationSchema,
  AutomationTriggerSchema,
  AutomationUntilSchema,
  EventFilterModeSchema,
  EventFilterOpSchema,
  EventFilterRuleSchema,
  EventFilterSchema,
  RoutineEventInputSchema,
  type Automation,
  type AutomationDelivery,
  type AutomationDeliveryChannel,
  type AutomationUrgency,
  type AutomationEventDecision,
  type AutomationEventDecisionKind,
  type AutomationMode,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationRunTriggerKind,
  type AutomationScheduleKind,
  type AutomationTrigger,
  type AutomationUntil,
  type EventFilter,
  type EventFilterMode,
  type EventFilterOp,
  type EventFilterRule,
  type RoutineEventInput,
};

export const ROUTINE_SILENT_TOOL = 'routine_report_silent' as const;

export const RoutineSilentDetailsSchema = z.strictObject({
  silent: z.literal(true),
  reason: z.string().max(500).nullable(),
});

export type RoutineSilentDetails = z.infer<typeof RoutineSilentDetailsSchema>;

export const AUTOMATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK(mode IN ('script_only', 'agent')),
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
  updated_at INTEGER NOT NULL,
  trigger_kind TEXT NOT NULL DEFAULT 'schedule' CHECK(trigger_kind IN ('schedule', 'event')),
  trigger_json TEXT,
  expires_at INTEGER,
  max_runs INTEGER,
  until_json TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  disabled_at INTEGER,
  disabled_reason TEXT,
  config_rev INTEGER NOT NULL DEFAULT 0,
  lifecycle_gen INTEGER NOT NULL DEFAULT 1,
  delivery TEXT NOT NULL DEFAULT 'immediate' CHECK(delivery IN ('immediate', 'digest', 'muted')),
  delivery_channel TEXT NOT NULL DEFAULT 'default' CHECK(delivery_channel IN ('default', 'desktop', 'telegram', 'both')),
  delivery_target TEXT,
  topic TEXT,
  urgency TEXT NOT NULL DEFAULT 'normal' CHECK(urgency IN ('urgent', 'normal'))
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
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  error TEXT,
  trigger_kind TEXT,
  event_source TEXT,
  event_type TEXT,
  event_id TEXT,
  request_id TEXT,
  silent_reason TEXT
);

CREATE INDEX IF NOT EXISTS automation_runs_by_automation
  ON automation_runs(automation_id, started_at DESC);
CREATE INDEX IF NOT EXISTS automation_runs_started
  ON automation_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS automation_event_decisions (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subject TEXT,
  decision TEXT NOT NULL CHECK(decision IN ('allowed', 'dropped')),
  reason TEXT NOT NULL,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  payload_preview TEXT,
  decided_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS automation_event_decisions_by_automation
  ON automation_event_decisions(automation_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS automation_event_decisions_decided
  ON automation_event_decisions(decided_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS automation_event_decisions_dedup
  ON automation_event_decisions(automation_id, source, event_id)
  WHERE decision = 'allowed';

CREATE TABLE IF NOT EXISTS automation_retired_cleanup (
  run_id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  conversation_id TEXT,
  request_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_source_cursors (
  source_id TEXT PRIMARY KEY,
  cursor TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_deferred_payloads (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subject TEXT,
  occurred_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  metadata_json TEXT,
  payload_preview TEXT,
  byte_size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_deferred_events (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  subject TEXT,
  occurred_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  metadata_json TEXT,
  payload_preview TEXT,
  enqueued_at INTEGER NOT NULL,
  lifecycle_gen INTEGER NOT NULL DEFAULT 1,
  payload_id TEXT REFERENCES automation_deferred_payloads(id) ON DELETE CASCADE,
  byte_size INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS automation_deferred_events_dedup
  ON automation_deferred_events(automation_id, source, event_id);
CREATE INDEX IF NOT EXISTS automation_deferred_events_queue
  ON automation_deferred_events(automation_id, enqueued_at ASC);
`;

export const AUTOMATIONS_M4_INDEXES = `
CREATE INDEX IF NOT EXISTS automations_enabled_trigger
  ON automations(enabled, trigger_kind);
CREATE INDEX IF NOT EXISTS automations_enabled_expires
  ON automations(enabled, expires_at)
  WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS automation_runs_status
  ON automation_runs(status);
CREATE INDEX IF NOT EXISTS automation_runs_event
  ON automation_runs(event_id, started_at DESC)
  WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS automation_event_decisions_event
  ON automation_event_decisions(event_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS automation_deferred_events_payload
  ON automation_deferred_events(payload_id)
  WHERE payload_id IS NOT NULL;
`;

export type CreateAutomationInput = z.input<typeof automationsContract.methods.create.input>;
export type UpdateAutomationInput = z.input<typeof automationsContract.methods.update.input>;
export type RunsQueryInput = z.input<typeof automationsContract.methods.runs.input>;
export type EventDecisionsQueryInput = z.input<typeof automationsContract.methods.eventDecisions.input>;
