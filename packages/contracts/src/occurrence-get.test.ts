import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DesktopRequestSchema, DesktopReplySchema, OccurrenceGetRequestSchema, OccurrenceGetReplySchema, validateOccurrenceGetReply, MAX_OCCURRENCE_BYTES } from './index.js';
const input = { conversationId: randomUUID(), routineId: randomUUID(), occurrenceId: randomUUID() };
const request = { schemaVersion: 13 as const, id: randomUUID(), operation: 'occurrence_get' as const, input };
const reply = { schemaVersion: 13 as const, id: request.id, kind: 'occurrence_get' as const, value: { conversationId: input.conversationId, occurrence: { routineId: input.routineId, occurrenceId: input.occurrenceId, revision: 2, kind: 'run_now' as const, scheduledAt: '2026-10-20T10:00:00.000Z', taskId: null, status: 'reserved' as const, reason: 'none' as const } } };
test('v13 exact occurrence strict schemas, legacy isolation and binding/correlation validation', () => {
  assert.deepEqual(DesktopRequestSchema.parse(request), request);
  assert.deepEqual(DesktopReplySchema.parse(reply), reply);
  for (const raw of [{ ...request, extra: true }, { ...request, input: { ...input, extra: true } }, { ...request, input: { ...input, occurrenceId: 1 } }, ...[1, 7, 11, 12, 14, '13'].map(schemaVersion => ({ ...request, schemaVersion }))]) assert.equal(OccurrenceGetRequestSchema.safeParse(raw).success, false);
  for (const raw of [{ ...reply, id: randomUUID() }, { ...reply, kind: 'occurrence' }, { ...reply, value: { ...reply.value, conversationId: randomUUID() } }, ...['routineId', 'occurrenceId'].map(key => ({ ...reply, value: { ...reply.value, occurrence: { ...reply.value.occurrence, [key]: randomUUID() } } })), { ...reply, value: { ...reply.value, extra: true } }]) assert.throws(() => validateOccurrenceGetReply(raw, request));
  assert.deepEqual(validateOccurrenceGetReply({ schemaVersion: 13, id: request.id, kind: 'error', code: 'not_found' }, request), { schemaVersion: 13, id: request.id, kind: 'error', code: 'not_found' });
  assert.equal(DesktopRequestSchema.safeParse({ schemaVersion: 7, id: request.id, operation: 'occurrence_page', input: { routineId: input.routineId } }).success, true);
});
test('complete raw escaped and Unicode envelopes enforce 4096 bytes before normalization', () => {
  for (const text of ['\0', '\\"', '界', '🪻']) {
    const oversized = { ...reply, padding: text.repeat(4096) };
    assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > MAX_OCCURRENCE_BYTES);
    assert.throws(() => validateOccurrenceGetReply(oversized, request));
    assert.equal(OccurrenceGetRequestSchema.safeParse({ ...request, padding: text.repeat(4096) }).success, false);
    assert.equal(OccurrenceGetReplySchema.safeParse(oversized).success, false);
  }
});
