import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Occurrence, Routine } from '@wivyn/contracts';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import { RoutineCenter } from './RoutineCenter.js';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const routine: Routine = { routineId: id(1), conversationId: id(2), revision: 9, title: 'Changed plan', content: 'New instructions', status: 'active', confirmedAt: '2026-10-19T00:00:00.000Z', nextAt: null, capabilities: [], budget: DEFAULT_EXECUTION_BUDGET, schedule: { kind: 'daily', time: '09:00', zone: 'UTC' } };
const occurrence: Occurrence = { occurrenceId: id(3), routineId: id(1), revision: 1, kind: 'scheduled', scheduledAt: '2026-10-18T09:00:00.000Z', taskId: id(4), status: 'settled', reason: 'none' };
const props = { routines: [routine], proposals: [], occurrences: [occurrence], busy: false, now: '2026-10-19T00:00:00.000Z', onConfirm() {}, onControl() {}, onEdit() {}, onReload() {} };
type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void; 'data-occurrence-open'?: string; disabled?: boolean } };
function nodes(value: unknown): Node[] { if (Array.isArray(value)) return value.flatMap(nodes); if (!value || typeof value !== 'object') return []; const node = value as Node; return [node, ...nodes(node.props?.children)]; }
test('saved scheduled and run-now controls pass the exact historical occurrence and current immutable routine origin', () => {
  const calls: unknown[] = [];
  for (const kind of ['scheduled', 'run_now'] as const) {
    const run = { ...occurrence, kind };
    const tree = RoutineCenter({ ...props, occurrences: [run], onOpenOccurrence: (r: Routine, o: Occurrence) => calls.push([r, o]) });
    const launch = nodes(tree).find(n => n.props?.['data-occurrence-open'] === run.occurrenceId);
    assert.ok(launch, 'saved run needs an explicit task launcher'); launch.props!.onClick!();
    assert.deepEqual(calls.at(-1), [routine, run]);
    const html = renderToStaticMarkup(tree);
    for (const label of [run.scheduledAt, 'revision 1', kind === 'scheduled' ? 'Scheduled' : 'Run now', 'Scheduling state: settled', 'Open run task']) assert.ok(html.includes(label), label);
    assert.doesNotMatch(html, /succeeded|successful/);
  }
});
test('no-task runs explain absence; disconnected/busy callbacks cannot open and unrelated occurrences are excluded', () => {
  let calls = 0;
  const onOpenOccurrence = () => { calls++; };
  const missing = renderToStaticMarkup(RoutineCenter({ ...props, occurrences: [{ ...occurrence, taskId: null, status: 'blocked', reason: 'capacity' }], onOpenOccurrence }));
  assert.match(missing, /No task is available for this run/); assert.doesNotMatch(missing, /data-occurrence-open/);
  for (const guard of [{ busy: true }, { connected: false }]) {
    const launch = nodes(RoutineCenter({ ...props, ...guard, onOpenOccurrence })).find(n => n.props?.['data-occurrence-open']);
    assert.ok(launch?.props?.disabled); launch.props.onClick!();
  }
  assert.equal(calls, 0);
  const unrelated = renderToStaticMarkup(RoutineCenter({ ...props, occurrences: [{ ...occurrence, routineId: id(6) }], onOpenOccurrence }));
  assert.doesNotMatch(unrelated, /data-occurrence-open/);
});

test('binding capture accepts historical revision, rejects foreign/no-task/malformed and undisplayed pairs', async () => {
  const { occurrenceBinding } = await import('./occurrence-navigation.js');
  const bind = (r: Routine, o: Occurrence) => occurrenceBinding([r], [o], r, o);
  assert.deepEqual(bind(routine, occurrence), { conversationId: routine.conversationId, taskId: occurrence.taskId });
  assert.equal(bind(routine, { ...occurrence, routineId: id(9) }), null);
  assert.equal(bind(routine, { ...occurrence, taskId: null }), null);
  assert.equal(bind(routine, { ...occurrence, taskId: 'native:4' }), null);
  assert.equal(bind({ ...routine, conversationId: 'unknown' }, occurrence), null);
  assert.equal(occurrenceBinding([routine], [occurrence], { ...routine }, occurrence), null);
  assert.equal(occurrenceBinding([routine], [occurrence], routine, { ...occurrence }), null);
});
