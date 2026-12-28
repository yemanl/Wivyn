import { ModuleError, type QuietHoursConfig } from '@wivyn/protocol';

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Validates an IANA timezone identifier via `Intl.DateTimeFormat`, throwing `ModuleError('invalid_timezone')`. */
export function assertValidTimeZone(raw: string): string {
  const tz = raw.trim();
  if (!tz || tz.length > 100) {
    throw new ModuleError('invalid_timezone');
  }
  try {
    getFormatter(tz);
    return tz;
  } catch {
    throw new ModuleError('invalid_timezone');
  }
}

export function defaultTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved) {
      assertValidTimeZone(resolved);
      return resolved;
    }
  } catch {
    // Fall back to UTC if host timezone is missing or unsupported.
  }
  return 'UTC';
}

export type LocalDateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  minuteOfDay: number;
  dateKey: string;
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Breaks `ms` into wall-clock components in `timeZone`, normalizing `hour === 24` to `0`. */
export function localPartsInTimeZone(ms: number, timeZone: string): LocalDateTimeParts {
  const parts = getFormatter(timeZone).formatToParts(new Date(ms));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  if (hour === 24) hour = 0;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    minuteOfDay: hour * 60 + minute,
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

export function localDateKeyInTimeZone(ms: number, timeZone: string): string {
  return localPartsInTimeZone(ms, timeZone).dateKey;
}

export function minuteOfDayInTimeZone(ms: number, timeZone: string): number {
  return localPartsInTimeZone(ms, timeZone).minuteOfDay;
}

/**
 * Evaluates whether `nowMs` falls within `quietHours` in `quietHours.timezone`.
 * Start minute is inclusive; end minute is exclusive. Equal start and end disables the window.
 */
export function isInQuietHours(nowMs: number, quietHours: QuietHoursConfig): boolean {
  if (!quietHours.enabled || quietHours.startMinute === quietHours.endMinute) return false;
  const m = minuteOfDayInTimeZone(nowMs, quietHours.timezone);
  if (quietHours.startMinute < quietHours.endMinute) {
    return m >= quietHours.startMinute && m < quietHours.endMinute;
  }
  return m >= quietHours.startMinute || m < quietHours.endMinute;
}

function wallMsFromParts(p: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}): number {
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
}

/**
 * Converts a local wall-clock timestamp `(year, month, day, hour, minute)` in `timeZone` to UTC epoch ms.
 * - For ambiguous fall-back times, returns the earlier occurrence.
 * - For nonexistent spring-forward gap times, returns the first instant after the transition.
 */
export function localDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetWall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetWall;
  let converged = false;
  for (let i = 0; i < 6; i++) {
    const p = localPartsInTimeZone(guess, timeZone);
    const diff = targetWall - wallMsFromParts(p);
    if (diff === 0) {
      converged = true;
      break;
    }
    guess += diff;
  }
  if (converged) {
    // On fall-back DST of any shift size (e.g. 30m Lord Howe, 45m, 60m, 120m),
    // probe earlier instants to discover any prior UTC offset that maps to the same wall time,
    // and return the earliest matching UTC instant.
    let earliest = guess;
    const probeBackMinutes = [15, 30, 45, 60, 90, 120, 180, 240];
    for (const backMin of probeBackMinutes) {
      const probe = guess - backMin * 60_000;
      const probeOffset = wallMsFromParts(localPartsInTimeZone(probe, timeZone)) - probe;
      const candidate = targetWall - probeOffset;
      if (candidate < earliest) {
        const cp = localPartsInTimeZone(candidate, timeZone);
        if (wallMsFromParts(cp) === targetWall) {
          earliest = candidate;
        }
      }
    }
    return earliest;
  }
  // Nonexistent spring-forward wall time: binary-search the first UTC minute whose local wall time >= targetWall.
  let lo = targetWall - 18 * 3_600_000;
  let hi = targetWall + 18 * 3_600_000;
  // Narrow bracket around guess first.
  const base = Math.floor(guess / 60_000) * 60_000;
  lo = base - 4 * 3_600_000;
  hi = base + 4 * 3_600_000;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2 / 60_000) * 60_000;
    const mp = localPartsInTimeZone(mid, timeZone);
    if (wallMsFromParts(mp) < targetWall) {
      lo = mid + 60_000;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Exact UTC epoch ms for local midnight (`00:00`) of the calendar day containing `nowMs` in `timeZone`. */
export function startOfDayMsInTimeZone(nowMs: number, timeZone: string): number {
  const p = localPartsInTimeZone(nowMs, timeZone);
  return localDateTimeToUtcMs(p.year, p.month, p.day, 0, 0, timeZone);
}

/** Exact UTC epoch ms for `minuteOfDay` on `dateKey` (`YYYY-MM-DD`) in `timeZone`. */
export function slotScheduledMsInTimeZone(
  dateKey: string,
  minuteOfDay: number,
  timeZone: string,
): number {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  return localDateTimeToUtcMs(year, month, day, hour, minute, timeZone);
}

/**
 * Computes the UTC epoch ms when the active quiet-hours window containing `nowMs` began.
 * Used to deduplicate `deferred_quiet` ledger rows per `(dedup_key, quietWindowStart)`.
 */
export function quietWindowStartMs(nowMs: number, quietHours: QuietHoursConfig): number {
  const p = localPartsInTimeZone(nowMs, quietHours.timezone);
  const startHour = Math.floor(quietHours.startMinute / 60);
  const startMin = quietHours.startMinute % 60;
  if (quietHours.startMinute < quietHours.endMinute || p.minuteOfDay >= quietHours.startMinute) {
    return localDateTimeToUtcMs(p.year, p.month, p.day, startHour, startMin, quietHours.timezone);
  }
  // Overnight quiet window and we are past midnight before endMinute -> window started yesterday.
  const prevCalendar = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
  return localDateTimeToUtcMs(
    prevCalendar.getUTCFullYear(),
    prevCalendar.getUTCMonth() + 1,
    prevCalendar.getUTCDate(),
    startHour,
    startMin,
    quietHours.timezone,
  );
}

export function formatMinuteOfDay(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${pad2(h)}:${pad2(m)}`;
}
