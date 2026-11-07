import assert from 'node:assert/strict';
import test from 'node:test';
import { SnapshotSchema, type TranscriptItem } from '@wivyn/accord';
import { mergeItems, transcriptView } from './model';

const conversationId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
const owner = (seq: number, id = requestId): TranscriptItem => ({ seq, type: 'message', role: 'owner', requestId: id, live: false, text: '保留输入' });
const answer = (seq: number, live = false): TranscriptItem => ({ seq, type: 'message', role: 'wivyn', requestId, live, text: '<b>原样文本</b>' });

function conversation() {
  return SnapshotSchema.parse({ schemaVersion: 2, conversationId, turns: [{ requestId, message: '保留输入', status: 'answered' }], items: [owner(0), answer(1)], page: { before: null }, progress: { durable: false, observedAt: '2026-10-23T12:00:00.000Z', agent: 'ready', state: 'idle' } });
}

test('a saved turn groups its owner message and answer once', () => {
  const snapshot = conversation();
  const turns = transcriptView(snapshot, snapshot.items);
  assert.equal(turns.groups.length, 1);
  assert.deepEqual(turns.groups[0]?.items.map(item => item.seq), [0, 1]);
});

test('an admitted turn the Rings have not placed yet still shows its saved message', () => {
  const read = conversation();
  const queued = '00000000-0000-4000-8000-000000000003';
  const next = SnapshotSchema.parse({ ...read, turns: [...read.turns, { requestId: queued, message: '排队中', status: 'pending' }] });
  const groups = transcriptView(next, next.items).groups;
  assert.deepEqual(groups.map(group => [group.requestId, group.status, group.items.length]), [[requestId, 'answered', 2], [queued, 'pending', 0]]);
});

test('older pages and the newest page merge by seq; the newest page drops the live items it superseded', () => {
  const newest = mergeItems([], [answer(2), answer(3, true)], true);
  const withOlder = mergeItems(newest, [owner(0), answer(1)], false);
  assert.deepEqual(withOlder.map(item => item.seq), [0, 1, 2, 3]);
  const committed = mergeItems(withOlder, [answer(2), answer(3), answer(4)], true);
  assert.deepEqual(committed.map(item => [item.seq, item.live]), [[0, false], [1, false], [2, false], [3, false], [4, false]]);
  assert.equal(transcriptView(conversation(), committed.slice(2)).hasEarlier, true);
});
