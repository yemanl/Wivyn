import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { TaskAdmissionCompareRequestSchema, validateTaskAdmissionCompareReply } from '@wivyn/contracts';
import { taskAdmissionCompareRequest } from './task-confirmation-service.js';

test('production private comparison roundtrip: keyless absent/admitted, full-review proof, unchanged lifecycle and full reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-task-compare-'));
  let agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const origin = (await agent.snapshot()).conversationId;
    const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'Exact private reviewed task', budget: { modelRequests: 4, toolCalls: 3, durationMs: 9000 }, capabilities: [], retryOf: null };
    const request = () => TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
    let req = request(); let reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind !== 'task_admission_compare') return; assert.equal(reply.value.disposition, 'absent');
    await agent.proactive.admit(input);
    const binding = { taskId: input.taskId, conversationId: origin }; const before = await agent.proactive.tasks().history.task(binding);
    req = request(); reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind !== 'task_admission_compare') return; assert.deepEqual(reply.value, { input, disposition: 'matched' });
    assert.deepEqual(await agent.proactive.tasks().history.task(binding), before);
    for (const change of [{ ...input, content: 'edited' }, { ...input, capabilities: [{ id: randomUUID(), label: 'New grant cannot prove old review' }] }]) {
      const changed = TaskAdmissionCompareRequestSchema.parse({ ...req, input: change }); const result = await taskAdmissionCompareRequest(agent, changed);
      assert.equal(result.kind, 'error');
    }
    await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
    req = request(); reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind === 'task_admission_compare') assert.equal(reply.value.disposition, 'matched');
    assert.deepEqual(await agent.proactive.tasks().history.task(binding), before);
    assert.equal((await agent.listConversations()).conversations.length, 1);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});
