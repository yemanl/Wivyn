import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createRegistry, defineDoc, defineDocFamily, Harness, type Tx, type SessionDocToken } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createModels } from '@earendil-works/pi-ai';
import { InboxManifest } from './inbox/store.js';
import { Manifest as Routines } from './routines/storage.js';
import { MemoryStoreDoc } from './hiraeth/store.js';
import { McpSettingsDoc } from './mcp/settings.js';
import { createDeliverySource } from './delivery.js';
import { randomUUID } from 'node:crypto';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';

function access<T extends import('@earendil-works/pi-durable').JsonObject>(token: SessionDocToken<T>) {
  return { snapshot: (h: Harness) => h.snapshot(token, context), commit: (tx: Tx) => tx.doc(token) };
}
const key = 'a'.repeat(64);
const original = { id: randomUUID(), category: 'preference', scope: { kind: 'global' }, text: 'Synthetic retained memory', source: { kind: 'manual' } };
const at = '2026-01-01T00:00:00.000Z';
const cases = [
  { kind: 'wivyn.inbox.manifest', version: 1, ...access(InboxManifest), value: { version: 1, key, count: 0, consumed: { tasks: 0, routines: 0 }, settings: { enabled: false, notifications: true }, notified: 0, privateHistory: true }, obsolete: 'privateHistory' },
  { kind: 'wivyn.routines', version: 1, ...access(Routines), value: { version: 1, key, active: [], pending: [], rotation: 7, routines: 0, proposals: 0, events: 0, privateHistory: true }, obsolete: 'privateHistory' },
  { kind: 'wivyn.memory.store', version: 2, ...access(MemoryStoreDoc), value: { entries: [{ original, record: { ...original, authority: 'user', revision: 1, createdAt: at, updatedAt: at } }], everWritten: true }, obsolete: 'everWritten' },
  { kind: 'wivyn.mcp.settings', version: 1, ...access(McpSettingsDoc), value: { version: 1, servers: [{ id: 'synthetic', identity: key, enabled: true, tools: [key] }], privateHistory: true }, obsolete: 'privateHistory' },
];

for (const entry of cases) test(`prior engine-v2 ${entry.kind} reopens and commits without obsolete fields`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-document-upgrade-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'rings.sqlite')), { registry: createRegistry(), models: createModels() }, context);
  let harness = await open();
  const prior = defineDoc({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: entry.kind, version: entry.version, scope: 'session', initial: () => JSON.parse(JSON.stringify(entry.value)) });
  const expected = Object.fromEntries(Object.entries(entry.value).filter(([key]) => key !== entry.obsolete));
  try {
    await harness.commit(async tx => { await tx.doc(prior); }, context);
    await harness.close(context); harness = await open();
    assert.deepEqual(await entry.snapshot(harness), expected);
    await harness.commit(async tx => { await entry.commit(tx); }, context);
    await harness.close(context); harness = await open();
    assert.deepEqual(await entry.snapshot(harness), expected);
  } finally { await harness.close(context); await rm(directory, { recursive: true, force: true }); }
});

for (const entry of cases) for (const corruption of ['unknown field', 'malformed obsolete field'] as const) test(`prior engine-v2 ${entry.kind} rejects ${corruption} without replacing data`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-corrupt-upgrade-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'rings.sqlite')), { registry: createRegistry(), models: createModels() }, context);
  let harness = await open();
  const value = corruption === 'unknown field' ? { ...entry.value, unexpected: true } : { ...entry.value, [entry.obsolete]: 'invalid' };
  const prior = defineDoc({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: entry.kind, version: entry.version, scope: 'session', initial: () => JSON.parse(JSON.stringify(value)) });
  try {
    await harness.commit(async tx => { await tx.doc(prior); }, context);
    await harness.close(context); harness = await open();
    await assert.rejects(entry.snapshot(harness));
    await assert.rejects(harness.commit(async tx => { await entry.commit(tx); }, context));
    await harness.close(context); harness = await open();
    assert.deepEqual(await harness.snapshot(prior, context), value);
  } finally { await harness.close(context); await rm(directory, { recursive: true, force: true }); }
});

test('prior engine-v2 web history and delivery journal reopen through production services', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-agent-upgrade-'));
  const home = join(directory, 'home');
  const harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'rings.sqlite')), { registry: createRegistry(), models: createModels() }, context);
  const web = defineDoc({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.web.history', version: 1, scope: 'session', initial: () => ({ private: true, revoked: true }) });
  const proposalId = randomUUID();
  const event = { eventId: randomUUID(), sequence: 1, conversationId: randomUUID(), at, target: { kind: 'action_approval' as const, proposalId }, taskId: null, routineId: null };
  const delivery = defineDoc({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.delivery', version: 1, scope: 'session', initial: () => ({ through: 4, count: 1, actions: [proposalId] }) });
  const pages = defineDocFamily({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.delivery.page', version: 1, scope: 'session', family: true, initial: () => ({ items: [event] }) });
  await harness.commit(async tx => { await tx.doc(web); await tx.doc(delivery); await tx.doc(pages, '0', null); }, context);
  await harness.close(context);
  const reopened = await Harness.open(await openNodeSqliteStorage(join(directory, 'rings.sqlite')), { registry: createRegistry(), models: createModels() }, context);
  const empty = { async events(input: { after: number }) { assert.equal(input.after, 4); return { items: [], through: 4, more: false }; }, async task() { return null; }, async result() { return null; } };
  const source = createDeliverySource(reopened, empty, empty, operation => operation());
  try { assert.deepEqual(await source.events({ source: 'tasks', after: 0, limit: 32 }), { items: [event], through: 1, more: false }); }
  finally { await reopened.close(context); }
  try {
    for (let i = 0; i < 2; i++) {
      const agent = await openAgent({ dataDirectory: directory, home, provider: providerFromEnvironment({}) });
      try { assert.equal(agent.proactive.status().available, true); await agent.proactive.wake(); }
      finally { await agent.close(); }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
