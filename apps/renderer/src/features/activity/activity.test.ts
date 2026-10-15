import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ACTIVITY_LIMITS, parseActivityEvent, type ActivityEvent, type ActivityProjection } from '../../../../../packages/contracts/src/activity.js';
import { ActivityView } from './ActivityView.js';
import { beginActivity, disconnectActivity, reduceActivity } from './reducer.js';

const conversationId = '00000000-0000-4000-8000-000000000001';
const streamId = '00000000-0000-4000-8000-000000000002';
const snapshotGeneration = '00000000-0000-4000-8000-000000000003';
const requestId = '00000000-0000-4000-8000-000000000004';
const projection: ActivityProjection = { status: 'running', provisional: { text: '<img src=x onerror=alert(1)> 中文', truncated: false }, tools: [], requests: [{ requestId, status: 'pending' }], windowed: false };
const event = (seq = 1): ActivityEvent => seq === 1 ? { schemaVersion: 1, conversationId, streamId, snapshotGeneration, seq: 1, kind: 'snapshot', projection }
  : { schemaVersion: 1, conversationId, streamId, snapshotGeneration, seq, kind: 'update', projection };
const initial = () => beginActivity(conversationId, streamId);
const live = () => reduceActivity(initial(), event());

test('strict event boundary rejects raw internals, oversized values, invalid counters and duplicate identities', () => {
  assert.deepEqual(parseActivityEvent(JSON.parse(JSON.stringify(event()))), event());
  for (const input of [null, {}, { ...event(), seq: -1 }, { ...event(2), seq: Number.MAX_SAFE_INTEGER + 1 },
    { ...event(), raw: 'PRIVATE' }, { ...event(), projection: { ...projection, tools: [{ id: 'a'.repeat(32), name: '/private/key', status: 'running' }] } },
    { ...event(), projection: { ...projection, provisional: { text: 'x'.repeat(ACTIVITY_LIMITS.text + 1), truncated: false } } },
    { ...event(), projection: { ...projection, requests: [projection.requests[0], projection.requests[0]] } },
    { ...event(), padding: 'x'.repeat(ACTIVITY_LIMITS.wireBytes) }]) assert.throws(() => parseActivityEvent(input));
});

test('snapshot and consecutive replacement updates; duplicates and out-of-order frames cannot regress state', () => {
  const first = live(); assert.equal(first.connection, 'live'); assert.equal(first.seq, 1);
  const next = reduceActivity(first, { ...event(2), projection: { ...projection, provisional: { text: 'Replacement', truncated: false } } });
  assert.equal(next.projection?.provisional?.text, 'Replacement');
  assert.equal(reduceActivity(next, event(2)), next);
  assert.equal(reduceActivity(next, event()), next);
});

test('sequence gaps, malformed events, wrong generation and missing snapshot require fresh attachment', () => {
  for (const input of [event(3), { ...event(2), snapshotGeneration: requestId }, { malformed: true }]) {
    const failed = reduceActivity(live(), input);
    assert.equal(failed.connection, 'resync_required'); assert.equal(failed.projection?.provisional, null);
    assert.equal(reduceActivity(failed, event(2)), failed);
  }
  assert.equal(reduceActivity(initial(), event(2)).connection, 'resync_required');
  assert.equal(reduceActivity(live(), { ...event(2), kind: 'resync_required', projection: undefined, reason: 'overflow' }).connection, 'resync_required');
});

test('old streams and cross-conversation snapshots cannot replace pinned attachment; disconnect clears partial', () => {
  const state = live();
  for (const input of [{ ...event(), streamId: requestId }, { ...event(2), conversationId: requestId }]) assert.equal(reduceActivity(state, input), state);
  const disconnected = disconnectActivity(state);
  assert.equal(disconnected.projection?.provisional, null);
  assert.equal(reduceActivity(disconnected, event(2)), disconnected);
  const fresh = beginActivity(conversationId, requestId);
  assert.equal(reduceActivity(fresh, event()), fresh);
  assert.equal(reduceActivity(fresh, { ...event(), streamId: requestId }).connection, 'live');
});

test('React renders provisional and committed states separately, escapes model text and exposes accessible status', () => {
  const render = (state = live()) => renderToStaticMarkup(createElement(ActivityView, { state }));
  const html = render();
  assert.match(html, /aria-label="Agent activity" aria-busy="true"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /Provisional — not a final answer/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; 中文/);
  assert.doesNotMatch(html, /<img|<script|autofocus|scroll-behavior|animation/);
  const committed = reduceActivity(live(), { ...event(2), projection: { ...projection, status: 'idle', provisional: null, tools: [{ id: 'a'.repeat(32), name: 'tool', status: 'completed' }],
    requests: [{ requestId, status: 'committed', answer: { text: '<script>bad</script>', truncated: true } }], windowed: true } });
  const final = render(committed);
  assert.match(final, /Committed answer/); assert.match(final, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(final, /Full answer is in conversation history/); assert.match(final, /Showing recent activity only/);
  assert.doesNotMatch(final, /Provisional —/);
  const stale = render(disconnectActivity(committed));
  assert.match(stale, /last observed/); assert.match(stale, /Committed answer/); assert.match(stale, /Reconnect to refresh/);
  assert.doesNotMatch(render(disconnectActivity(live())), /onerror/);
});
