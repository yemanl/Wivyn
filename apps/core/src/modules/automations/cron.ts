import { ModuleError, type QuietHours } from '@wivyn/protocol';

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const MAX_SEARCH_YEARS = 8;
const MAX_ITERATIONS = 50_000;
const MAX_COLLAPSED_COUNT = 10_000;

export type ParsedCron = {
  readonly expr: string;
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly daysOfMonth: readonly number[];
  readonly months: readonly number[];
  readonly daysOfWeek: readonly number[];
  readonly minuteSet: ReadonlySet<number>;
  readonly hourSet: ReadonlySet<number>;
  readonly dayOfMonthSet: ReadonlySet<number>;
  readonly monthSet: ReadonlySet<number>;
  readonly dayOfWeekSet: ReadonlySet<number>;
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
};

export type ScheduleSpec = {
  readonly scheduleKind: 'cron' | 'interval' | 'once';
  readonly cronExpr: string | null;
  readonly intervalMinutes: number | null;
  readonly runAtMs: number | null;
};

export type CatchUpPlan =
  | { readonly kind: 'not_due' }
  | { readonly kind: 'expired'; readonly nextRunAt: number | null; readonly missedCount: number }
  | {
      readonly kind: 'run';
      readonly slotAt: number;
      readonly collapsedCount: number;
      readonly nextRunAt: number | null;
    };

function parseInteger(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new ModuleError('invalid_cron_expr');
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value)) throw new ModuleError('invalid_cron_expr');
  return value;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  normalize?: (value: number) => number,
): { values: number[]; wildcard: boolean } {
  if (!raw) throw new ModuleError('invalid_cron_expr');
  const trimmed = raw.trim();
  const wildcard = trimmed === '*' || trimmed === '*/1';
  const collected = new Set<number>();

  for (const part of trimmed.split(',')) {
    if (!part) throw new ModuleError('invalid_cron_expr');
    const slashParts = part.split('/');
    if (slashParts.length > 2) throw new ModuleError('invalid_cron_expr');
    const rangeExpr = slashParts[0]!;
    const step = slashParts.length === 2 ? parseInteger(slashParts[1]!) : 1;
    if (step < 1) throw new ModuleError('invalid_cron_expr');

    let start: number;
    let end: number;
    if (rangeExpr === '*') {
      start = min;
      end = max;
    } else if (rangeExpr.includes('-')) {
      const bounds = rangeExpr.split('-');
      if (bounds.length !== 2) throw new ModuleError('invalid_cron_expr');
      start = parseInteger(bounds[0]!);
      end = parseInteger(bounds[1]!);
      if (start < min || end > max || start > end) throw new ModuleError('invalid_cron_expr');
    } else {
      start = parseInteger(rangeExpr);
      if (start < min || start > max) throw new ModuleError('invalid_cron_expr');
      end = slashParts.length === 2 ? max : start;
    }

    for (let value = start; value <= end; value += step) {
      collected.add(normalize ? normalize(value) : value);
    }
  }

  if (collected.size === 0) throw new ModuleError('invalid_cron_expr');
  return { values: [...collected].sort((a, b) => a - b), wildcard };
}

export function parseCron(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new ModuleError('invalid_cron_expr');

  const minute = parseField(fields[0]!, 0, 59);
  const hour = parseField(fields[1]!, 0, 23);
  const dom = parseField(fields[2]!, 1, 31);
  const month = parseField(fields[3]!, 1, 12);
  const dow = parseField(fields[4]!, 0, 7, v => (v === 7 ? 0 : v));

  return {
    expr: fields.join(' '),
    minutes: minute.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    minuteSet: new Set(minute.values),
    hourSet: new Set(hour.values),
    dayOfMonthSet: new Set(dom.values),
    monthSet: new Set(month.values),
    dayOfWeekSet: new Set(dow.values),
    domWildcard: dom.wildcard,
    dowWildcard: dow.wildcard,
  };
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function matchesDay(cron: ParsedCron, year: number, month: number, day: number): boolean {
  const domMatch = cron.dayOfMonthSet.has(day);
  const dowMatch = cron.dayOfWeekSet.has(new Date(year, month - 1, day).getDay());
  if (!cron.domWildcard && !cron.dowWildcard) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

function nextInSorted(values: readonly number[], current: number): number | undefined {
  for (const value of values) {
    if (value > current) return value;
  }
  return undefined;
}

function prevInSorted(values: readonly number[], current: number): number | undefined {
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i]! < current) return values[i]!;
  }
  return undefined;
}

