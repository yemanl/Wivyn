import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule } from '../../runtime/module.js';
import { canonical } from '../../runtime/mind-store.js';
import { openCore } from '../../testing/core.js';
import { memoryOp, openMemoryStore } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('graph participant persists immutable episodes, CJK indexes, triggers, supersession and compensating rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-graph-'));
  let pulse!: import('../pulse/types.js').PulseApi;
  let memory!: import('./types.js').MemoryApi;
  const extra = [
    defineModule(ctx => ({
      name: 'fixture-mind',
      start() {
        pulse = ctx.use('pulse');
        memory = ctx.use('memory');
      },
    })),
  ];
  let core = await openCore(root, { extra, now: () => 1000 });
  try {
    const original = nodeRow('episode');
    const trigger = { term: 'test scene', node_id: 'episode' };
    const evidence = {
      node_id: 'episode',
      conversation_id: 'synthetic',
      request_id: 'synthetic',
      role: 'owner',
      quote: 'coffee',
      start: 0,
      end: 6,
    };
    const created = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic scene',
      ops: [memoryOp('nodes', original), memoryOp('triggers', trigger), memoryOp('evidence', evidence)],
    });
    assert.deepEqual(created.rejected, []);
    assert.equal(memory.nodes(['episode'])[0]!.content, original.content);
    const store = await openMemoryStore(join(root, 'data/modules/memory'), () => 1000);
    assert.ok(store.lexical('咖啡').has('episode'));
    assert.ok(store.triggers.match('new test scene today').has('episode'));
    assert.throws(
      () => store.db.prepare("UPDATE nodes SET content='modified' WHERE id='episode'").run(),
      /episode_immutable/,
    );
    const rejected = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Cannot rewrite episode',
      ops: [memoryOp('nodes', { ...original, content: 'rewritten' }, original)],
    });
    assert.match(rejected.rejected[0]!.reason, /episode_immutable/);
    store.close();
    const before = memory.nodes(['episode']);
    const newer = nodeRow('new', { kind: 'concept', created_at: 2000 });
    const superseded = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Supersede',
      ops: [
        memoryOp('nodes', newer),
        memoryOp(
          'nodes',
          { ...original, status: 'superseded', superseded_by: 'new', valid_until: 2000, expired_at: 2000 },
          original,
        ),
      ],
    });
    assert.deepEqual(superseded.rejected, []);
    assert.equal(memory.nodes(['episode'])[0]!.validUntil, 2000);
    assert.equal(memory.nodes(['episode'])[0]!.supersededBy, 'new');
    assert.deepEqual((await pulse.revert(superseded.changesetId)).skipped, []);
    assert.equal(canonical(memory.nodes(['episode'])), canonical(before));
    assert.equal(memory.nodes(['new']).length, 0);
    // A later rollback has modified the object, so the original creation is now a conflict.
    assert.ok((await pulse.revert(created.changesetId)).skipped.length > 0);
    const independent = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Independent',
      ops: [memoryOp('nodes', nodeRow('temporary'))],
    });
    assert.deepEqual((await pulse.revert(independent.changesetId)).skipped, []);
    assert.equal(memory.nodes(['temporary']).length, 0);
    const linkedTrigger = { term: 'linked fixture', node_id: 'referenced' };
    const linked = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Referenced fixture',
      ops: [memoryOp('nodes', nodeRow('referenced')), memoryOp('triggers', linkedTrigger)],
    });
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Later dependent operation',
      ops: [memoryOp('triggers', linkedTrigger, linkedTrigger)],
    });
    const linkedRollback = await pulse.revert(linked.changesetId);
    assert.equal(linkedRollback.skipped.length, 2);
    assert.ok(linkedRollback.skipped.some(r => r.reason === 'later_dependent_object'));
    assert.equal(memory.nodes(['referenced']).length, 1);

    await core.close();
    core = await openCore(root, { extra });
    assert.equal(memory.nodes(['episode']).length, 1);
    assert.equal(memory.unconsolidated(1000), 1);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
