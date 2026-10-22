import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConversationPinsSchema, ConversationPinsRequestSchema, ConversationPinsReplySchema, DesktopRequestSchema, DesktopReplySchema, MAX_PIN_BYTES } from './index.js';

test('strict private v8 pin protocol bounds, UUID uniqueness, desired boolean and legacy version isolation', () => {
  const id = randomUUID(), conversationId = randomUUID();
  const read = { schemaVersion: 8, id, operation: 'pins_read', input: {} };
  const set = { schemaVersion: 8, id, operation: 'pins_set', input: { conversationId, pinned: true } };
  for (const request of [read, set]) assert.deepEqual(DesktopRequestSchema.parse(JSON.parse(JSON.stringify(request))), request);
  for (const request of [{ ...read, extra: true }, { ...read, input: { extra: true } }, { ...set, input: { conversationId, pinned: 1 } }, { ...set, input: { conversationId, pinned: true, toggle: true } }, { ...set, input: { conversationId: 42, pinned: true } }, ...[1, 2, 3, 4, 5, 6, 7, 9].map(schemaVersion => ({ ...set, schemaVersion }))]) {
    assert.equal(ConversationPinsRequestSchema.safeParse(request).success, false);
    assert.equal(DesktopRequestSchema.safeParse(request).success, false);
  }
  const state = { revision: Number.MAX_SAFE_INTEGER, conversationIds: Array.from({ length: 32 }, () => randomUUID()) };
  const reply = { schemaVersion: 8, id, kind: 'pins_read', value: state };
  assert.deepEqual(DesktopReplySchema.parse(reply), reply);
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < MAX_PIN_BYTES);
  for (const value of [null, { ...state, revision: -1 }, { ...state, revision: 0.5 }, { ...state, revision: Number.MAX_SAFE_INTEGER + 1 }, { ...state, conversationIds: [conversationId, conversationId] }, { ...state, conversationIds: Array.from({ length: 33 }, () => randomUUID()) }, { ...state, nativeId: 42 }, { ...state, conversationIds: ['hidden-task'] }]) assert.equal(ConversationPinsSchema.safeParse(value).success, false);
  assert.equal(ConversationPinsReplySchema.safeParse({ ...reply, value: { ...state, extra: true } }).success, false);
  assert.equal(DesktopReplySchema.safeParse({ ...reply, schemaVersion: 7 }).success, false);
});

test('strict reorder protocol carries a bounded full order and expected revision, with explicit manual-order projection', () => {
  const a = randomUUID(), b = randomUUID(), id = randomUUID();
  const input = { expectedRevision: 2, conversationIds: [b, a] };
  const request = { schemaVersion: 8, id, operation: 'pins_reorder', input };
  assert.deepEqual(DesktopRequestSchema.parse(request), request);
  assert.deepEqual(DesktopReplySchema.parse({ schemaVersion: 8, id, kind: 'pins_reorder', value: { revision: 3, conversationIds: [b, a], manualOrder: true } }).kind, 'pins_reorder');
  for (const invalid of [{ ...input, expectedRevision: -1 }, { ...input, expectedRevision: 1.5 }, { ...input, conversationIds: [a, a] }, { ...input, conversationIds: ['not-public'] }, { ...input, extra: true }]) assert.equal(DesktopRequestSchema.safeParse({ ...request, input: invalid }).success, false);
  assert.equal(ConversationPinsSchema.safeParse({ revision: 1, conversationIds: [], manualOrder: false }).success, false);
});
