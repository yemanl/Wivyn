import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopConversationSchema } from '@wivyn/contracts';
import { transcriptTurns } from './model';

const conversationId = '00000000-0000-4000-8000-000000000001';
const requestId = '00000000-0000-4000-8000-000000000002';
function conversation(pendingMessage: string | null, saved = true) {
  return DesktopConversationSchema.parse({
    snapshot: { schemaVersion: 1, conversationId, requests: saved ? [{ requestId, message: '保留输入', durable: true, outcome: { status: 'answered', answer: '<b>原样文本</b>' } }] : [], progress: { durable: false, observedAt: '2026-10-23T12:00:00.000Z', agent: 'ready', state: 'idle' } },
    pending: pendingMessage === null ? null : { schemaVersion: 1, conversationId, requestId, message: pendingMessage },
  });
}

test('a saved request supersedes its identical unresolved submission without duplicating the user message', () => {
  const turns = transcriptTurns(conversation('保留输入'));
  assert.equal(turns.saved.length, 1);
  assert.equal(turns.journal, null);
  assert.equal(turns.journalConflict, false);
  assert.deepEqual(turns.saved[0]?.outcome, { status: 'answered', answer: '<b>原样文本</b>' });
});

test('an unresolved submission stays visible until a matching durable request appears', () => {
  const turns = transcriptTurns(conversation('保留输入', false));
  assert.equal(turns.saved.length, 0);
  assert.equal(turns.journal?.message, '保留输入');
  assert.equal(turns.journalConflict, false);
});

test('a conflicting durable identity preserves the retained original input and exposes the inconsistency', () => {
  const turns = transcriptTurns(conversation('不同的输入'));
  assert.equal(turns.saved.length, 1);
  assert.equal(turns.journal?.message, '不同的输入');
  assert.equal(turns.journalConflict, true);
});

test('a journal for a different conversation cannot enter the current transcript', () => {
  const read = conversation('保留输入', false);
  const foreign = DesktopConversationSchema.parse({ ...read, pending: { ...read.pending, conversationId: '00000000-0000-4000-8000-000000000009' } });
  assert.equal(transcriptTurns(foreign).journal, null);
});
