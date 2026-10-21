import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { RunNowCompareRequestSchema } from '@wivyn/contracts';
import { runNowCompareRequest } from '../run-now-compare-service.js';
test('comparison dispatch checks private read access and strict envelope before any delegation', async () => {
  const input = { conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 1 };
  const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'run_now_compare', input });
  let delegated = 0;
  const agent = { proactive: { check(write: boolean) { assert.equal(write, false); throw { code: 'policy_denied' }; }, routines() { delegated++; return { async compareRunNow() { throw new Error(); } }; } } };
  const denied = await runNowCompareRequest(agent, request); assert.deepEqual(denied, { schemaVersion: 14, id: request.id, kind: 'error', code: 'policy_denied' }); assert.equal(delegated, 0);
  await assert.rejects(runNowCompareRequest(agent, { ...request, input: { ...input, extra: true } }));
  const unavailable = await runNowCompareRequest(undefined, request); assert.equal(unavailable.kind, 'error'); if (unavailable.kind === 'error') assert.equal(unavailable.code, 'runtime_unavailable');
});
test('a valid request delegates the exact tuple once and binds the complete accepted reply', async () => {
  const input = { conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 1 };
  const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'run_now_compare', input });
  let calls = 0;
  const reply = await runNowCompareRequest({ proactive: { check(write: boolean) { assert.equal(write, false); }, routines() { return { async compareRunNow(value) { calls++; assert.deepEqual(value, input); return { input: value, disposition: 'absent' as const }; } }; } } }, request);
  assert.equal(calls, 1); assert.deepEqual(reply, { schemaVersion: 14, id: request.id, kind: 'run_now_compare', value: { input, disposition: 'absent' } });
  const mismatch = await runNowCompareRequest({ proactive: { check() {}, routines() { return { async compareRunNow() { return { input: { ...input, requestId: randomUUID() }, disposition: 'absent' as const }; } }; } } }, request);
  assert.equal(mismatch.kind, 'error');
});
