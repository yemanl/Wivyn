import { Temporal } from '@js-temporal/polyfill';
import type { Routine } from '@wivyn/contracts';
type Schedule = Routine['schedule'];
export type Slot = { key: string; at: string; gap: boolean };
const instant = (s: string) => Temporal.Instant.from(s);
const iso = (i: Temporal.Instant) => i.toString({ smallestUnit: 'millisecond' });
function wall(schedule: Exclude<Schedule, { kind: 'once' }>, date: Temporal.PlainDate): Slot {
  const local = date.toPlainDateTime(Temporal.PlainTime.from(schedule.time));
  const early = local.toZonedDateTime(schedule.zone, { disambiguation: 'earlier' });
  const gap = !early.toPlainDateTime().equals(local);
  // A gap has no execution instant; the later boundary is only its missed-record watermark.
  const marker = gap ? local.toZonedDateTime(schedule.zone, { disambiguation: 'later' }) : early;
  return { key: `${date}/${schedule.time}/earlier`, at: iso(marker.toInstant()), gap };
}
const matches = (s: Exclude<Schedule, { kind: 'once' }>, d: Temporal.PlainDate) => s.kind === 'daily' || s.weekdays.includes(d.dayOfWeek);
function countDates(s: Exclude<Schedule, { kind: 'once' }>, first: Temporal.PlainDate, last: Temporal.PlainDate) {
  const days = first.until(last, { largestUnit: 'days' }).days + 1;
  if (days <= 0) return 0;
  if (s.kind === 'daily') return days;
  let n = Math.floor(days / 7) * s.weekdays.length;
  for (let i = 0; i < days % 7; i++) if (matches(s, first.add({ days: i }))) n++;
  return n;
}
/** Constant work across sleeps of years: arithmetic count plus at most eight boundary dates. */
export function due(schedule: Schedule, after: string, now: string): { first: Slot; latest: Slot; count: number; previous: Slot | null } | null {
  if (instant(now).epochMilliseconds <= instant(after).epochMilliseconds) return null;
  if (schedule.kind === 'once') {
    if (schedule.at <= after || schedule.at > now) return null;
    const slot = { key: iso(instant(schedule.at)), at: iso(instant(schedule.at)), gap: false };
    return { first: slot, latest: slot, count: 1, previous: null };
  }
  let firstDate = instant(after).toZonedDateTimeISO(schedule.zone).toPlainDate();
  let lastDate = instant(now).toZonedDateTimeISO(schedule.zone).toPlainDate();
  if (wall(schedule, firstDate).at <= after) firstDate = firstDate.add({ days: 1 });
  if (wall(schedule, lastDate).at > now) lastDate = lastDate.subtract({ days: 1 });
  const count = countDates(schedule, firstDate, lastDate);
  if (count === 0) return null;
  while (!matches(schedule, firstDate)) firstDate = firstDate.add({ days: 1 });
  while (!matches(schedule, lastDate)) lastDate = lastDate.subtract({ days: 1 });
  let previousDate = lastDate.subtract({ days: 1 });
  if (count > 1) while (!matches(schedule, previousDate)) previousDate = previousDate.subtract({ days: 1 });
  return { first: wall(schedule, firstDate), latest: wall(schedule, lastDate), count, previous: count > 1 ? wall(schedule, previousDate) : null };
}
export function next(schedule: Schedule, after: string): string | null {
  if (schedule.kind === 'once') return schedule.at > after ? schedule.at : null;
  let date = instant(after).toZonedDateTimeISO(schedule.zone).toPlainDate();
  // Includes skipped-date transitions and a full weekly cycle on either side of a gap.
  for (let i = 0; i < 16; i++, date = date.add({ days: 1 })) {
    if (!matches(schedule, date)) continue;
    const slot = wall(schedule, date);
    if (!slot.gap && slot.at > after) return slot.at;
  }
  throw new Error('invalid_input');
}
