import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DesktopRequestSchema, DesktopReplySchema, RoutineFilteredRequestSchema, RoutineFilteredReplySchema,
  MAX_ROUTINE_FILTER_REQUEST_BYTES, MAX_PROACTIVE_REPLY_BYTES, ProactiveRequestSchema, validateRoutineFilteredReply } from './index.js';
const request = () => RoutineFilteredRequestSchema.parse({ schemaVersion: 11, id: randomUUID(), operation: 'routine_page_filtered', input: {} });
test('strict additive v11 defaults, legacy isolation and safe errors', () => {
  const value = request(); assert.deepEqual(value.input, { activeOnly: false, limit: 16 });
  assert.deepEqual(DesktopRequestSchema.parse(value), value);
  for (const input of [{ activeOnly: 'false' }, { activeOnly: 1 }, { activeOnly: null }, { activeOnly: false, extra: true }, { cursor: '' }, { cursor: 'x'.repeat(513) }, { limit: 0 }, { limit: 33 }, { limit: 1.5 }])
    assert.equal(RoutineFilteredRequestSchema.safeParse({ ...value, input }).success, false);
  for (const change of [{ schemaVersion: 7 }, { operation: 'routine_page' }, { nativeId: 1 }]) assert.equal(RoutineFilteredRequestSchema.safeParse({ ...value, ...change }).success, false);
  assert.equal(ProactiveRequestSchema.safeParse(value).success, false);
  assert.ok(ProactiveRequestSchema.safeParse({ schemaVersion: 7, id: randomUUID(), operation: 'routine_page', input: {} }).success);
  const reply = { schemaVersion: 11, id: value.id, kind: 'routine_page_filtered', value: { items: [], next: null } };
  assert.deepEqual(validateRoutineFilteredReply(reply, value), reply); assert.deepEqual(DesktopReplySchema.parse(reply), reply);
  for (const change of [{ id: randomUUID() }, { kind: 'routine' }, { schemaVersion: 7 }, { privateError: 'secret' }]) assert.throws(() => validateRoutineFilteredReply({ ...reply, ...change }, value));
  assert.equal(RoutineFilteredReplySchema.safeParse({ schemaVersion: 11, id: value.id, kind: 'error', code: '/private/error' }).success, false);
  for (const code of ['cursor_invalid', 'cursor_expired', 'runtime_unavailable', 'corrupt_store']) assert.ok(RoutineFilteredReplySchema.safeParse({ schemaVersion: 11, id: value.id, kind: 'error', code }).success);
});
test('complete UTF-8 envelopes obey request/reply budgets and filters reject mismatched rows', () => {
  const req = request();
  for (const cursor of ['\u0001'.repeat(512), '界'.repeat(512), '\ud800'.repeat(512)]) {
    const envelope = RoutineFilteredRequestSchema.parse({ ...req, input: { cursor } });
    assert.ok(Buffer.byteLength(JSON.stringify(envelope)) <= MAX_ROUTINE_FILTER_REQUEST_BYTES);
  }
  const item = { routineId: randomUUID(), conversationId: randomUUID(), title: 'Synthetic routine', content: '\u0001'.repeat(8000),
    schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T00:00:00.000Z' }, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 },
    revision: 1, status: 'active', confirmedAt: '2026-10-17T00:00:00.000Z', nextAt: null };
  const reply = { schemaVersion: 11, id: req.id, kind: 'routine_page_filtered', value: { items: Array.from({ length: 32 }, () => item), next: '\u0001'.repeat(512) } };
  assert.ok(Buffer.byteLength(JSON.stringify(RoutineFilteredReplySchema.parse(reply))) < MAX_PROACTIVE_REPLY_BYTES);
  assert.equal(RoutineFilteredReplySchema.safeParse({ ...reply, value: { ...reply.value, items: Array.from({ length: 33 }, () => item) } }).success, false);
  assert.throws(() => validateRoutineFilteredReply(reply, { ...req, input: { ...req.input, limit: 1 } }));
  for (const status of ['paused', 'ended']) assert.throws(() => validateRoutineFilteredReply({ ...reply, value: { items: [{ ...item, status }], next: null } }, { ...req, input: { ...req.input, activeOnly: true } }));
  assert.throws(() => validateRoutineFilteredReply({ ...reply, extra: '界'.repeat(MAX_PROACTIVE_REPLY_BYTES) }, req));
});
