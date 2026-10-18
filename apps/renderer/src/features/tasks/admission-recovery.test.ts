import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProactiveClient, TaskLifecycle, TaskSummary } from '@wivyn/contracts';
import { createTaskAdmissions } from './admission-recovery.js';
const attempt: Parameters<ProactiveClient['admit']>[0] = { taskId: 'fresh-task', requestId: 'fresh-request', conversationId: 'original-chat-b', content: 'Exact original instructions', retryOf: 'old-task', capabilities: [], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600000 } };
test('unknown admission retains immutable reviewed IDs/origin/retryOf through subscription remount; explicit retry converges', async () => {
  let sends = 0; let release!: () => void; const inputs: unknown[] = [];
  const session = createTaskAdmissions({ admit: async value => { sends++; inputs.push(value); if (sends === 1) { await new Promise<void>(r => { release = r; }); throw new Error('runtime_unavailable'); } return {} as TaskSummary; }, task: async () => { throw new Error('not_found'); } });
  const pending = session.confirm(attempt); const unsubscribe = session.subscribe(() => {}); unsubscribe();
  assert.equal(session.busy(attempt.conversationId), true); await session.confirm(attempt); assert.equal(sends, 1);
  release(); await assert.rejects(pending); assert.equal(session.get(attempt.conversationId), attempt);
  await assert.rejects(session.confirm({ ...attempt, taskId: 'replacement' }), /unresolved_admission/); assert.equal(sends, 1);
  await session.confirm(attempt); assert.deepEqual(inputs, [attempt, attempt]); assert.equal(session.get(attempt.conversationId), undefined); assert.equal(session.accepted(attempt), true);
});
test('definite refusal needs authoritative absence; failed reconciliation keeps original review', async () => {
  let unavailable = true;
  const session = createTaskAdmissions({ admit: async () => { throw new Error('policy_denied'); }, task: async () => { throw new Error(unavailable ? 'runtime_unavailable' : 'not_found'); } });
  await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), attempt);
  unavailable = false; await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), undefined); assert.equal(session.accepted(attempt), false);
});
test('an authoritative existing task after a refusal does not replace the unresolved original admission', async () => {
  const session = createTaskAdmissions({ admit: async () => { throw new Error('conflict'); }, task: async () => ({} as TaskLifecycle) });
  await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), attempt);
});
