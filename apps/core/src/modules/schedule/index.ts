import { serve } from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';
import {
  planDay as computeDayPlan,
  computeDeadlineReminderOffsets,
  detectConflicts,
  rescheduleWithCascade,
} from './planner.js';
import {
  type CaptureItemsResult,
  DAY_MS,
  formatLocalDate,
  formatLocalTime,
  itemIntervalMs,
  parseLocalDateStart,
  type ReminderSuggestion,
  type RescheduleOpts,
  type ScheduleConflict,
  type ScheduleEntityKind,
  type ScheduleOverview,
  type ScheduleOverviewInput,
  type SchedulePlanDayResult,
  type SchedulePrefs,
  type SchedulePrefsPatch,
  type ScheduleRescheduleResult,
  scheduleContract,
  type UpsertScheduleItemInput,
} from './schema.js';
import { openScheduleStore, type ScheduleStore } from './store.js';
import { scheduleTools } from './tools.js';

const MAX_PROMPT_CHARS = 1_200;

const SCHEDULE_GUIDE = [
  'Schedule & two-way Apple Calendar tools are deferred: call `tool_search({ query: "schedule" })` then invoke them directly by name.',
  '- `schedule_capture`: batch-extract events, deadlines & tasks (including pasted notices) with checklists, conflict checks & reminder suggestions (pair with `reminder_set`).',
  '- `schedule_overview`: read timeline/deadlines/prefs; `schedule_plan_day`: energy-aware time-blocking; `schedule_update`: edit/complete/delete or cascade-reschedule.',
].join('\n');

export interface ScheduleApi {
  overview(input?: ScheduleOverviewInput): ScheduleOverview;
  captureItems(items: readonly UpsertScheduleItemInput[]): CaptureItemsResult;
  planDay(date: string, opts?: { apply?: boolean }): SchedulePlanDayResult;
  reschedule(
    targetId: string,
    targetKind: ScheduleEntityKind,
    opts: RescheduleOpts,
  ): ScheduleRescheduleResult;
  getPrefs(): SchedulePrefs;
  setPrefs(patch: SchedulePrefsPatch): SchedulePrefs;
  promptSummary(nowMs: number): string | undefined;
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    schedule: ScheduleApi;
  }
}

export function formatPromptSummary(store: ScheduleStore, nowMs: number): string | undefined {
  const today = formatLocalDate(nowMs);
  const dayStart = parseLocalDateStart(today);
  const dayEnd = dayStart + DAY_MS;

  const todayEvents = store
    .listItemsInRange(dayStart, dayEnd, false)
    .filter(item => item.kind === 'event' && item.startAt !== null);
  const todayBlocks = store.listBlocksInRange(dayStart, dayEnd, false);
  // Anchor upcoming deadlines to local calendar day boundaries (today + next 2 days) rather than a
  // sliding `nowMs` clock so the system prompt prefix stays cache-stable throughout the day.
  const upcomingDeadlines = store.listDeadlinesInRange(dayStart, dayStart + 3 * DAY_MS);

  if (todayEvents.length === 0 && todayBlocks.length === 0 && upcomingDeadlines.length === 0) {
    return undefined;
  }

  type TimelineRow = { startMs: number; line: string };
  const timeline: TimelineRow[] = [];

  for (const ev of todayEvents) {
    const iv = itemIntervalMs(ev);
    if (!iv) continue;
    const loc = ev.location ? ` @ ${ev.location}` : '';
    timeline.push({
      startMs: iv.startMs,
      line: `- ${formatLocalTime(iv.startMs)}-${formatLocalTime(iv.endMs)} ${ev.title}${loc}`,
    });
  }

  for (const block of todayBlocks) {
    const bStart = Date.parse(block.startAt);
    const bEnd = Date.parse(block.endAt);
    const tag = block.locked ? '[locked]' : block.status === 'done' ? '[done]' : '[block]';
    timeline.push({
      startMs: bStart,
      line: `- ${formatLocalTime(bStart)}-${formatLocalTime(bEnd)} ${block.title} ${tag}`,
    });
  }

  timeline.sort((a, b) => a.startMs - b.startMs);

  const lines: string[] = [`Schedule (${today}):`];
  for (const entry of timeline) {
    lines.push(entry.line);
  }

  if (upcomingDeadlines.length > 0) {
    lines.push('Deadlines (48h):');
    for (const ddl of upcomingDeadlines) {
      const dueMs = Date.parse(ddl.dueAt!);
      const dueStr = `${formatLocalDate(dueMs)} ${formatLocalTime(dueMs)}`;
      const checkInfo = ddl.checklist.length > 0 ? ` (${ddl.checklist.length} steps)` : '';
      lines.push(`- [${ddl.priority}] ${dueStr} ${ddl.title}${checkInfo}`);
    }
  }

  const text = lines.join('\n');
  if (text.length <= MAX_PROMPT_CHARS) return text;
  return `${text.slice(0, MAX_PROMPT_CHARS - 1)}…`;
}

