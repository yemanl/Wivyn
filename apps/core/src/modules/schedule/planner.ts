import { randomUUID } from 'node:crypto';
import { ModuleError } from '@wivyn/protocol';
import {
  DAY_MS,
  formatLocalTime,
  HOUR_MS,
  itemIntervalMs,
  MINUTE_MS,
  parseIsoMs,
  parseLocalDateStart,
  type RescheduleOpts,
  type ScheduleConflict,
  type ScheduleEnergy,
  type ScheduleEntityKind,
  type ScheduleItem,
  type SchedulePlanDayResult,
  type SchedulePrefs,
  type SchedulePriority,
  type ScheduleRescheduleResult,
  type TimeBlock,
} from './schema.js';
import type { ScheduleStore } from './store.js';

type Interval = { start: number; end: number };

export type SteppedReminderOffset = {
  atMs: number;
  at: string;
  label: string;
};

const PRIORITY_RANK: Record<SchedulePriority, number> = {
  urgent: 4,
  high: 3,
  normal: 2,
  low: 1,
};

const ENERGY_RANK: Record<ScheduleEnergy, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function subtractInterval(free: readonly Interval[], busyStart: number, busyEnd: number): Interval[] {
  if (busyEnd <= busyStart) return [...free];
  const next: Interval[] = [];
  for (const slot of free) {
    if (busyEnd <= slot.start || busyStart >= slot.end) {
      next.push(slot);
      continue;
    }
    if (busyStart > slot.start) next.push({ start: slot.start, end: busyStart });
    if (busyEnd < slot.end) next.push({ start: busyEnd, end: slot.end });
  }
  return next;
}

export function detectConflicts(
  items: readonly ScheduleItem[],
  blocks: readonly TimeBlock[],
  startMs: number,
  endMs: number,
  excludeId?: string,
): ScheduleConflict[] {
  if (endMs <= startMs) return [];
  const conflicts: ScheduleConflict[] = [];

  for (const item of items) {
    if (excludeId && item.id === excludeId) continue;
    if (item.status === 'done' || item.status === 'cancelled') continue;
    const interval = itemIntervalMs(item);
    if (!interval) continue;
    const ov = overlapMs(interval.startMs, interval.endMs, startMs, endMs);
    if (ov > 0) {
      conflicts.push({
        entityKind: 'item',
        id: item.id,
        title: item.title,
        startAt: new Date(interval.startMs).toISOString(),
        endAt: new Date(interval.endMs).toISOString(),
        overlapMinutes: Math.max(1, Math.round(ov / MINUTE_MS)),
      });
    }
  }

  for (const block of blocks) {
    if (excludeId && (block.id === excludeId || block.itemId === excludeId)) continue;
    if (block.status === 'skipped') continue;
    const bStart = Date.parse(block.startAt);
    const bEnd = Date.parse(block.endAt);
    const ov = overlapMs(bStart, bEnd, startMs, endMs);
    if (ov > 0) {
      conflicts.push({
        entityKind: 'block',
        id: block.id,
        title: block.title,
        startAt: block.startAt,
        endAt: block.endAt,
        overlapMinutes: Math.max(1, Math.round(ov / MINUTE_MS)),
      });
    }
  }

  conflicts.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.id.localeCompare(b.id));
  return conflicts;
}

