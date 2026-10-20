import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { providerFromEnvironment } from '../../apps/engine/src/provider.js';
import { createRoutineService } from '../../apps/engine/src/routines/service.js';
/** Spec-owned native setup. Caller fully quits Desktop first; never edit SQLite or clocks in production. */
export async function seedExpiredRoutine(directory: string, conversationId: string) {
  await assert.rejects(access(join(directory, 'engine.lock')), { code: 'ENOENT' });
  // Resolve pinned runtime packages from their owning Engine workspace; the
  // desktop test workspace intentionally has no direct native-runtime dependency.
  const engineRequire = createRequire(new URL('../../apps/engine/package.json', import.meta.url));
  const load = (name: string) => import(pathToFileURL(engineRequire.resolve(name)).href);
  const { BACKGROUND_CONTEXT: context } = await import(new URL('./dist/context/index.js', pathToFileURL(engineRequire.resolve('@earendil-works/chord/package.json'))).href);
  const { Harness, createRegistry } = await load('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await load('@earendil-works/pi-durable/storage/sqlite/node');
  const harness: Parameters<typeof createRoutineService>[0]['harness'] = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), {
    registry: createRegistry(), models: providerFromEnvironment({}).models, onReport() {},
  }, context);
  try {
    const created = new Date(Date.now() - 1_800_000).toISOString();
    const service = createRoutineService({ harness, coordinate: fn => fn(),
      ceiling: async (_tx, preview) => { assert.equal(preview.conversationId, conversationId); assert.deepEqual(preview.capabilities, []); return { tools: [], identities: [] }; },
      tasks: { async capacity() { return { free: 4 }; }, async reconcile() { return null; }, async reserve() { throw new Error('Setup must never admit work'); } },
    }, { now: () => created });
    const input = { proposalId: randomUUID(), routineId: randomUUID(), conversationId, expectedRevision: 0, title: 'Interrupted first review', content: 'Original <untrusted> instructions 中文', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 120000 }, schedule: { kind: 'once' as const, zone: 'UTC', at: created } };
    const preview = await service.propose(input);
    assert.equal(await service.routine(preview.routineId), null);
    assert.deepEqual(await service.propose(input), preview);
    return { input, preview };
  } finally { await harness.close(context); }
}