export default defineModule(ctx => {
  let store: ScheduleStore | undefined;

  function requireStore(): ScheduleStore {
    if (!store) throw new Error('schedule_store_not_open');
    return store;
  }

  const api: ScheduleApi = {
    overview(input = {}) {
      const s = requireStore();
      const date = input.date ?? formatLocalDate(ctx.now());
      const days = input.days ?? 1;
      const includeCompleted = input.includeCompleted ?? false;
      const rangeStartMs = parseLocalDateStart(date);
      const rangeEndMs = rangeStartMs + days * DAY_MS;
      const items = s.listItemsInRange(rangeStartMs, rangeEndMs, includeCompleted);
      const blocks = s.listBlocksInRange(rangeStartMs, rangeEndMs, includeCompleted);
      const nowMs = ctx.now();
      const deadlines = s.listDeadlinesInRange(
        Math.min(nowMs, rangeStartMs),
        Math.max(rangeEndMs, nowMs + 7 * DAY_MS),
      );
      return {
        date,
        rangeStart: new Date(rangeStartMs).toISOString(),
        rangeEnd: new Date(rangeEndMs).toISOString(),
        items,
        blocks,
        deadlines,
        prefs: s.getPrefs(),
      };
    },

    captureItems(inputs) {
      const s = requireStore();
      const nowMs = ctx.now();
      const created: ReturnType<ScheduleStore['upsertItem']>[] = [];
      const conflictReport: Array<{ itemId: string; conflicts: ScheduleConflict[] }> = [];
      const reminderSuggestions: ReminderSuggestion[] = [];

      for (const entry of inputs) {
        const saved = s.upsertItem(entry);
        created.push(saved);

        const iv = itemIntervalMs(saved);
        if (iv) {
          const allItems = s.listItems({ includeCompleted: false });
          const allBlocks = s.listBlocks({ includeSkipped: false });
          const conflicts = detectConflicts(allItems, allBlocks, iv.startMs, iv.endMs, saved.id);
          if (conflicts.length > 0) {
            conflictReport.push({ itemId: saved.id, conflicts });
          }
        }

        if (saved.dueAt) {
          const dueMs = Date.parse(saved.dueAt);
          const offsets = computeDeadlineReminderOffsets(dueMs, saved.priority, nowMs);
          for (const offset of offsets) {
            reminderSuggestions.push({
              itemId: saved.id,
              itemTitle: saved.title,
              dueAt: saved.dueAt,
              at: offset.at,
              atMs: offset.atMs,
              label: offset.label,
            });
          }
        }
      }

      return { items: created, conflicts: conflictReport, reminderSuggestions };
    },

    planDay(date, opts = {}) {
      const s = requireStore();
      const prefs = s.getPrefs();
      const dayStartMs = parseLocalDateStart(date);
      const dayEndMs = dayStartMs + DAY_MS;
      const items = s.listItems({ includeCompleted: false });
      const existingBlocks = s.listBlocksInRange(dayStartMs, dayEndMs, false);
      const planned = computeDayPlan(date, items, existingBlocks, prefs);
      if (opts.apply) {
        const appliedBlocks = s.replaceUnlockedBlocksForDay(dayStartMs, dayEndMs, planned.blocks);
        return {
          ...planned,
          applied: true,
          blocks: appliedBlocks,
        };
      }
      return planned;
    },

    reschedule(targetId, targetKind, opts) {
      return rescheduleWithCascade(requireStore(), targetId, targetKind, opts);
    },

    getPrefs() {
      return requireStore().getPrefs();
    },

    setPrefs(patch) {
      return requireStore().setPrefs(patch);
    },

    promptSummary(nowMs) {
      if (!store) return undefined;
      return formatPromptSummary(store, nowMs);
    },
  };

  return {
    name: 'schedule',
    rootOnly: true,
    description: 'Owner schedule, itinerary, daily time-blocking, cascade rescheduling, and EventKit sync.',
    api,
    sections: [
      section('schedule_guide', () => SCHEDULE_GUIDE),
    ],
    tailSections: [
      section('schedule', () => api.promptSummary(ctx.now())),
    ],
    tools: scheduleTools(
      {
        store: requireStore,
        overview: api.overview,
        captureItems: api.captureItems,
        planDay: api.planDay,
        reschedule: api.reschedule,
      },
      ctx,
    ),
    methods: serve(scheduleContract, {
      async overview(input) {
        return api.overview(input);
      },
      async upsertItem(input) {
        const s = requireStore();
        const item = s.upsertItem(input);
        const iv = itemIntervalMs(item);
        const conflicts = iv
          ? detectConflicts(
              s.listItems({ includeCompleted: false }),
              s.listBlocks({ includeSkipped: false }),
              iv.startMs,
              iv.endMs,
              item.id,
            )
          : [];
        return { item, conflicts };
      },
      async deleteItem({ id }) {
        return { deleted: requireStore().deleteItem(id) };
      },
      async planDay({ date, apply }) {
        return api.planDay(date, { apply: apply ?? false });
      },
      async reschedule(input) {
        return api.reschedule(input.targetId, input.targetKind, {
          ...(input.newStartAt !== undefined ? { newStartAt: input.newStartAt } : {}),
          ...(input.newEndAt !== undefined ? { newEndAt: input.newEndAt } : {}),
          ...(input.shiftMinutes !== undefined ? { shiftMinutes: input.shiftMinutes } : {}),
          ...(input.lockTarget !== undefined ? { lockTarget: input.lockTarget } : {}),
        });
      },
      async prefs({ prefs }) {
        return prefs ? api.setPrefs(prefs) : api.getPrefs();
      },
      async syncFromEventKit({ events, deletedExternalIds }) {
        return requireStore().syncFromEventKit(events, deletedExternalIds ?? []);
      },
      async pendingEventKitWrites({ limit }) {
        return { writes: requireStore().pendingEventKitWrites(limit) };
      },
      async ackEventKitWrites({ acks }) {
        return requireStore().ackEventKitWrites(acks);
      },
    }),
    start() {
      store = openScheduleStore(ctx.directory, ctx.now, () => ctx.emit('changed', {}));
    },
    stop() {
      store?.close();
      store = undefined;
    },
  };
});
