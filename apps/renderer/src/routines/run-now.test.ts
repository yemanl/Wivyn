import type { Occurrence, RunNowCustodyClient, RunNowInput } from '@wivyn/contracts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunNow, describeRunNowError } from './run-now.js';

const input = (over: Partial<RunNowInput> = {}): RunNowInput =>
  ({ routineId: 'r-1', expectedRevision: 3, requestId: 'q-1', conversationId: 'c-1', ...over });

const ack = (i: RunNowInput): Occurrence => ({
  occurrenceId: 'occ-1', routineId: i.routineId, revision: i.expectedRevision, kind: 'run_now',
  scheduledAt: '2026-10-23T08:00:00Z', taskId: null, status: 'reserved', reason: 'none',
});

function fakeCustody(over: Partial<RunNowCustodyClient> = {}) {
  const calls: string[] = [];
  const seen: RunNowInput[] = [];
  const base: RunNowCustodyClient = {
    capture: async i => { calls.push('capture'); seen.push(i); return ack(i); },
    summaries: async () => [],
    read: async i => ({ input: i, capturedAt: '2026-10-23T08:00:00Z' }),
    reconcile: async i => { calls.push('reconcile'); return { input: i, disposition: 'accepted', acknowledgement: ack(i) }; },
    retry: async i => ({ input: i, disposition: 'accepted', acknowledgement: ack(i) }),
    acknowledge: async () => { calls.push('acknowledge'); },
    release: async () => { calls.push('release'); },
    legacyAck: async () => undefined,
  };
  // Overridden methods still record the call and the capture input.
  const client = Object.fromEntries(Object.entries(base).map(([key, method]) => [
    key,
    over[key as keyof RunNowCustodyClient]
      ? async (...args: unknown[]) => {
        calls.push(key);
        if (key === 'capture') seen.push(args[0] as RunNowInput);
        return await (over[key as keyof RunNowCustodyClient] as (...a: unknown[]) => unknown)(...args);
      }
      : method,
  ])) as unknown as RunNowCustodyClient;
  return { client, calls, seen };
}

test('a verified submit captures, reconciles and acknowledges in order', async () => {
  const { client, calls } = fakeCustody();
  const result = await createRunNow(() => client)(input());
  assert.equal(result.occurrenceId, 'occ-1');
  assert.deepEqual(calls, ['capture', 'reconcile', 'acknowledge']);
});

test('a lost capture reply keeps the same request id on the next press', async () => {
  let attempts = 0;
  const { client, seen } = fakeCustody({
    capture: async i => { attempts += 1; if (attempts === 1) throw new Error('runtime_unavailable'); return ack(i); },
  });
  const runNow = createRunNow(() => client);
  await assert.rejects(runNow(input()), /runtime_unavailable/);
  // The card mints a fresh input on resend; the controller still sends the kept request.
  await runNow(input({ requestId: 'q-2' }));
  assert.deepEqual(seen.map(entry => entry.requestId), ['q-1', 'q-1']);
});

test('a refused preflight clears the pending request, so the next press draws a new id', async () => {
  const { client, calls, seen } = fakeCustody({ capture: async () => { throw new Error('run_now_not_attempted'); } });
  const runNow = createRunNow(() => client);
  await assert.rejects(runNow(input()), /run_now_not_attempted/);
  await assert.rejects(runNow(input({ requestId: 'q-2' })), /run_now_not_attempted/);
  assert.deepEqual(seen.map(entry => entry.requestId), ['q-1', 'q-2']);
  assert.deepEqual(calls, ['capture', 'capture']);
});

test('an absent or mismatched comparison fails without acknowledging and keeps the request', async () => {
  const absent = fakeCustody({ reconcile: async i => ({ input: i, disposition: 'absent' }) });
  const runNowAbsent = createRunNow(() => absent.client);
  await assert.rejects(runNowAbsent(input()), /runtime_unavailable/);
  // The card mints a fresh input on resend; the controller still sends the kept request.
  await assert.rejects(runNowAbsent(input({ requestId: 'q-2' })), /runtime_unavailable/);
  assert.deepEqual(absent.seen.map(entry => entry.requestId), ['q-1', 'q-1']);
  assert.ok(!absent.calls.includes('acknowledge'));

  const other = { ...ack(input()), occurrenceId: 'occ-other' };
  const mismatched = fakeCustody({ reconcile: async i => ({ input: i, disposition: 'accepted', acknowledgement: other }) });
  const runNowMismatched = createRunNow(() => mismatched.client);
  await assert.rejects(runNowMismatched(input()), /runtime_unavailable/);
  assert.ok(!mismatched.calls.includes('acknowledge'));

  const wrongRoutine = fakeCustody({ capture: async i => ({ ...ack(i), revision: i.expectedRevision - 1 }) });
  await assert.rejects(createRunNow(() => wrongRoutine.client)(input()), /runtime_unavailable/);
  assert.ok(!wrongRoutine.calls.includes('acknowledge'));
});

test('a failed acknowledgement still settles the submit', async () => {
  const { client, calls, seen } = fakeCustody({
    acknowledge: async () => { throw new Error('runtime_unavailable'); },
  });
  const runNow = createRunNow(() => client);
  const result = await runNow(input());
  assert.equal(result.occurrenceId, 'occ-1');
  assert.deepEqual(calls, ['capture', 'reconcile', 'acknowledge']);
  // Cleanup is the recovery section's job now; the next press draws a fresh request.
  await runNow(input({ requestId: 'q-2' }));
  assert.deepEqual(seen.map(entry => entry.requestId), ['q-1', 'q-2']);
});

test('custody errors get a plain-language description', () => {
  assert.equal(describeRunNowError(new Error('run_now_not_attempted')), '请求没有提交，也没有保存：保留请求已满，这次不会在重启后保留。');
  assert.equal(describeRunNowError(new Error('conflict')), '计划已被修改，这次没有运行。');
  assert.equal(describeRunNowError(new Error('run_now_uncertain')), '本地记录不确定，重启 Wivyn 后再查看。');
  assert.equal(describeRunNowError(new Error('mystery')), '没能完成，请稍后再试。');
});