/** Earliest matching cron timestamp strictly after `fromMs` (local time, minute precision). */
export function nextCronAfter(expr: string, fromMs: number): number {
  if (!Number.isFinite(fromMs)) throw new ModuleError('invalid_timestamp');
  const cron = parseCron(expr);
  const start = new Date(Math.floor(fromMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS);
  const maxYear = start.getFullYear() + MAX_SEARCH_YEARS;

  let year = start.getFullYear();
  let month = start.getMonth() + 1;
  let day = start.getDate();
  let hour = start.getHours();
  let minute = start.getMinutes();

  for (let iter = 0; iter < MAX_ITERATIONS && year <= maxYear; iter++) {
    if (!cron.monthSet.has(month)) {
      const nextMonth = nextInSorted(cron.months, month);
      if (nextMonth !== undefined) {
        month = nextMonth;
      } else {
        year += 1;
        month = cron.months[0]!;
      }
      day = 1;
      hour = cron.hours[0]!;
      minute = cron.minutes[0]!;
      continue;
    }

    const dim = daysInMonth(year, month);
    if (day > dim) {
      month += 1;
      if (month > 12) {
        year += 1;
        month = 1;
      }
      day = 1;
      hour = cron.hours[0]!;
      minute = cron.minutes[0]!;
      continue;
    }

    if (!matchesDay(cron, year, month, day)) {
      day += 1;
      hour = cron.hours[0]!;
      minute = cron.minutes[0]!;
      continue;
    }

    if (!cron.hourSet.has(hour)) {
      const nextHour = nextInSorted(cron.hours, hour);
      if (nextHour !== undefined) {
        hour = nextHour;
        minute = cron.minutes[0]!;
      } else {
        day += 1;
        hour = cron.hours[0]!;
        minute = cron.minutes[0]!;
      }
      continue;
    }

    if (!cron.minuteSet.has(minute)) {
      const nextMinute = nextInSorted(cron.minutes, minute);
      if (nextMinute !== undefined) {
        minute = nextMinute;
      } else {
        hour += 1;
        if (hour > 23) {
          day += 1;
          hour = 0;
        }
        minute = cron.minutes[0]!;
      }
      continue;
    }

    const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
    const ms = candidate.getTime();
    if (
      ms > fromMs &&
      candidate.getFullYear() === year &&
      candidate.getMonth() + 1 === month &&
      candidate.getDate() === day &&
      candidate.getHours() === hour &&
      candidate.getMinutes() === minute
    ) {
      return ms;
    }

    minute += 1;
    if (minute > 59) {
      minute = 0;
      hour += 1;
      if (hour > 23) {
        hour = 0;
        day += 1;
      }
    }
  }

  throw new ModuleError('invalid_cron_expr');
}

/** Latest matching cron timestamp at or before `atMs` (local time, minute precision). */
export function lastCronAtOrBefore(expr: string, atMs: number): number {
  if (!Number.isFinite(atMs)) throw new ModuleError('invalid_timestamp');
  const cron = parseCron(expr);
  const start = new Date(Math.floor(atMs / MINUTE_MS) * MINUTE_MS);
  const minYear = start.getFullYear() - MAX_SEARCH_YEARS;

  let year = start.getFullYear();
  let month = start.getMonth() + 1;
  let day = start.getDate();
  let hour = start.getHours();
  let minute = start.getMinutes();

  for (let iter = 0; iter < MAX_ITERATIONS && year >= minYear; iter++) {
    if (!cron.monthSet.has(month)) {
      const prevMonth = prevInSorted(cron.months, month);
      if (prevMonth !== undefined) {
        month = prevMonth;
      } else {
        year -= 1;
        month = cron.months[cron.months.length - 1]!;
      }
      day = daysInMonth(year, month);
      hour = cron.hours[cron.hours.length - 1]!;
      minute = cron.minutes[cron.minutes.length - 1]!;
      continue;
    }

    if (day < 1) {
      month -= 1;
      if (month < 1) {
        year -= 1;
        month = 12;
      }
      day = daysInMonth(year, month);
      hour = cron.hours[cron.hours.length - 1]!;
      minute = cron.minutes[cron.minutes.length - 1]!;
      continue;
    }

    if (!matchesDay(cron, year, month, day)) {
      day -= 1;
      hour = cron.hours[cron.hours.length - 1]!;
      minute = cron.minutes[cron.minutes.length - 1]!;
      continue;
    }

    if (!cron.hourSet.has(hour)) {
      const prevHour = prevInSorted(cron.hours, hour);
      if (prevHour !== undefined) {
        hour = prevHour;
        minute = cron.minutes[cron.minutes.length - 1]!;
      } else {
        day -= 1;
        hour = cron.hours[cron.hours.length - 1]!;
        minute = cron.minutes[cron.minutes.length - 1]!;
      }
      continue;
    }

    if (!cron.minuteSet.has(minute)) {
      const prevMinute = prevInSorted(cron.minutes, minute);
      if (prevMinute !== undefined) {
        minute = prevMinute;
      } else {
        hour -= 1;
        if (hour < 0) {
          day -= 1;
          hour = 23;
        }
        minute = cron.minutes[cron.minutes.length - 1]!;
      }
      continue;
    }

    const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
    const ms = candidate.getTime();
    if (
      ms <= atMs &&
      candidate.getFullYear() === year &&
      candidate.getMonth() + 1 === month &&
      candidate.getDate() === day &&
      candidate.getHours() === hour &&
      candidate.getMinutes() === minute
    ) {
      return ms;
    }

    minute -= 1;
    if (minute < 0) {
      minute = 59;
      hour -= 1;
      if (hour < 0) {
        hour = 23;
        day -= 1;
      }
    }
  }

  throw new ModuleError('invalid_cron_expr');
}

export function validateSchedule(schedule: ScheduleSpec): void {
  if (schedule.scheduleKind === 'cron') {
    if (!schedule.cronExpr?.trim()) throw new ModuleError('invalid_schedule');
    // Verify parsing and that at least one calendar occurrence exists.
    nextCronAfter(schedule.cronExpr, 0);
    return;
  }
  if (schedule.scheduleKind === 'interval') {
    if (
      schedule.intervalMinutes === null ||
      !Number.isInteger(schedule.intervalMinutes) ||
      schedule.intervalMinutes < 1
    ) {
      throw new ModuleError('invalid_schedule');
    }
    return;
  }
  if (schedule.runAtMs === null || !Number.isFinite(schedule.runAtMs)) {
    throw new ModuleError('invalid_schedule');
  }
}

export function computeNextRunAt(schedule: ScheduleSpec, fromMs: number): number | null {
  validateSchedule(schedule);
  if (schedule.scheduleKind === 'cron') {
    return nextCronAfter(schedule.cronExpr!, fromMs);
  }
  if (schedule.scheduleKind === 'interval') {
    return fromMs + schedule.intervalMinutes! * MINUTE_MS;
  }
  return schedule.runAtMs;
}

/**
 * Claude Code Desktop style missed-run catch-up:
 * - If not yet due (`dueAtMs > nowMs`), returns `not_due`.
 * - If the most recent missed slot is within `maxCatchUpMs` (default 7 days), catches up at most once for that
 *   latest slot and reports how many older slots were collapsed.
 * - If even the latest missed slot is older than `maxCatchUpMs`, expires without running and advances `nextRunAt`.
 */
export function planCatchUp(
  schedule: ScheduleSpec,
  dueAtMs: number | null,
  nowMs: number,
  maxCatchUpMs = SEVEN_DAYS_MS,
): CatchUpPlan {
  if (dueAtMs === null || dueAtMs > nowMs) return { kind: 'not_due' };

  if (schedule.scheduleKind === 'once') {
    const slotAt = schedule.runAtMs ?? dueAtMs;
    if (nowMs - slotAt > maxCatchUpMs) {
      return { kind: 'expired', nextRunAt: null, missedCount: 1 };
    }
    return { kind: 'run', slotAt, collapsedCount: 0, nextRunAt: null };
  }

  if (schedule.scheduleKind === 'interval') {
    const stepMs = schedule.intervalMinutes! * MINUTE_MS;
    const steps = Math.floor((nowMs - dueAtMs) / stepMs);
    const latest = dueAtMs + steps * stepMs;
    const nextRunAt = latest + stepMs;
    if (nowMs - latest > maxCatchUpMs) {
      return { kind: 'expired', nextRunAt, missedCount: steps + 1 };
    }
    return { kind: 'run', slotAt: latest, collapsedCount: steps, nextRunAt };
  }

  const expr = schedule.cronExpr!;
  const latest = lastCronAtOrBefore(expr, nowMs);
  const nextRunAt = nextCronAfter(expr, nowMs);
  if (latest < dueAtMs) return { kind: 'not_due' };

  let collapsedCount = 0;
  let cursor = dueAtMs;
  while (cursor < latest && collapsedCount < MAX_COLLAPSED_COUNT) {
    collapsedCount += 1;
    cursor = nextCronAfter(expr, cursor);
  }

  if (nowMs - latest > maxCatchUpMs) {
    return { kind: 'expired', nextRunAt, missedCount: collapsedCount + 1 };
  }
  return { kind: 'run', slotAt: latest, collapsedCount, nextRunAt };
}

export function isInMinuteWindow(nowMs: number, startMinute: number, endMinute: number): boolean {
  if (startMinute === endMinute) return false;
  const date = new Date(nowMs);
  const minute = date.getHours() * 60 + date.getMinutes();
  if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
  return minute >= startMinute || minute < endMinute;
}

export function isInQuietHours(nowMs: number, settings: QuietHours): boolean {
  if (!settings.enabled) return false;
  return isInMinuteWindow(nowMs, settings.startMinute, settings.endMinute);
}

export function isWithinActiveHours(
  nowMs: number,
  startMinute: number | null,
  endMinute: number | null,
): boolean {
  if (startMinute === null || endMinute === null || startMinute === endMinute) return true;
  return isInMinuteWindow(nowMs, startMinute, endMinute);
}
