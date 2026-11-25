import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import {
  type CaptureItemsResult,
  formatLocalDate,
  type RescheduleOpts,
  type ScheduleEnergy,
  type ScheduleEntityKind,
  type ScheduleItemKind,
  type ScheduleItemStatus,
  type ScheduleOverview,
  type ScheduleOverviewInput,
  type SchedulePlanDayResult,
  type SchedulePriority,
  type ScheduleRescheduleResult,
  type ScheduleSource,
  type TimeBlockStatus,
  type UpsertScheduleItemInput,
} from './schema.js';
import type { ScheduleStore } from './store.js';

export type ScheduleToolOps = {
  store: () => ScheduleStore;
  overview: (input?: ScheduleOverviewInput) => ScheduleOverview;
  captureItems: (items: readonly UpsertScheduleItemInput[]) => CaptureItemsResult;
  planDay: (date: string, opts?: { apply?: boolean }) => SchedulePlanDayResult;
  reschedule: (
    targetId: string,
    targetKind: ScheduleEntityKind,
    opts: RescheduleOpts,
  ) => ScheduleRescheduleResult;
};

const KindSchema = Type.Union([Type.Literal('event'), Type.Literal('deadline'), Type.Literal('task')]);

const PrioritySchema = Type.Union([
  Type.Literal('low'),
  Type.Literal('normal'),
  Type.Literal('high'),
  Type.Literal('urgent'),
]);

const EnergySchema = Type.Union([Type.Literal('high'), Type.Literal('medium'), Type.Literal('low')]);

const ItemStatusSchema = Type.Union([
  Type.Literal('pending'),
  Type.Literal('scheduled'),
  Type.Literal('done'),
  Type.Literal('cancelled'),
]);

const SourceSchema = Type.Union([
  Type.Literal('chat'),
  Type.Literal('quick_capture'),
  Type.Literal('telegram'),
  Type.Literal('eventkit'),
  Type.Literal('manual'),
]);

const BlockStatusSchema = Type.Union([
  Type.Literal('planned'),
  Type.Literal('done'),
  Type.Literal('skipped'),
]);

const CaptureItemParamSchema = Type.Object({
  id: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  kind: KindSchema,
  title: Type.String({ minLength: 1, maxLength: 300, description: 'Concise item title.' }),
  notes: Type.Optional(Type.String({ maxLength: 4_000 })),
  location: Type.Optional(Type.String({ maxLength: 500 })),
  startAt: Type.Optional(Type.String({ description: 'ISO-8601 datetime with timezone.' })),
  endAt: Type.Optional(Type.String({ description: 'ISO-8601 datetime with timezone.' })),
  dueAt: Type.Optional(Type.String({ description: 'ISO-8601 deadline datetime with timezone.' })),
  durationMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_440 })),
  priority: Type.Optional(PrioritySchema),
  energy: Type.Optional(EnergySchema),
  status: Type.Optional(ItemStatusSchema),
  checklist: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 300 }), { maxItems: 50 })),
  source: Type.Optional(SourceSchema),
  sourceSnippet: Type.Optional(Type.String({ maxLength: 1_000 })),
});

