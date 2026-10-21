import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { providerFromEnvironment } from '../../apps/engine/src/provider.js';
import { createRoutineService } from '../../apps/engine/src/routines/service.js';
/** Stopped-Engine setup through production routine operations, without a task/provider or SQL edit. */
export async function seedRunHistory(directory: string, conversationId: string) {
  await assert.rejects(access(join(directory, 'engine.lock')), { code: 'ENOENT' });
  const engineRequire = createRequire(new URL('../../apps/engine/package.json', import.meta.url));
  const load = (name: string) => import(pathToFileURL(engineRequire.resolve(name)).href);
  const { BACKGROUND_CONTEXT: context } = await import(new URL('./dist/context/index.js', pathToFileURL(engineRequire.resolve('@earendil-works/chord/package.json'))).href);
  const { Harness, createRegistry } = await load('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await load('@earendil-works/pi-durable/storage/sqlite/node');
  const harness: Parameters<typeof createRoutineService>[0]['harness'] = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), {
    registry: createRegistry(), models: providerFromEnvironment({}).models, onReport() {},
  }, context);
  const base = Date.now() - 33 * 7_200_000; let time = new Date(base).toISOString();
  try {
    const service = createRoutineService({ harness, coordinate: fn => fn(), ceiling: async (_tx, p) => { assert.equal(p.conversationId, conversationId); return { tools: [], identities: [] }; },
      tasks: { async capacity() { throw new Error('Expired setup must not check task capacity'); }, async reconcile() { return null; }, async reserve() { throw new Error('Setup must never admit'); } },
    }, { now: () => time });
    const preview = await service.propose({ proposalId: randomUUID(), routineId: randomUUID(), conversationId, expectedRevision: 0, title: 'Receipt beyond first page', content: 'Native acknowledged result needle', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T10:00:00.000Z' } });
    const routine = await service.confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: 0 });
    for (let n = 0; n < 32; n++) {
      time = new Date(base + n * 7_200_000).toISOString();
      await service.runNow({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: randomUUID() });
      time = new Date(Date.parse(time) + 3_600_001).toISOString(); await service.reconcile(time);
    }
    const first = await service.occurrences({ routineId: routine.routineId, limit: 32 });
    assert.equal(first.items.length, 32); assert.ok(first.items.every(o => o.status === 'missed' && o.taskId === null)); assert.equal(first.next, null);
    return { routine, first: first.items };
  } finally { await harness.close(context); }
}