function chooseSlot(
  free: readonly Interval[],
  durMs: number,
  energy: ScheduleEnergy,
  highStartMs: number,
  highEndMs: number,
  dueMs: number | null,
  dayStartMs: number,
  dayEndMs: number,
): Interval | null {
  type Candidate = {
    start: number;
    end: number;
    meetsDue: boolean;
    highOverlap: number;
  };
  const candidates: Candidate[] = [];
  const hasHighWindow = highEndMs > highStartMs;
  const dueToday = dueMs !== null && dueMs > dayStartMs && dueMs <= dayEndMs;

  for (const slot of free) {
    if (slot.end - slot.start < durMs) continue;
    const starts = new Set<number>([slot.start]);
    if (hasHighWindow) {
      if (energy === 'high') {
        const aligned = Math.max(slot.start, highStartMs);
        if (aligned + durMs <= slot.end) starts.add(aligned);
      } else {
        const afterHigh = Math.max(slot.start, highEndMs);
        if (afterHigh + durMs <= slot.end) starts.add(afterHigh);
      }
    }
    for (const start of starts) {
      const end = start + durMs;
      candidates.push({
        start,
        end,
        meetsDue: !dueToday || end <= dueMs!,
        highOverlap: hasHighWindow ? overlapMs(start, end, highStartMs, highEndMs) : 0,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.meetsDue !== b.meetsDue) return a.meetsDue ? -1 : 1;
    if (energy === 'high') {
      if (a.highOverlap !== b.highOverlap) return b.highOverlap - a.highOverlap;
    } else {
      if (a.highOverlap !== b.highOverlap) return a.highOverlap - b.highOverlap;
    }
    return a.start - b.start;
  });

  const best = candidates[0]!;
  return { start: best.start, end: best.end };
}

export function planDay(
  date: string,
  items: readonly ScheduleItem[],
  existingBlocks: readonly TimeBlock[],
  prefs: SchedulePrefs,
): SchedulePlanDayResult {
  const dayBase = parseLocalDateStart(date);
  const dayStartMs = dayBase + prefs.dayStartMinute * MINUTE_MS;
  const dayEndMs = dayBase + prefs.dayEndMinute * MINUTE_MS;
  const highStartMs = Math.max(dayStartMs, dayBase + prefs.highEnergyStartMinute * MINUTE_MS);
  const highEndMs = Math.min(dayEndMs, dayBase + prefs.highEnergyEndMinute * MINUTE_MS);
  const bufferMs = prefs.bufferMinutes * MINUTE_MS;

  let free: Interval[] = dayEndMs > dayStartMs ? [{ start: dayStartMs, end: dayEndMs }] : [];

  for (const item of items) {
    if (item.kind !== 'event') continue;
    if (item.status === 'done' || item.status === 'cancelled') continue;
    const interval = itemIntervalMs(item);
    if (!interval) continue;
    if (interval.endMs <= dayStartMs || interval.startMs >= dayEndMs) continue;
    free = subtractInterval(free, interval.startMs - bufferMs, interval.endMs + bufferMs);
  }

  const fixedItemIds = new Set<string>();
  for (const block of existingBlocks) {
    if (block.status === 'skipped') continue;
    const bStart = Date.parse(block.startAt);
    const bEnd = Date.parse(block.endAt);
    if (bEnd <= dayStartMs || bStart >= dayEndMs) continue;
    if (block.locked || block.status === 'done') {
      free = subtractInterval(free, bStart - bufferMs, bEnd + bufferMs);
      if (block.itemId) fixedItemIds.add(block.itemId);
    }
  }

  const candidates = items
    .filter(
      item =>
        item.kind !== 'event' &&
        (item.status === 'pending' || item.status === 'scheduled') &&
        !fixedItemIds.has(item.id),
    )
    .sort((a, b) => {
      const pDiff = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
      if (pDiff !== 0) return pDiff;
      const aDue = a.dueAt ? Date.parse(a.dueAt) : Number.POSITIVE_INFINITY;
      const bDue = b.dueAt ? Date.parse(b.dueAt) : Number.POSITIVE_INFINITY;
      if (aDue !== bDue) return aDue - bDue;
      const eDiff = ENERGY_RANK[b.energy] - ENERGY_RANK[a.energy];
      if (eDiff !== 0) return eDiff;
      return Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id);
    });

  const blocks: TimeBlock[] = [];
  const unplacedIds: string[] = [];

  for (const item of candidates) {
    const durMs = Math.max(1, item.durationMinutes) * MINUTE_MS;
    const dueMs = item.dueAt ? Date.parse(item.dueAt) : null;
    const placement = chooseSlot(
      free,
      durMs,
      item.energy,
      highStartMs,
      highEndMs,
      dueMs,
      dayStartMs,
      dayEndMs,
    );
    if (!placement) {
      unplacedIds.push(item.id);
      continue;
    }
    free = subtractInterval(free, placement.start - bufferMs, placement.end + bufferMs);
    blocks.push({
      id: randomUUID(),
      itemId: item.id,
      title: item.title,
      startAt: new Date(placement.start).toISOString(),
      endAt: new Date(placement.end).toISOString(),
      locked: false,
      status: 'planned',
      externalId: null,
    });
  }

  blocks.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.id.localeCompare(b.id));

  const preview = blocks
    .slice(0, 6)
    .map(b => `${formatLocalTime(Date.parse(b.startAt))}-${formatLocalTime(Date.parse(b.endAt))} ${b.title}`)
    .join('; ');
  const summary =
    blocks.length === 0
      ? `No blocks placed for ${date} (${unplacedIds.length} unplaced).`
      : `Planned ${blocks.length} block(s) for ${date} (${unplacedIds.length} unplaced): ${preview}`.slice(
          0,
          2_000,
        );

  return {
    date,
    applied: false,
    blocks,
    unplacedIds,
    summary,
  };
}

