import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopConversationSchema, type TranscriptItem } from '@wivyn/accord';
import { mergeItems, transcriptView } from './model';

const conversationId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
const owner = (seq: number, id = requestId): TranscriptItem => ({ seq, type: 'message', role: 'owner', requestId: id, live: false, text: '保留输入' });
const answer = (seq: number, live = false): TranscriptItem => ({ seq, type: 'message', role: 'wivyn', requestId, live, text: '<b>原样文本</b>' });

function conversation(pendingMessage: string | null, saved = true) {
  return DesktopConversationSchema.parse({
    snapshot: { schemaVersion: 2, conversationId, turns: saved ? [{ requestId, message: '保留输入', status: 'answered' }] : [], items: saved ? [owner(0), answer(1)] : [], page: { before: null }, progress: { durable: false, observedAt: '2026-10-23T12:00:00.000Z', agent: 'ready', state: 'idle' } },
    pending: pendingMessage === null ? null : { schemaVersion: 1, conversationId, requestId, message: pendingMessage },
  });
}
const view = (read: ReturnType<typeof conversation>) => transcriptView(read, read.snapshot.items);

test('a saved turn supersedes its identical unresolved submission without duplicating the owner message', () => {
  const turns = view(conversation('保留输入'));
  assert.equal(turns.groups.length, 1);
  assert.deepEqual(turns.groups[0]?.items.map(item => item.seq), [0, 1]);
  assert.equal(turns.journal, null);
  assert.equal(turns.journalConflict, false);
});

test('an unresolved submission stays visible until a matching durable turn appears', () => {
  const turns = view(conversation('保留输入', false));
  assert.equal(turns.groups.length, 0);
  assert.equal(turns.journal?.message, '保留输入');
});

test('a conflicting durable identity preserves the retained original input and exposes the inconsistency', () => {
  const turns = view(conversation('不同的输入'));
  assert.equal(turns.journal?.message, '不同的输入');
  assert.equal(turns.journalConflict, true);
});

test('an admitted turn the Rings have not placed yet still shows its saved message', () => {
  const read = conversation(null);
  const queued = '00000000-0000-4000-8000-000000000003';
  const next = DesktopConversationSchema.parse({ ...read, snapshot: { ...read.snapshot, turns: [...read.snapshot.turns, { requestId: queued, message: '排队中', status: 'pending' }] } });
  const groups = transcriptView(next, next.snapshot.items).groups;
  assert.deepEqual(groups.map(group => [group.requestId, group.status, group.items.length]), [[requestId, 'answered', 2], [queued, 'pending', 0]]);
});

test('older pages and the newest page merge by seq; the newest page drops the live items it superseded', () => {
  const newest = mergeItems([], [answer(2), answer(3, true)], true);
  const withOlder = mergeItems(newest, [owner(0), answer(1)], false);
  assert.deepEqual(withOlder.map(item => item.seq), [0, 1, 2, 3]);
  const committed = mergeItems(withOlder, [answer(2), answer(3), answer(4)], true);
  assert.deepEqual(committed.map(item => [item.seq, item.live]), [[0, false], [1, false], [2, false], [3, false], [4, false]]);
  assert.equal(transcriptView(conversation(null), committed.slice(2)).hasEarlier, true);
});
