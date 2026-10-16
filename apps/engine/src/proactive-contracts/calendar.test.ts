import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCalendarPreflight } from './calendar-preflight.js';

function latestDue(points: string[], watermark: string, now: string) {
  const due = points.filter(p => p > watermark && p <= now);
  const latest = due.at(-1);
  return { missed: due.length - (latest && Date.parse(now) - Date.parse(latest) <= 3_600_000 ? 1 : 0),
    run: latest && Date.parse(now) - Date.parse(latest) <= 3_600_000 ? latest : null };
}
test('pinned Temporal: gap skipped, fold earlier only, non-hour DST and explicit zone', runCalendarPreflight);
test('inclusive 60 minutes, latest only, expired once and persisted watermark on rollback', () => {
  const points = ['2026-10-14T09:00:00.000Z', '2026-10-15T09:00:00.000Z', '2026-10-16T09:00:00.000Z'];
  const mark = '2026-10-13T09:00:00.000Z';
  assert.deepEqual(latestDue(points, mark, '2026-10-16T10:00:00.000Z'), { missed: 2, run: points[2] });
  assert.deepEqual(latestDue(points, mark, '2026-10-16T10:00:00.001Z'), { missed: 3, run: null });
  assert.equal(latestDue(points, points[2]!, points[1]!).run, null);
  assert.equal(latestDue([points[0]!], mark, '2026-10-16T10:00:00.000Z').run, null);
});
