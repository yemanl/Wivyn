import { ModuleError } from '@wivyn/protocol';
import type { ConversationId } from '../../runtime/module.js';
import { defineTool, type ModuleTool, Type } from '../../runtime/module.js';
import {
  type Automation,
  type AutomationEventDecision,
  type AutomationEventDecisionKind,
  type AutomationRun,
  type AutomationRunStatus,
  type CreateAutomationInput,
  ROUTINE_SILENT_TOOL,
  type UpdateAutomationInput,
} from './schema.js';

export type AutomationToolActions = {
  isOwner(native: ConversationId, taskId: number): Promise<boolean>;
  list(includeDisabled?: boolean): Automation[];
  create(input: CreateAutomationInput): Automation;
  update(input: UpdateAutomationInput): Automation;
  runNow(id: string, options?: { callerNativeConversationId?: ConversationId }): Promise<AutomationRun>;
  runs(options?: {
    automationId?: string;
    status?: AutomationRunStatus;
    limit?: number;
    offset?: number;
  }): { runs: AutomationRun[]; total: number; truncated: boolean };
  eventDecisions(options?: {
    automationId?: string;
    source?: string;
    decision?: AutomationEventDecisionKind;
    limit?: number;
  }): AutomationEventDecision[];
  isRoutineTurn(nativeConversationId: ConversationId): Promise<boolean>;
};

const modeSchema = Type.Union([
  Type.Literal('script_only'),
  Type.Literal('agent'),
  Type.Literal('code_dry_run'),
]);

const scheduleKindSchema = Type.Union([Type.Literal('cron'), Type.Literal('interval'), Type.Literal('once')]);

const runStatusSchema = Type.Union([
  Type.Literal('running'),
  Type.Literal('succeeded'),
  Type.Literal('silent'),
  Type.Literal('failed'),
  Type.Literal('skipped'),
]);

const decisionKindSchema = Type.Union([Type.Literal('allowed'), Type.Literal('dropped')]);

const deliverySchema = Type.Union([
  Type.Literal('immediate'),
  Type.Literal('digest'),
  Type.Literal('muted'),
]);

const deliveryChannelSchema = Type.Union([
  Type.Literal('default'),
  Type.Literal('desktop'),
  Type.Literal('telegram'),
  Type.Literal('both'),
]);

const urgencySchema = Type.Union([Type.Literal('urgent'), Type.Literal('normal')]);

const filterOpSchema = Type.Union([
  Type.Literal('eq'),
  Type.Literal('neq'),
  Type.Literal('in'),
  Type.Literal('not_in'),
  Type.Literal('contains'),
  Type.Literal('not_contains'),
  Type.Literal('starts_with'),
  Type.Literal('ends_with'),
  Type.Literal('exists'),
  Type.Literal('not_exists'),
  Type.Literal('gt'),
  Type.Literal('gte'),
  Type.Literal('lt'),
  Type.Literal('lte'),
]);

const eventFilterRuleSchema = Type.Object({
  field: Type.String({ minLength: 1, maxLength: 200 }),
  op: filterOpSchema,
  value: Type.Optional(Type.Unknown()),
  caseInsensitive: Type.Optional(Type.Boolean()),
});

const eventFilterSchema = Type.Object({
  mode: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('any')])),
  rules: Type.Array(eventFilterRuleSchema, { minItems: 1, maxItems: 32 }),
});

const triggerSchema = Type.Union([
  Type.Object({
    kind: Type.Literal('schedule'),
  }),
  Type.Object({
    kind: Type.Literal('event'),
    source: Type.String({ minLength: 1, maxLength: 100 }),
    eventTypes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 64 })),
    filter: Type.Optional(eventFilterSchema),
  }),
]);

const untilSchema = Type.Union([
  Type.Object({
    kind: Type.Literal('event'),
    source: Type.String({ minLength: 1, maxLength: 100 }),
    eventTypes: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 64 })),
    filter: Type.Optional(eventFilterSchema),
  }),
  Type.Object({
    kind: Type.Literal('first_success'),
  }),
]);

