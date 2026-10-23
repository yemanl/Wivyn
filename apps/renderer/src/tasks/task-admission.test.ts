import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReviewedTaskAdmission, TaskAdmissionComparison, TaskSummary } from '@wivyn/contracts';
import { createAttentionCloser } from './attention-closer';
import { admitTask } from './task-admission';

const input: ReviewedTaskAdmission = {
  taskId: '00000000-0000-4000-8000-000000000001', conversationId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000003', content: '整理笔记',
  budget: { modelRequests: 8, toolCalls: 16, durationMs: 600_000 }, retryOf: null, capabilities: [],
};

/** A Main stand-in: `admit` replies are scripted, and the Engine's view decides reconcile. */
function setup(replies: ('ok' | 'lost-after' | 'lost-before' | string)[]) {
  let started = false;
  const calls: string[] = [];
  const sent: ReviewedTaskAdmission[] = [];
  const port = {
    admit: async (value: ReviewedTaskAdmission) => {
      calls.push('admit'); sent.push(value);
      const reply = replies.shift() ?? 'ok';
      if (reply === 'ok' || reply === 'lost-after') started = true;
      if (reply === 'ok') return {} as TaskSummary;
      throw new Error(reply.startsWith('lost') ? 'runtime_unavailable' : reply);
    },
    confirmations: {
      reconcile: async (value: ReviewedTaskAdmission): Promise<TaskAdmissionComparison> => { calls.push('reconcile'); return { input: value, disposition: started ? 'matched' : 'absent' }; },
      acknowledge: async () => { calls.push('acknowledge'); },
      release: async () => { calls.push('release'); },
      summaries: async () => [], read: async () => input, retry: async () => {},
    },
  };
  return { port, calls, sent };
}

test('a started task drops its saved confirmation', async () => {
  const { port, calls } = setup(['ok']);
  assert.deepEqual(await admitTask(port, input), { kind: 'started', cleaned: true });
  assert.deepEqual(calls, ['admit', 'reconcile', 'acknowledge']);
});

test('a lost reply for a task that did start counts as started, not as a failure', async () => {
  const { port, calls } = setup(['lost-after']);
  assert.deepEqual(await admitTask(port, input), { kind: 'started', cleaned: true });
  assert.ok(!calls.includes('release'));
});

test('a lost reply before the Engine saw it throws and keeps the confirmation, and the resend is the same input', async () => {
  const { port, calls, sent } = setup(['lost-before', 'ok']);
  await assert.rejects(admitTask(port, input), /runtime_unavailable/);
  assert.ok(!calls.includes('release'), 'an unknown outcome is never released');
  assert.deepEqual(await admitTask(port, input), { kind: 'started', cleaned: true });
  assert.equal(sent[0], sent[1]);
});

test('a definite refusal releases the saved confirmation', async () => {
  const { port, calls } = setup(['capacity']);
  assert.deepEqual(await admitTask(port, input), { kind: 'refused', code: 'capacity' });
  assert.deepEqual(calls, ['admit', 'reconcile', 'release']);
});

test('a confirmation Main refused to save is reported without touching custody', async () => {
  const { port, calls } = setup(['confirmation_not_attempted']);
  assert.deepEqual(await admitTask(port, input), { kind: 'refused', code: 'confirmation_full' });
  assert.deepEqual(calls, ['admit']);
});

test('closing a reminder again after a lost reply reuses its request id; success draws a new one', async () => {
  const seen: string[] = [];
  const replies = ['lost', 'ok', 'ok'];
  let n = 0;
  const close = createAttentionCloser(() => ({
    closeAttention: async ({ requestId }) => { seen.push(requestId); if (replies.shift() === 'lost') throw new Error('runtime_unavailable'); return {} as TaskSummary; },
  }), () => `id-${++n}`);
  const binding = { taskId: input.taskId, conversationId: input.conversationId };
  await assert.rejects(close(binding));
  await close(binding);
  await close(binding);
  assert.deepEqual(seen, ['id-1', 'id-1', 'id-2']);
});
