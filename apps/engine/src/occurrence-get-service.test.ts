import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { OccurrenceGetRequestSchema } from '@wivyn/contracts';
import { occurrenceGetRequest } from './occurrence-get-service.js';
test('exact occurrence private dispatch repeats strict validation and denies before delegation', async () => {
  const request = OccurrenceGetRequestSchema.parse({ schemaVersion: 13, id: randomUUID(), operation: 'occurrence_get', input: { conversationId: randomUUID(), routineId: randomUUID(), occurrenceId: randomUUID() } });
  let reads = 0;
  const agent = { proactive: { check(write: boolean) { assert.equal(write, false); throw { code: 'policy_denied' }; }, routines() { reads++; throw new Error(); } } };
  assert.deepEqual(await occurrenceGetRequest(agent, request), { schemaVersion: 13, id: request.id, kind: 'error', code: 'policy_denied' }); assert.equal(reads, 0);
  await assert.rejects(occurrenceGetRequest(agent, { ...request, input: { ...request.input, extra: true } }));
  assert.deepEqual(await occurrenceGetRequest(undefined, request), { schemaVersion: 13, id: request.id, kind: 'error', code: 'runtime_unavailable' });
});

test('native exact read is marker-free when absent; reserved/blocked/missed and corrupt frozen source stay read-only', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { Harness } = await import('@earendil-works/pi-durable'); const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { openAgent } = await import('./agent.js'); const { providerFromEnvironment } = await import('./provider.js');
  const { Documents, Manifest, hash } = await import('./routines/storage.js');
  let harness!: import('@earendil-works/pi-durable').Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-occurrence-read-'));
  const agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const conversationId = (await agent.snapshot()).conversationId;
    const other = (await agent.createConversation(randomUUID())).conversationId;
    const service = agent.proactive.routines();
    const request = (routineId: string, occurrenceId: string, source = conversationId) => OccurrenceGetRequestSchema.parse({ schemaVersion: 13, id: randomUUID(), operation: 'occurrence_get', input: { conversationId: source, routineId, occurrenceId } });
    agent.proactive.seal();
    let commits = 0; let unsubscribe = harness.subscribeCommits(() => { commits++; });
    const absent = await occurrenceGetRequest(agent, request(randomUUID(), randomUUID())); assert.equal(absent.kind, 'error');
    assert.equal(commits, 0); assert.equal(await harness.snapshot(Manifest, context), undefined); unsubscribe();
    const p = await service.propose({ proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0, conversationId, title: 'Exact source', content: 'No provider', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
    const r = await service.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 }); const ack = await service.runNow({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    const query = request(r.routineId, ack.occurrenceId);
    async function check(status: string) {
      commits = 0; unsubscribe = harness.subscribeCommits(() => { commits++; });
      try {
        const reply = await occurrenceGetRequest(agent, query); assert.equal(reply.kind, 'occurrence_get'); if (reply.kind !== 'occurrence_get') throw new Error();
        assert.equal(reply.value.occurrence.status, status); assert.equal(reply.value.occurrence.taskId, null); assert.equal(commits, 0);
      } finally { unsubscribe(); }
    }
    await check('reserved'); await agent.proactive.resume(); agent.proactive.seal(); await check('blocked');
    const foreign = await occurrenceGetRequest(agent, request(r.routineId, ack.occurrenceId, other)); assert.equal(foreign.kind, 'error'); if (foreign.kind === 'error') assert.equal(foreign.code, 'not_found');
    await service.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() }); await check('missed');
    const doc = await harness.snapshot(Documents, `occurrence/${ack.occurrenceId}`, context); const row = JSON.parse(doc!.json!);
    row.input.conversationId = other; row.payloadHash = hash({ key: row.key, input: row.input, ceiling: row.ceiling, budget: row.budget, schedule: row.schedule, scheduledAt: row.view.scheduledAt, kind: row.view.kind });
    await harness.commit(async tx => { (await tx.doc(Documents, `occurrence/${ack.occurrenceId}`, null)).json = JSON.stringify(row); }, context);
    const corrupt = await occurrenceGetRequest(agent, query); assert.equal(corrupt.kind, 'error'); if (corrupt.kind === 'error') assert.equal(corrupt.code, 'corrupt_store');
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});
