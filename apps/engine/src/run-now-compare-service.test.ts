import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { RunNowCompareRequestSchema } from '@wivyn/contracts';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { runNowCompareRequest } from './run-now-compare-service.js';
import { Documents, Manifest, hash, identity } from './routines/storage.js';
import { TaskIdentities, TaskManifestDoc } from './tasks/storage.js';
test('strict comparison authorization precedes all native reads; invalid requests and unavailable runtime never prove absence', async () => {
  const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'run_now_compare', input: { conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 1 } });
  const denied = { proactive: { check(write: boolean) { assert.equal(write, false); throw { code: 'policy_denied' }; }, routines(): never { throw new Error('must not read'); } } };
  assert.deepEqual(await runNowCompareRequest(denied, request), { schemaVersion: 14, id: request.id, kind: 'error', code: 'policy_denied' });
  await assert.rejects(runNowCompareRequest(denied, { ...request, input: { ...request.input, capturedAt: 'forged' } }));
  assert.equal((await runNowCompareRequest(undefined, request)).kind, 'error');
});
test('real native comparison proves only exact control/occurrence associations; absence, corruption, historical revision/end/archive and wrong-operation reuse are zero-effect', async t => {
  let harness!: Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-run-compare-'));
  let agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const conversationId = (await agent.snapshot()).conversationId, other = (await agent.createConversation(randomUUID())).conversationId;
    agent.proactive.seal();
    const service = agent.proactive.routines();
    const input = { conversationId, routineId: randomUUID(), expectedRevision: 1, requestId: randomUUID() };
    let commits = 0; let unsub = harness.subscribeCommits(() => { commits++; });
    await assert.rejects(service.compareRunNow(input), /not_found/); assert.equal(await harness.snapshot(Manifest, context), undefined); assert.equal(commits, 0); unsub();
    const p = await service.propose({ conversationId, routineId: input.routineId, proposalId: randomUUID(), expectedRevision: 0, title: 'Saved request', content: 'No provider', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
    await service.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest });
    assert.deepEqual(await service.compareRunNow(input), { input, disposition: 'absent' });
    const { conversationId: _, ...control } = input; const ack = await service.runNow(control);
    const proof = { input, disposition: 'accepted', acknowledgement: ack };
    assert.deepEqual(await service.compareRunNow(input), proof);
    await assert.rejects(service.compareRunNow({ ...input, conversationId: other }), /not_found/);
    await assert.rejects(service.compareRunNow({ ...input, expectedRevision: 2 }), /corrupt_store/);
    const paused = await service.pause({ routineId: input.routineId, expectedRevision: 1, requestId: randomUUID() });
    await service.end({ routineId: input.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    await agent.updateConversation({ action: 'archive', conversationId, archived: true });
    commits = 0; unsub = harness.subscribeCommits(() => { commits++; }); assert.deepEqual(await service.compareRunNow(input), proof); assert.equal(commits, 0); unsub();
    await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) }); agent.proactive.seal();
    assert.deepEqual(await agent.proactive.routines().compareRunNow(input), proof);
    const receiptKey = 'control/' + input.requestId; const receipt = await harness.snapshot(Documents, receiptKey, context);
    for (const corrupt of [JSON.stringify({ hash: hash({ operation: 'pause', input: control }), result: ack }), JSON.stringify({ hash: hash({ operation: 'run_now', input: control }), result: { ...ack, scheduledAt: '2020-01-01T00:00:00.000Z' } }), '{']) {
      await harness.commit(async tx => { (await tx.doc(Documents, receiptKey, null)).json = corrupt; }, context);
      await assert.rejects(agent.proactive.routines().compareRunNow(input));
    }
    await harness.commit(async tx => { (await tx.doc(Documents, receiptKey, null)).json = receipt!.json; }, context);
    const absent = { ...input, requestId: randomUUID() }; const key = [absent.routineId, absent.expectedRevision, absent.requestId].join('/');
    await harness.commit(async tx => { (await tx.doc(TaskIdentities, 'occurrence/' + identity('occurrence', key), null)).taskId = identity('task', key); }, context);
    await assert.rejects(agent.proactive.routines().compareRunNow(absent), /corrupt_store/);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('real B task manifest with its full schema fields never makes an exact Run now look corrupt', async t => {
  let harness!: Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-run-manifest-'));
  let agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const conversationId = (await agent.snapshot()).conversationId; agent.proactive.seal();
    const service = agent.proactive.routines();
    const p = await service.propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Manifest proof', content: 'No provider', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
    const r = await service.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest });
    const input = { conversationId, routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() };
    const { conversationId: _source, ...control } = input; const acknowledgement = await service.runNow(control);
    // The task store's manifest is present with version/key/store/count/events/active.
    const manifest = await harness.snapshot(TaskManifestDoc, context);
    if (manifest) { assert.deepEqual(Object.keys(manifest).sort(), ['active', 'count', 'events', 'key', 'store', 'version']); }
    assert.deepEqual(await service.compareRunNow(input), { input, disposition: 'accepted', acknowledgement });
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('a present null task manifest is corrupt evidence and can never yield absence', async t => {
  let harness!: Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-run-null-manifest-'));
  const agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const conversationId = (await agent.snapshot()).conversationId; agent.proactive.seal();
    const service = agent.proactive.routines();
    const p = await service.propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Null manifest', content: 'No provider', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
    const r = await service.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest });
    // Absent exact request, but the task manifest document is present as null.
    const input = { conversationId, routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() };
    let writes = 0; const unsubscribe = harness.subscribeCommits(() => { writes++; });
    // Force a present but null manifest through the same Session family the task
    // store reads, without touching any production corruption-repair path.
    await harness.commit(async tx => {
      const doc = await tx.doc(TaskManifestDoc);
      // @ts-expect-error deliberately corrupt the present document for this regression.
      Object.keys(doc).forEach(key => delete doc[key]); Object.assign(doc, null);
    }, context);
    const before = writes;
    await assert.rejects(service.compareRunNow(input), /corrupt_store/);
    assert.equal(writes, before, 'comparison performs no write');
    unsubscribe();
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});