function dayBoundsFor(ms: number, prefs: SchedulePrefs): { start: number; end: number } {
  const d = new Date(ms);
  const base = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  return {
    start: base + prefs.dayStartMinute * MINUTE_MS,
    end: base + prefs.dayEndMinute * MINUTE_MS,
  };
}

function findNextFreeSlot(
  earliestStart: number,
  durMs: number,
  obstacles: readonly Interval[],
  prefs: SchedulePrefs,
): Interval {
  const bufferMs = prefs.bufferMinutes * MINUTE_MS;
  let candidate = earliestStart;
  const maxMs = earliestStart + 30 * DAY_MS;

  for (let guard = 0; guard < 500 && candidate < maxMs; guard++) {
    const bounds = dayBoundsFor(candidate, prefs);
    if (candidate < bounds.start) {
      candidate = bounds.start;
    }
    if (candidate + durMs > bounds.end) {
      const nextDay = new Date(bounds.start);
      nextDay.setDate(nextDay.getDate() + 1);
      candidate =
        new Date(nextDay.getFullYear(), nextDay.getMonth(), nextDay.getDate(), 0, 0, 0, 0).getTime() +
        prefs.dayStartMinute * MINUTE_MS;
      continue;
    }

    let bumped = false;
    for (const obs of obstacles) {
      if (candidate < obs.end + bufferMs && candidate + durMs + bufferMs > obs.start) {
        candidate = Math.max(candidate + MINUTE_MS, obs.end + bufferMs);
        bumped = true;
        break;
      }
    }
    if (!bumped) return { start: candidate, end: candidate + durMs };
  }
  return { start: candidate, end: candidate + durMs };
}

export function rescheduleWithCascade(
  store: ScheduleStore,
  targetId: string,
  targetKind: ScheduleEntityKind,
  opts: RescheduleOpts,
): ScheduleRescheduleResult {
  const prefs = store.getPrefs();
  const bufferMs = prefs.bufferMinutes * MINUTE_MS;

  let oldStartMs: number | null;
  let oldDurMs: number;
  let targetTitle: string;

  const targetItem = targetKind === 'item' ? store.getItem(targetId) : null;
  const targetBlock = targetKind === 'block' ? store.getBlock(targetId) : null;

  if (targetKind === 'item') {
    if (!targetItem) throw new ModuleError('not_found');
    oldStartMs = parseIsoMs(targetItem.startAt);
    const oldEndMs = parseIsoMs(targetItem.endAt);
    oldDurMs =
      oldStartMs !== null && oldEndMs !== null && oldEndMs > oldStartMs
        ? oldEndMs - oldStartMs
        : targetItem.durationMinutes * MINUTE_MS;
    targetTitle = targetItem.title;
  } else {
    if (!targetBlock) throw new ModuleError('not_found');
    oldStartMs = Date.parse(targetBlock.startAt);
    oldDurMs = Date.parse(targetBlock.endAt) - oldStartMs;
    targetTitle = targetBlock.title;
  }

  let nextStartMs: number;
  if (opts.newStartAt !== undefined) {
    nextStartMs = parseIsoMs(opts.newStartAt)!;
  } else if (opts.shiftMinutes !== undefined) {
    if (oldStartMs === null) throw new ModuleError('unscheduled_target');
    nextStartMs = oldStartMs + opts.shiftMinutes * MINUTE_MS;
  } else {
    throw new ModuleError('reschedule_time_required');
  }

  const nextEndMs = opts.newEndAt !== undefined ? parseIsoMs(opts.newEndAt)! : nextStartMs + oldDurMs;
  if (nextEndMs <= nextStartMs) throw new ModuleError('invalid_time_range');

  const nextStartIso = new Date(nextStartMs).toISOString();
  const nextEndIso = new Date(nextEndMs).toISOString();

  if (targetItem) {
    store.upsertItem({
      id: targetItem.id,
      kind: targetItem.kind,
      title: targetItem.title,
      startAt: nextStartIso,
      endAt: nextEndIso,
      durationMinutes: Math.max(1, Math.min(1_440, Math.round((nextEndMs - nextStartMs) / MINUTE_MS))),
      status: targetItem.status === 'pending' ? 'scheduled' : targetItem.status,
    });
  } else if (targetBlock) {
    store.upsertBlock({
      id: targetBlock.id,
      itemId: targetBlock.itemId,
      title: targetBlock.title,
      startAt: nextStartIso,
      endAt: nextEndIso,
      locked: opts.lockTarget ?? targetBlock.locked,
      status: targetBlock.status,
      externalId: targetBlock.externalId,
    });
  }

  const allItems = store.listItems({ includeCompleted: false });
  const allBlocks = store.listBlocks({ includeSkipped: false });

  const fixedObstacles: Interval[] = [{ start: nextStartMs, end: nextEndMs }];
  const fixedItemsForConflict: ScheduleItem[] = [];
  const fixedBlocksForConflict: TimeBlock[] = [];

  for (const item of allItems) {
    if (targetKind === 'item' && item.id === targetId) continue;
    if (item.kind !== 'event') continue;
    const iv = itemIntervalMs(item);
    if (!iv) continue;
    fixedObstacles.push({ start: iv.startMs, end: iv.endMs });
    fixedItemsForConflict.push(item);
  }
  for (const block of allBlocks) {
    if (targetKind === 'block' && block.id === targetId) continue;
    if (block.locked || block.status === 'done') {
      fixedObstacles.push({ start: Date.parse(block.startAt), end: Date.parse(block.endAt) });
      fixedBlocksForConflict.push(block);
    }
  }

  const movableBlocks = allBlocks
    .filter(b => !b.locked && b.status === 'planned' && !(targetKind === 'block' && b.id === targetId))
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.id.localeCompare(b.id));

  const activeObstacles: Interval[] = [...fixedObstacles];
  const triggerIntervals: Interval[] = [{ start: nextStartMs, end: nextEndMs }];
  const movedBlocks: TimeBlock[] = [];

  for (const block of movableBlocks) {
    const bStart = Date.parse(block.startAt);
    const bEnd = Date.parse(block.endAt);
    const bDur = bEnd - bStart;

    const hitTrigger = triggerIntervals.find(tr => bStart < tr.end && bEnd > tr.start);
    if (!hitTrigger) {
      activeObstacles.push({ start: bStart, end: bEnd });
      continue;
    }

    const earliest = Math.max(bStart, hitTrigger.end + bufferMs);
    const placed = findNextFreeSlot(earliest, bDur, activeObstacles, prefs);
    const updated = store.upsertBlock({
      id: block.id,
      itemId: block.itemId,
      title: block.title,
      startAt: new Date(placed.start).toISOString(),
      endAt: new Date(placed.end).toISOString(),
      locked: false,
      status: block.status,
      externalId: block.externalId,
    });
    movedBlocks.push(updated);
    activeObstacles.push(placed);
    triggerIntervals.push(placed);
  }

  const conflicts = detectConflicts(
    fixedItemsForConflict,
    fixedBlocksForConflict,
    nextStartMs,
    nextEndMs,
    targetId,
  );

  const summary =
    `Rescheduled "${targetTitle}" to ${formatLocalTime(nextStartMs)}-${formatLocalTime(nextEndMs)}; cascaded ${movedBlocks.length} block(s)` +
    (conflicts.length > 0 ? ` (${conflicts.length} fixed conflict(s))` : '') +
    '.';

  return {
    targetKind,
    targetId,
    targetStartAt: nextStartIso,
    targetEndAt: nextEndIso,
    movedBlocks,
    conflicts,
    summary: summary.slice(0, 2_000),
  };
}

