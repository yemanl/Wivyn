import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RunNowInputSchema, RunNowEntrySchema, RunNowJournalSchema, RunNowCustodyRequestSchema, RunNowCompareRequestSchema, RunNowCompareReplySchema, validateRunNowCustodyReply, validateRunNowCompareReply, DesktopRequestSchema, DesktopReplySchema, serializedBytes } from './index.js';
const input = () => ({ conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 1 });
test('Run now custody freezes strict tuple, Main-only capture time, UUIDs and safe revision', () => {
  const i = input(); assert.deepEqual(RunNowInputSchema.parse(i), i);
  for (const changed of [{ ...i, expectedRevision: 0 }, { ...i, expectedRevision: '1' }, { ...i, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { ...i, conversationId: 'native/42' }, { ...i, capturedAt: new Date().toISOString() }]) assert.equal(RunNowInputSchema.safeParse(changed).success, false);
  assert.equal(RunNowEntrySchema.safeParse({ input: i, capturedAt: '2026-10-21' }).success, false);
});
test('file count, unique routine/control IDs, unsupported formats and extra fields reject without eviction', () => {
  const entries = Array.from({ length: 64 }, () => ({ input: input(), capturedAt: new Date().toISOString() }));
  const full = { schemaVersion: 1, entries }; assert.equal(RunNowJournalSchema.safeParse(full).success, true); assert.ok(serializedBytes(full) < 65_536);
  for (const bad of [{ ...full, schemaVersion: 2 }, { ...full, entries: [...entries, entries[0]] }, { ...full, entries: [entries[0], { ...entries[1], input: { ...entries[1]!.input, requestId: entries[0]!.input.requestId } }] }, { ...full, extra: '界'.repeat(65_536) }]) assert.equal(RunNowJournalSchema.safeParse(bad).success, false);
});
test('complete custody and comparison envelopes reject correlation/kind/tuple mismatches and escaped byte overflow', () => {
  const i = input(), id = randomUUID(); const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id, operation: 'run_now_compare', input: i });
  const reply = { schemaVersion: 14, id, kind: 'run_now_compare', value: { input: i, disposition: 'absent' } };
  assert.equal(validateRunNowCompareReply(reply, request).kind, 'run_now_compare');
  for (const bad of [{ ...reply, id: randomUUID() }, { ...reply, kind: 'reconcile' }, { ...reply, value: { input: { ...i, expectedRevision: 2 }, disposition: 'absent' } }, { ...reply, padding: '\u0001'.repeat(4096) }]) assert.throws(() => validateRunNowCompareReply(bad, request));
  const custody = RunNowCustodyRequestSchema.parse({ schemaVersion: 14, id, operation: 'read', input: i });
  assert.throws(() => validateRunNowCustodyReply({ schemaVersion: 14, id, kind: 'read', value: { input: input(), capturedAt: new Date().toISOString() } }, custody));
  assert.equal(RunNowCustodyRequestSchema.safeParse({ ...custody, padding: '😀'.repeat(32768) }).success, false);
  assert.equal(RunNowCompareReplySchema.safeParse({ ...reply, value: { input: i, disposition: 'unknown' } }).success, false);
});
test('additive comparison preserves v1-v13 and never accepts Main custody operations on worker port', () => {
  const i = input(), id = randomUUID();
  assert.ok(DesktopRequestSchema.safeParse({ schemaVersion: 14, id, operation: 'run_now_compare', input: i }).success);
  assert.equal(DesktopRequestSchema.safeParse({ schemaVersion: 14, id, operation: 'retry', input: i }).success, false);
  for (const req of [{ schemaVersion: 1, id, operation: 'health' }, { schemaVersion: 7, id, operation: 'routine_run_now', input: { routineId: i.routineId, requestId: i.requestId, expectedRevision: 1 } }, { schemaVersion: 13, id, operation: 'occurrence_get', input: { conversationId: i.conversationId, routineId: i.routineId, occurrenceId: randomUUID() } }]) assert.ok(DesktopRequestSchema.safeParse(req).success);
  assert.ok(DesktopReplySchema.safeParse({ schemaVersion: 14, id, kind: 'error', code: 'policy_denied' }).success);
});
