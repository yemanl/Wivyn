import { defineTool, type ModuleTool, Type } from '../../runtime/module.js';
import type {
  Automation,
  AutomationRun,
  CreateAutomationInput,
  StandingOrder,
  UpdateAutomationInput,
  UpsertStandingOrderInput,
} from './schema.js';

export type AutomationToolActions = {
  list(includeDisabled?: boolean): Automation[];
  create(input: CreateAutomationInput): Automation;
  update(input: UpdateAutomationInput): Automation;
  runNow(id: string): Promise<AutomationRun>;
  upsertStandingOrder(input: UpsertStandingOrderInput): StandingOrder;
};

const modeSchema = Type.Union([
  Type.Literal('script_only'),
  Type.Literal('agent'),
  Type.Literal('code_dry_run'),
]);

const scheduleKindSchema = Type.Union([Type.Literal('cron'), Type.Literal('interval'), Type.Literal('once')]);

export function automationTools(actions: () => AutomationToolActions): ModuleTool[] {
  const createTool: ModuleTool = {
    ...defineTool({
      name: 'automation_create',
      description:
        'Create a scheduled automation (`script_only` zero-token watchdog under `<home>/scripts/`, `agent` background prompt, or `code_dry_run` LayerFS staged branch run).',
      replay: 'safe',
      parameters: Type.Object({
        name: Type.String({ minLength: 1, maxLength: 200 }),
        description: Type.Optional(Type.String({ maxLength: 1000 })),
        mode: modeSchema,
        scheduleKind: scheduleKindSchema,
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
      }),
      async execute(input) {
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
      description: 'List configured automations and their schedules.',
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
        'Update an existing automation by ID (enable/disable, change schedule, prompt, or gating).',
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
      }),
      async execute(input) {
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
      async execute(input) {
        const run = await actions().runNow(input.id);
        return { output: [{ type: 'text', text: JSON.stringify(run) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const standingOrderSetTool: ModuleTool = {
    ...defineTool({
      name: 'standing_order_set',
      description:
        'Create or update an ongoing standing order from the owner (injected concisely into future prompts while enabled).',
      replay: 'safe',
      parameters: Type.Object({
        id: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        title: Type.String({ minLength: 1, maxLength: 200 }),
        scope: Type.Optional(Type.String({ maxLength: 200 })),
        instructions: Type.String({ minLength: 1, maxLength: 4000 }),
        boundaries: Type.Optional(Type.String({ maxLength: 2000 })),
        enabled: Type.Optional(Type.Boolean()),
      }),
      async execute(input) {
        const order = actions().upsertStandingOrder(input);
        return { output: [{ type: 'text', text: JSON.stringify(order) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  return [createTool, listTool, updateTool, runNowTool, standingOrderSetTool].map(tool => ({
    ...tool,
    deferred: true as const,
  }));
}