export function computeDeadlineReminderOffsets(
  dueAtMs: number,
  priority: SchedulePriority,
  nowMs: number,
): SteppedReminderOffset[] {
  if (!Number.isFinite(dueAtMs) || dueAtMs <= nowMs) return [];

  const raw: Array<{ atMs: number; label: string }> = [];
  if (priority === 'urgent' || priority === 'high') {
    const d = new Date(dueAtMs);
    const morning = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0, 0).getTime();
    raw.push({ atMs: dueAtMs - 48 * HOUR_MS, label: '48h before' });
    if (morning < dueAtMs) {
      raw.push({ atMs: morning, label: 'day-of 09:00' });
    }
    raw.push({ atMs: dueAtMs - 2 * HOUR_MS, label: '2h before' });
  } else if (priority === 'normal') {
    raw.push({ atMs: dueAtMs - 24 * HOUR_MS, label: '24h before' });
    raw.push({ atMs: dueAtMs - 2 * HOUR_MS, label: '2h before' });
  } else {
    raw.push({ atMs: dueAtMs - 2 * HOUR_MS, label: '2h before' });
  }

  const byTime = new Map<number, SteppedReminderOffset>();
  for (const entry of raw) {
    if (entry.atMs <= nowMs || entry.atMs >= dueAtMs) continue;
    if (!byTime.has(entry.atMs)) {
      byTime.set(entry.atMs, {
        atMs: entry.atMs,
        at: new Date(entry.atMs).toISOString(),
        label: entry.label,
      });
    }
  }

  return [...byTime.values()].sort((a, b) => a.atMs - b.atMs);
}
