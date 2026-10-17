import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { RoutineFilteredRequestSchema } from '@wivyn/contracts';
import { routineFilteredRequest } from './routine-filter-service.js';

const request = () => RoutineFilteredRequestSchema.parse({ schemaVersion: 11, id: randomUUID(), operation: 'routine_page_filtered', input: {} });
test('private filtered read validates delegation and fixed safe failures without any write permission', async () => {
  const input = request(); let reads = 0;
  const reader = { proactive: {
    check(write: boolean) { assert.equal(write, false); },
    routines: () => ({ async routinesFiltered(query: unknown) { reads++; assert.deepEqual(query, { activeOnly: false, limit: 16 }); return { items: [], next: null }; } }),
  } };
  assert.deepEqual(await routineFilteredRequest(reader, input), { schemaVersion: 11, id: input.id, kind: 'routine_page_filtered', value: { items: [], next: null } });
  assert.equal(reads, 1);
  for (const error of [new Error('/private/storage/detail'), { code: '/private/diagnostic' }, { code: 'corrupt_store' }, { code: 'cursor_expired' }]) {
    const failing = { proactive: { check() {}, routines: () => ({ async routinesFiltered(): Promise<never> { throw error; } }) } };
    const reply = await routineFilteredRequest(failing, input);
    assert.deepEqual(reply, { schemaVersion: 11, id: input.id, kind: 'error', code: 'code' in error && typeof error.code === 'string' && ['corrupt_store', 'cursor_expired'].includes(error.code) ? error.code : 'runtime_unavailable' });
  }
  await assert.rejects(routineFilteredRequest(reader, { ...input, extra: true })); assert.equal(reads, 1);
});
test('malformed page replies are unavailable and a failed private guard never delegates', async () => {
  const input = request(); let reads = 0;
  const denied = { proactive: { check() { throw { code: 'policy_denied' }; }, routines() { reads++; throw new Error(); } } };
  assert.deepEqual(await routineFilteredRequest(denied, input), { schemaVersion: 11, id: input.id, kind: 'error', code: 'policy_denied' }); assert.equal(reads, 0);
  const malformed = { proactive: { check() {}, routines: () => ({ async routinesFiltered() { return { items: [], next: '' }; } }) } };
  assert.deepEqual(await routineFilteredRequest(malformed, input), { schemaVersion: 11, id: input.id, kind: 'error', code: 'runtime_unavailable' });
});

test('private dispatch rejects filter-incompatible and over-limit routine replies with fixed errors', async () => {
  const r: import('@wivyn/contracts').Routine = { routineId: randomUUID(), conversationId: randomUUID(), title: 'Synthetic saved plan', content: 'Inert saved instructions',
    schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T00:00:00.000Z' }, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 },
    status: 'paused', revision: 2, confirmedAt: '2026-10-17T00:00:00.000Z', nextAt: null };
  const input = RoutineFilteredRequestSchema.parse({ ...request(), input: { activeOnly: true, limit: 1 } });
  for (const items of [[r], [{ ...r, status: 'active' as const }, { ...r, status: 'active' as const }]]) {
    const reader = { proactive: { check(write: boolean) { assert.equal(write, false); }, routines: () => ({ async routinesFiltered() { return { items, next: null }; } }) } };
    assert.deepEqual(await routineFilteredRequest(reader, input), { schemaVersion: 11, id: input.id, kind: 'error', code: 'runtime_unavailable' });
  }
});