export function scheduleTools(ops: ScheduleToolOps, ctx: ModuleContext): ModuleTool[] {
  const captureTool: ModuleTool = {
    ...defineTool({
      name: 'schedule_capture',
      description:
        'Batch capture events, deadlines, and tasks (including pasted teacher/school notices or quick thoughts) with checklists, conflict checks, and stepped reminder suggestions.',
      replay: 'safe',
      parameters: Type.Object({
        items: Type.Array(CaptureItemParamSchema, {
          minItems: 1,
          maxItems: 30,
          description: 'One or more schedule items extracted from owner input or notices.',
        }),
      }),
      async execute(input) {
        const normalized: UpsertScheduleItemInput[] = input.items.map(entry => ({
          ...(entry.id !== undefined ? { id: entry.id } : {}),
          kind: entry.kind as ScheduleItemKind,
          title: entry.title,
          ...(entry.notes !== undefined ? { notes: entry.notes } : {}),
          ...(entry.location !== undefined ? { location: entry.location } : {}),
          ...(entry.startAt !== undefined ? { startAt: entry.startAt } : {}),
          ...(entry.endAt !== undefined ? { endAt: entry.endAt } : {}),
          ...(entry.dueAt !== undefined ? { dueAt: entry.dueAt } : {}),
          ...(entry.durationMinutes !== undefined ? { durationMinutes: entry.durationMinutes } : {}),
          ...(entry.priority !== undefined ? { priority: entry.priority as SchedulePriority } : {}),
          ...(entry.energy !== undefined ? { energy: entry.energy as ScheduleEnergy } : {}),
          ...(entry.status !== undefined ? { status: entry.status as ScheduleItemStatus } : {}),
          ...(entry.checklist !== undefined ? { checklist: entry.checklist } : {}),
          source: (entry.source as ScheduleSource | undefined) ?? 'chat',
          ...(entry.sourceSnippet !== undefined ? { sourceSnippet: entry.sourceSnippet } : {}),
        }));
        const result = ops.captureItems(normalized);
        return { output: [{ type: 'text', text: JSON.stringify(result) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const overviewTool: ModuleTool = {
    ...defineTool({
      name: 'schedule_overview',
      description:
        'Read the owner schedule overview (items, time blocks, approaching deadlines, and preferences) starting at date (YYYY-MM-DD, default today) for a number of days.',
      replay: 'safe',
      parameters: Type.Object({
        date: Type.Optional(
          Type.String({ minLength: 10, maxLength: 10, description: 'Local date YYYY-MM-DD.' }),
        ),
        days: Type.Optional(
          Type.Integer({ minimum: 1, maximum: 31, description: 'Number of days (default 1).' }),
        ),
        includeCompleted: Type.Optional(Type.Boolean()),
      }),
      async execute(input) {
        const overview = ops.overview({
          ...(input.date !== undefined ? { date: input.date } : {}),
          ...(input.days !== undefined ? { days: input.days } : {}),
          ...(input.includeCompleted !== undefined ? { includeCompleted: input.includeCompleted } : {}),
        });
        return { output: [{ type: 'text', text: JSON.stringify(overview) }] };
      },
    }),
    effect: 'none',
  };

  const planDayTool: ModuleTool = {
    ...defineTool({
      name: 'schedule_plan_day',
      description:
        'Auto-plan a day by fitting pending tasks into free slots around fixed events and locked blocks while matching high-energy tasks to the high-energy window.',
      replay: 'safe',
      parameters: Type.Object({
        date: Type.Optional(
          Type.String({
            minLength: 10,
            maxLength: 10,
            description: 'Local date YYYY-MM-DD (default today).',
          }),
        ),
        apply: Type.Optional(
          Type.Boolean({
            description: 'Persist proposed blocks to the schedule (default true). False previews only.',
          }),
        ),
      }),
      async execute(input) {
        const date = input.date ?? formatLocalDate(ctx.now());
        const result = ops.planDay(date, { apply: input.apply ?? true });
        return { output: [{ type: 'text', text: JSON.stringify(result) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const updateTool: ModuleTool = {
    ...defineTool({
      name: 'schedule_update',
      description:
        'Update, complete, cancel, delete, or cascade-reschedule an existing schedule item or time block by ID.',
      replay: 'safe',
      parameters: Type.Object({
        targetKind: Type.Union([Type.Literal('item'), Type.Literal('block')]),
        targetId: Type.String({ minLength: 1, maxLength: 200 }),
        action: Type.Optional(
          Type.Union([Type.Literal('update'), Type.Literal('reschedule'), Type.Literal('delete')], {
            description: 'Default is update.',
          }),
        ),
        title: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
        notes: Type.Optional(Type.String({ maxLength: 4_000 })),
        location: Type.Optional(Type.String({ maxLength: 500 })),
        startAt: Type.Optional(Type.String({ description: 'ISO-8601 datetime for update or reschedule.' })),
        endAt: Type.Optional(Type.String({ description: 'ISO-8601 datetime for update or reschedule.' })),
        dueAt: Type.Optional(Type.String({ description: 'ISO-8601 deadline datetime.' })),
        durationMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_440 })),
        priority: Type.Optional(PrioritySchema),
        energy: Type.Optional(EnergySchema),
        itemStatus: Type.Optional(ItemStatusSchema),
        blockStatus: Type.Optional(BlockStatusSchema),
        checklist: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 300 }), { maxItems: 50 })),
        locked: Type.Optional(Type.Boolean()),
        shiftMinutes: Type.Optional(
          Type.Integer({
            minimum: -10_080,
            maximum: 10_080,
            description: 'Relative shift in minutes for reschedule.',
          }),
        ),
      }),
      async execute(input) {
        const action = input.action ?? 'update';
        const store = ops.store();

        if (action === 'delete') {
          const deleted =
            input.targetKind === 'item'
              ? store.deleteItem(input.targetId)
              : store.deleteBlock(input.targetId);
          return {
            output: [
              {
                type: 'text',
                text: JSON.stringify({ targetKind: input.targetKind, targetId: input.targetId, deleted }),
              },
            ],
          };
        }

        if (action === 'reschedule') {
          const result = ops.reschedule(input.targetId, input.targetKind as ScheduleEntityKind, {
            ...(input.startAt !== undefined ? { newStartAt: input.startAt } : {}),
            ...(input.endAt !== undefined ? { newEndAt: input.endAt } : {}),
            ...(input.shiftMinutes !== undefined ? { shiftMinutes: input.shiftMinutes } : {}),
            ...(input.locked !== undefined ? { lockTarget: input.locked } : {}),
          });
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        }

        if (input.targetKind === 'item') {
          const existing = store.getItem(input.targetId);
          if (!existing) throw new Error('schedule_item_not_found');
          const updated = store.upsertItem({
            id: existing.id,
            kind: existing.kind,
            title: input.title ?? existing.title,
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            ...(input.location !== undefined ? { location: input.location } : {}),
            ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
            ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
            ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
            ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
            ...(input.priority !== undefined ? { priority: input.priority as SchedulePriority } : {}),
            ...(input.energy !== undefined ? { energy: input.energy as ScheduleEnergy } : {}),
            ...(input.itemStatus !== undefined ? { status: input.itemStatus as ScheduleItemStatus } : {}),
            ...(input.checklist !== undefined ? { checklist: input.checklist } : {}),
          });
          return { output: [{ type: 'text', text: JSON.stringify({ item: updated }) }] };
        }

        const existingBlock = store.getBlock(input.targetId);
        if (!existingBlock) throw new Error('time_block_not_found');
        const updatedBlock = store.upsertBlock({
          id: existingBlock.id,
          itemId: existingBlock.itemId,
          title: input.title ?? existingBlock.title,
          startAt: input.startAt ?? existingBlock.startAt,
          endAt: input.endAt ?? existingBlock.endAt,
          locked: input.locked ?? existingBlock.locked,
          status: (input.blockStatus as TimeBlockStatus | undefined) ?? existingBlock.status,
          externalId: existingBlock.externalId,
        });
        return { output: [{ type: 'text', text: JSON.stringify({ block: updatedBlock }) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  return [captureTool, overviewTool, planDayTool, updateTool].map(tool => ({
    ...tool,
    deferred: true as const,
  }));
}
