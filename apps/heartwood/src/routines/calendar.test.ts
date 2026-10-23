import assert from 'node:assert/strict';
import { test } from 'node:test';
import { due, next } from './calendar.js';
test('DST gaps, folds, half-hour transitions, weekday sets and explicit zone', () => {
  const ny = { kind: 'daily' as const, zone: 'America/New_York', time: '02:30' };
  assert.equal(due(ny, '2026-03-08T00:00:00.000Z', '2026-03-08T08:00:00.000Z')!.latest.gap, true);
  assert.equal(next(ny, '2026-03-08T00:00:00.000Z'), '2026-03-09T06:30:00.000Z');
  const fold = { ...ny, time: '01:30' };
  assert.equal(due(fold, '2026-11-01T00:00:00.000Z', '2026-11-01T07:00:00.000Z')!.latest.at, '2026-11-01T05:30:00.000Z');
  const lord = { ...ny, zone: 'Australia/Lord_Howe', time: '02:15' };
  assert.equal(due(lord, '2026-10-03T00:00:00.000Z', '2026-10-04T00:00:00.000Z')!.latest.gap, true);
  assert.equal(due({ ...lord, time: '01:45' }, '2026-04-04T00:00:00.000Z', '2026-04-05T00:00:00.000Z')!.latest.at, '2026-04-04T14:45:00.000Z');
  const weekly = { kind: 'weekly' as const, time: '09:00', zone: 'UTC', weekdays: [1, 3, 5] };
  assert.equal(due(weekly, '2026-10-12T00:00:00.000Z', '2026-10-18T23:00:00.000Z')!.count, 3);
  assert.equal(next(weekly, '2026-10-16T09:00:00.000Z'), '2026-10-19T09:00:00.000Z');
  assert.throws(() => next({ ...ny, zone: 'invalid/zone' }, '2026-01-01T00:00:00.000Z'));
});
test('arithmetic across centuries, rollback, first/last aggregate boundaries and once UTC key', () => {
  const s = { kind: 'daily' as const, time: '09:00', zone: 'UTC' };
  const d = due(s, '2026-10-13T09:00:00.000Z', '2026-10-16T10:00:00.000Z')!;
  assert.equal(d.count, 3); assert.match(d.first.key, /2026-10-14/); assert.match(d.previous!.key, /2026-10-15/); assert.match(d.latest.key, /2026-10-16/);
  assert.equal(due(s, '2026-10-16T10:00:00.000Z', '2026-10-15T10:00:00.000Z'), null);
  assert.ok(due(s, '1900-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z')!.count > 73000);
  assert.equal(due({ kind: 'once', at: '2026-10-16T09:00:00.000Z', zone: 'Asia/Shanghai' }, '2026-10-16T08:00:00.000Z', '2026-10-16T09:00:00.000Z')!.latest.key, '2026-10-16T09:00:00.000Z');
});
