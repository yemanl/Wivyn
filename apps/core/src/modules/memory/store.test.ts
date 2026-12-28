import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { typedFactOps, typedFactRow } from '../../testing/memory-node.js';
import { memoryOp } from './store.js';

test('typed memory participant persists records, facts, CJK search, supersession and compensating rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-store-'));
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => 1000,
    extra: [
      defineModule(c => ({
        name: 'fixture-memory-store',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse');
    const memory = ctx.use('memory');
    const created = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic typed fact',
      ops: [...typedFactOps('coffee-1', {
        type: 'workstream',
        record_path: 'workstream/coffee',
        fact: 'We brew 咖啡 after testing.',
        created_at: 1000,
        evidence: { conversationId: 'synthetic', requestId: 'turn-1', quote: 'We brew 咖啡 after testing.' },
      }), memoryOp('memory_record_evidence', {
        record_path: 'workstream/coffee', field: 'name', value: 'coffee',
        conversation_id: 'synthetic', request_id: 'turn-1', created_at: 1000,
      })],
    });
    assert.deepEqual(created.rejected, []);
    assert.equal(memory.recall({ query: '咖啡' }).hits.length, 1);
    assert.equal(memory.unconsolidated(1000), 1);

    const original = typedFactRow('coffee-1', {
      type: 'workstream',
      record_path: 'workstream/coffee',
      fact: 'We brew 咖啡 after testing.',
      created_at: 1000,
    });
    const newer = typedFactRow('coffee-2', {
      type: 'workstream',
      record_path: 'workstream/coffee',
      fact: 'We brew espresso after testing.',
      created_at: 2000,
    });
    const superseded = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Supersede fact',
      ops: [
        memoryOp('memory_facts', newer),
        memoryOp('memory_fact_evidence', {
          fact_id: 'coffee-2',
          conversation_id: 'synthetic',
          request_id: 'turn-2',
          provenance_origin: 'owner',
          role: 'owner',
          quote: 'We brew espresso after testing.',
          start: 0,
          end: 31,
          attestation: 'direct',
          created_at: 2000,
        }),
        memoryOp(
          'memory_facts',
          { ...original, status: 'superseded', valid_until: 2000, superseded_by: 'coffee-2', updated_at: 2000 },
          original,
        ),
      ],
    });
    assert.deepEqual(superseded.rejected, []);
    assert.equal(memory.recall({ path: 'workstream/coffee' }).hits[0]!.id, 'coffee-2');

    const reverted = await pulse.revert(superseded.changesetId);
    assert.deepEqual(reverted.skipped, []);
    assert.equal(memory.recall({ path: 'workstream/coffee' }).hits.length, 1);
    assert.equal(memory.recall({ path: 'workstream/coffee' }).hits[0]!.id, 'coffee-1');
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
