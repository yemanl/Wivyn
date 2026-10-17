import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DesktopRequestSchema, DesktopReplySchema, InboxFilteredRequestSchema, InboxFilteredReplySchema,
  MAX_INBOX_FILTER_REQUEST_BYTES, MAX_PROACTIVE_REPLY_BYTES, ProactiveRequestSchema, validateInboxFilteredReply } from './index.js';
const request = () => InboxFilteredRequestSchema.parse({ schemaVersion: 10, id: randomUUID(), operation: 'inbox_page_filtered', input: {} });
test('strict additive v10 defaults, legacy isolation and safe errors', () => {
  const value = request(); assert.deepEqual(value.input, { hidden: false, unreadOnly: false, limit: 16 });
  assert.deepEqual(DesktopRequestSchema.parse(value), value);
  for (const input of [{ hidden: 'false' }, { unreadOnly: 1 }, { unreadOnly: null }, { hidden: false, extra: true }, { cursor: '' }, { cursor: 'x'.repeat(513) }, { limit: 0 }, { limit: 33 }, { limit: 1.5 }])
    assert.equal(InboxFilteredRequestSchema.safeParse({ ...value, input }).success, false);
  for (const change of [{ schemaVersion: 7 }, { operation: 'inbox_page' }, { nativeId: 1 }]) assert.equal(InboxFilteredRequestSchema.safeParse({ ...value, ...change }).success, false);
  assert.equal(ProactiveRequestSchema.safeParse(value).success, false);
  assert.ok(ProactiveRequestSchema.safeParse({ schemaVersion: 7, id: randomUUID(), operation: 'inbox_page', input: {} }).success);
  const reply = { schemaVersion: 10, id: value.id, kind: 'inbox_page_filtered', value: { items: [], next: null } };
  assert.deepEqual(validateInboxFilteredReply(reply, value), reply); assert.deepEqual(DesktopReplySchema.parse(reply), reply);
  for (const change of [{ id: randomUUID() }, { kind: 'inbox' }, { schemaVersion: 7 }, { privateError: 'secret' }]) assert.throws(() => validateInboxFilteredReply({ ...reply, ...change }, value));
  assert.equal(InboxFilteredReplySchema.safeParse({ schemaVersion: 10, id: value.id, kind: 'error', code: '/private/error' }).success, false);
  for (const code of ['cursor_invalid', 'cursor_expired', 'runtime_unavailable', 'corrupt_store']) assert.ok(InboxFilteredReplySchema.safeParse({ schemaVersion: 10, id: value.id, kind: 'error', code }).success);
});
test('complete UTF-8 envelopes obey request/reply budgets and filters reject mismatched rows', () => {
  const req = request();
  for (const cursor of ['\u0001'.repeat(512), '界'.repeat(512), '\ud800'.repeat(512)]) {
    const envelope = InboxFilteredRequestSchema.parse({ ...req, input: { cursor } });
    assert.ok(Buffer.byteLength(JSON.stringify(envelope)) <= MAX_INBOX_FILTER_REQUEST_BYTES);
  }
  const item = { itemId: randomUUID(), eventId: randomUUID(), conversationId: randomUUID(), taskId: null, routineId: null,
    target: { kind: 'action_approval', proposalId: randomUUID() }, createdAt: '2026-10-17T00:00:00.000Z', hidden: false, read: false };
  const reply = { schemaVersion: 10, id: req.id, kind: 'inbox_page_filtered', value: { items: Array.from({ length: 32 }, () => item), next: '\u0001'.repeat(512) } };
  assert.ok(Buffer.byteLength(JSON.stringify(InboxFilteredReplySchema.parse(reply))) < MAX_PROACTIVE_REPLY_BYTES);
  assert.equal(InboxFilteredReplySchema.safeParse({ ...reply, value: { ...reply.value, items: Array.from({ length: 33 }, () => item) } }).success, false);
  assert.throws(() => validateInboxFilteredReply(reply, { ...req, input: { ...req.input, limit: 1 } }));
  assert.throws(() => validateInboxFilteredReply({ ...reply, value: { items: [{ ...item, hidden: true }], next: null } }, req));
  assert.throws(() => validateInboxFilteredReply({ ...reply, value: { items: [{ ...item, read: true }], next: null } }, { ...req, input: { ...req.input, unreadOnly: true } }));
});
