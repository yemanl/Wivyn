import assert from 'node:assert/strict';
import test from 'node:test';
import { ActivityEventSchema } from '@wivyn/contracts';
import { applyActivity, beginActivity } from './activity-state';

const conversationId = '00000000-0000-4000-8000-000000000001';
const streamId = '00000000-0000-4000-8000-000000000002';
const generation = '00000000-0000-4000-8000-000000000003';
const other = '00000000-0000-4000-8000-000000000004';
const projection = { status: 'tools', provisional: { text: '临时文本', truncated: false }, tools: [{ id: 'a'.repeat(32), name: 'web_search', status: 'running' }], requests: [], windowed: false };
const event = (seq = 1, changes: object = {}) => ActivityEventSchema.parse({ schemaVersion: 1, conversationId, streamId, seq, snapshotGeneration: generation, kind: seq === 1 ? 'snapshot' : 'update', projection, ...changes });
const live = () => applyActivity(beginActivity(conversationId, streamId), event());

test('a stream starts with an authoritative snapshot and accepts consecutive updates', () => {
  const state = applyActivity(live(), event(2));
  assert.equal(state.phase, 'live');
  assert.equal(state.seq, 2);
  assert.equal(state.projection?.tools[0]?.name, 'web_search');
});

test('foreign streams, foreign conversations and duplicate events cannot replace current activity', () => {
  const state = live();
  for (const incoming of [event(2, { streamId: other }), event(2, { conversationId: other }), event(1)]) assert.equal(applyActivity(state, incoming), state);
});

test('gaps, replacement generations and a missing initial snapshot require a fresh attachment', () => {
  for (const state of [applyActivity(live(), event(3)), applyActivity(live(), event(2, { snapshotGeneration: other })), applyActivity(beginActivity(conversationId, streamId), event(2))]) {
    assert.equal(state.phase, 'stale');
    assert.equal(state.projection?.provisional ?? null, null);
  }
});

test('resync clears temporary text, keeps the last observed tools and rejects later updates', () => {
  const resync = ActivityEventSchema.parse({ schemaVersion: 1, conversationId, streamId, seq: 2, snapshotGeneration: generation, kind: 'resync_required', reason: 'overflow' });
  const state = applyActivity(live(), resync);
  assert.equal(state.phase, 'stale');
  assert.equal(state.projection?.provisional, null);
  assert.equal(state.projection?.tools.length, 1);
  assert.equal(applyActivity(state, event(3)), state);
});