export function automationTools(actions: () => AutomationToolActions): ModuleTool[] {
  const reportSilentTool: ModuleTool = {
    ...defineTool({
      name: ROUTINE_SILENT_TOOL,
      description:
        'Report that a routine run found nothing new or actionable to notify the owner about, ending the routine turn silently.',
      replay: 'safe',
      parameters: Type.Object({
        reason: Type.Optional(
          Type.String({
            maxLength: 500,
            description: 'Concise reason why nothing new needs reporting.',
          }),
        ),
      }),
      async execute(input, call) {
        const allowed = await actions().isRoutineTurn(call.conversationId);
        if (!allowed) {
          return {
            isError: true,
            output: [{ type: 'text', text: `${ROUTINE_SILENT_TOOL} is only available during routine runs.` }],
          };
        }
        const trimmedReason = input.reason?.trim().slice(0, 500) || null;
        return {
          output: [{ type: 'text', text: 'Recorded silent routine outcome.' }],
          details: { silent: true as const, reason: trimmedReason },
          control: { terminate: true },
        };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const createTool: ModuleTool = {
    ...defineTool({
      name: 'automation_create',
      description:
        'Create a scheduled or event-triggered routine (`script_only` zero-token watchdog under `<home>/scripts/`, `agent` background prompt, or `code_dry_run` LayerFS staged branch run), with optional filters and bounds (`expiresAt`, `maxRuns`, `until`).',
      replay: 'safe',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 200 }),
        description: Type.Optional(Type.String({ maxLength: 1000 })),
        mode: modeSchema,
        scheduleKind: Type.Optional(scheduleKindSchema),
        cronExpr: Type.Optional(
          Type.String({
            maxLength: 120,
            description: '5-field cron expression (minute hour dom month dow) when scheduleKind is cron.',
          }),
        ),
        intervalMinutes: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: 525_600,
            description: 'Interval in minutes when scheduleKind is interval.',
          }),
        ),
        runAt: Type.Optional(Type.String({ description: 'ISO-8601 datetime when scheduleKind is once.' })),
        scriptPath: Type.Optional(
          Type.String({
            maxLength: 500,
            description: 'Relative path inside `<home>/scripts/` when mode is script_only.',
          }),
        ),
        prompt: Type.Optional(
          Type.String({
            maxLength: 8000,
            description: 'Prompt text when mode is agent or code_dry_run.',
          }),
        ),
        cwd: Type.Optional(Type.String({ maxLength: 1000 })),
        conversationId: Type.Optional(Type.String({ maxLength: 200 })),
        enabled: Type.Optional(Type.Boolean()),
        respectQuietHours: Type.Optional(Type.Boolean()),
        idleOnly: Type.Optional(Type.Boolean()),
        activeHoursStartMinute: Type.Optional(Type.Integer({ minimum: 0, maximum: 1439 })),
        activeHoursEndMinute: Type.Optional(Type.Integer({ minimum: 0, maximum: 1439 })),
        trigger: Type.Optional(triggerSchema),
        expiresAt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        maxRuns: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000 }), Type.Null()])),
        until: Type.Optional(Type.Union([untilSchema, Type.Null()])),
        delivery: Type.Optional(deliverySchema),
        deliveryChannel: Type.Optional(deliveryChannelSchema),
        deliveryTarget: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
        topic: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
        urgency: Type.Optional(urgencySchema),
      }),
      async execute(input, call) {
        if (!(await actions().isOwner(call.conversationId, call.taskId))) {
          return { isError: true, output: [{ type: 'text', text: 'owner_provenance_required' }] };
        }
        const created = actions().create({
          ...input,
          conversationId: input.conversationId as CreateAutomationInput['conversationId'],
        });
        return { output: [{ type: 'text', text: JSON.stringify(created) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const listTool: ModuleTool = {
    ...defineTool({
      name: 'automation_list',
      description: 'List configured automations and routines with their triggers, schedules, and bounds.',
      replay: 'safe',
      parameters: Type.Object({
        includeDisabled: Type.Optional(Type.Boolean()),
      }),
      async execute(input) {
        const items = actions().list(input.includeDisabled ?? true);
        return { output: [{ type: 'text', text: JSON.stringify({ automations: items }) }] };
      },
    }),
    effect: 'none',
  };

  const updateTool: ModuleTool = {
    ...defineTool({
      name: 'automation_update',
      description:
        'Update an existing automation/routine by ID (enable/disable, change trigger, schedule, prompt, gating, or stop bounds).',
      replay: 'safe',
      parameters: Type.Object({
        id: Type.String({ minLength: 1, maxLength: 200 }),
        name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        description: Type.Optional(Type.String({ maxLength: 1000 })),
        mode: Type.Optional(modeSchema),
        scheduleKind: Type.Optional(scheduleKindSchema),
        cronExpr: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
        intervalMinutes: Type.Optional(
          Type.Union([Type.Integer({ minimum: 1, maximum: 525_600 }), Type.Null()]),
        ),
        runAt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        scriptPath: Type.Optional(Type.Union([Type.String({ maxLength: 500 }), Type.Null()])),
        prompt: Type.Optional(Type.Union([Type.String({ maxLength: 8000 }), Type.Null()])),
        cwd: Type.Optional(Type.Union([Type.String({ maxLength: 1000 }), Type.Null()])),
        conversationId: Type.Optional(Type.Union([Type.String({ maxLength: 200 }), Type.Null()])),
        enabled: Type.Optional(Type.Boolean()),
        respectQuietHours: Type.Optional(Type.Boolean()),
        idleOnly: Type.Optional(Type.Boolean()),
        activeHoursStartMinute: Type.Optional(
          Type.Union([Type.Integer({ minimum: 0, maximum: 1439 }), Type.Null()]),
        ),
        activeHoursEndMinute: Type.Optional(
          Type.Union([Type.Integer({ minimum: 0, maximum: 1439 }), Type.Null()]),
        ),
        trigger: Type.Optional(triggerSchema),
        expiresAt: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        maxRuns: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1_000_000 }), Type.Null()])),
        until: Type.Optional(Type.Union([untilSchema, Type.Null()])),
        clearExpiresAt: Type.Optional(Type.Boolean()),
        clearMaxRuns: Type.Optional(Type.Boolean()),
        clearUntil: Type.Optional(Type.Boolean()),
        delivery: Type.Optional(deliverySchema),
        deliveryChannel: Type.Optional(deliveryChannelSchema),
        deliveryTarget: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
        topic: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()])),
        clearDeliveryTarget: Type.Optional(Type.Boolean()),
        clearTopic: Type.Optional(Type.Boolean()),
        urgency: Type.Optional(urgencySchema),
      }),
      async execute(input, call) {
        const routing = ['delivery','deliveryChannel','deliveryTarget','topic','urgency','clearDeliveryTarget','clearTopic'];
        if (routing.some(key => Object.hasOwn(input, key)) && !(await actions().isOwner(call.conversationId, call.taskId))) {
          return { isError: true, output: [{ type: 'text', text: 'owner_provenance_required' }] };
        }
        const updated = actions().update({
          ...input,
          conversationId: input.conversationId as UpdateAutomationInput['conversationId'],
        });
        return { output: [{ type: 'text', text: JSON.stringify(updated) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const runNowTool: ModuleTool = {
    ...defineTool({
      name: 'automation_run_now',
      description: 'Trigger an automation immediately by ID and return the recorded run result.',
      replay: 'safe',
      parameters: Type.Object({
        id: Type.String({ minLength: 1, maxLength: 200 }),
      }),
      async execute(input, call) {
        try {
          const run = await actions().runNow(input.id, { callerNativeConversationId: call.conversationId });
          return { output: [{ type: 'text', text: JSON.stringify(run) }] };
        } catch (error) {
          if (error instanceof ModuleError) {
            return {
              isError: true,
              output: [{ type: 'text', text: error.code }],
            };
          }
          throw error;
        }
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const runsTool: ModuleTool = {
    ...defineTool({
      name: 'automation_runs',
      description: 'Query durable routine execution history (start/end, status, silent reason, and failure details).',
      replay: 'safe',
      parameters: Type.Object({
        automationId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        status: Type.Optional(runStatusSchema),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        offset: Type.Optional(Type.Integer({ minimum: 0 })),
      }),
      async execute(input) {
        const page = actions().runs({
          ...(input.automationId !== undefined ? { automationId: input.automationId } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.offset !== undefined ? { offset: input.offset } : {}),
        });
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                runs: page.runs,
                total: page.total,
                ...(page.truncated ? { truncated: true } : {}),
              }),
            },
          ],
        };
      },
    }),
    effect: 'none',
  };

  const eventDecisionsTool: ModuleTool = {
    ...defineTool({
      name: 'automation_event_decisions',
      description: 'Query event filter audit decisions (allowed or dropped events with reasons and linked run IDs).',
      replay: 'safe',
      parameters: Type.Object({
        automationId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        source: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
        decision: Type.Optional(decisionKindSchema),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
      }),
      async execute(input) {
        const decisions = actions().eventDecisions({
          ...(input.automationId !== undefined ? { automationId: input.automationId } : {}),
          ...(input.source !== undefined ? { source: input.source } : {}),
          ...(input.decision !== undefined ? { decision: input.decision } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });
        return { output: [{ type: 'text', text: JSON.stringify({ decisions }) }] };
      },
    }),
    effect: 'none',
  };


  const deferredTools: ModuleTool[] = [
    createTool,
    listTool,
    updateTool,
    runNowTool,
    runsTool,
    eventDecisionsTool,
  ].map(tool => ({
    ...tool,
    deferred: true as const,
  }));

  return [reportSilentTool, ...deferredTools];
}
