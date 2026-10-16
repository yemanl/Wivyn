import assert from 'node:assert/strict';
import { Temporal } from '@js-temporal/polyfill';

// Synthetic seam only; A owns recurrence traversal and durable watermarks.
function candidate(local: string, zone: string): string | null {
  const p = Temporal.PlainDateTime.from(local);
  const early = p.toZonedDateTime(zone, { disambiguation: 'earlier' });
  if (!early.toPlainDateTime().equals(p)) return null; // gap: no adjusted execution
  return early.toInstant().toString({ smallestUnit: 'millisecond' });
}
export function runCalendarPreflight() {
  assert.equal(candidate('2026-03-08T02:30', 'America/New_York'), null);
  assert.equal(candidate('2026-11-01T01:30', 'America/New_York'), '2026-11-01T05:30:00.000Z');
  assert.equal(candidate('2026-10-04T02:15', 'Australia/Lord_Howe'), null);
  assert.equal(candidate('2026-04-05T01:45', 'Australia/Lord_Howe'), '2026-04-04T14:45:00.000Z');
  assert.equal(candidate('2026-10-16T09:00', 'Asia/Shanghai'), '2026-10-16T01:00:00.000Z');
  assert.throws(() => candidate('2026-10-16T09:00', 'invalid/zone'));
}
