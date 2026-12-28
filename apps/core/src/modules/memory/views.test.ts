import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';

test('typed memory views paginate records, recall CJK facts, write and forget facts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-views-'));
  const now = Date.UTC(2026, 9, 25, 10, 0, 0);
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-memory-views',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const ops = [
      ...typedFactOps('anchor', {
        type: 'world',
        record_path: 'world/place/cafe-blue',
        recordName: 'Blue Cafe',
        entity_kind: 'place',
        fact: 'Blue Cafe serves 咖啡 every morning.',
        created_at: now,
      }),
      ...Array.from({ length: 105 }, (_, i) =>
        typedFactOps(`ws-${i}`, {
          type: 'workstream',
          record_path: `workstream/project-${String(i).padStart(3, '0')}`,
          fact: `Project ${i} tracks milestone deliverables.`,
          created_at: now - i,
        }),
      ).flat(),
    ];
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed typed records for pagination',
      ops,
    });

    const first = await core.memory.records({ type: 'workstream' });
    assert.equal(first.records.length, 100);
    assert.ok(first.next);
    const second = await core.memory.records({ type: 'workstream', cursor: first.next! });
    assert.equal(second.records.length, 5);
    assert.equal(second.next, null);
    await assert.rejects(core.memory.records({ type: 'world', cursor: first.next! }), /invalid_cursor/);

    const recalled = await core.memory.recall({ query: '咖啡' });
    assert.ok(recalled.hits.some(hit => hit.id === 'anchor'));

    const detail = await core.memory.record({ path: 'world/place/cafe-blue' });
    assert.equal(detail.record.name, 'Blue Cafe');
    assert.equal(detail.facts.length, 1);

    const written = await core.memory.writeFact({
      type: 'user_profile',
      fact: 'Owner prefers pour-over coffee.',
    });
    assert.equal(written.action, 'written');
    assert.ok(written.changesetId);

    const forgotten = await core.memory.forgetFact({
      type: 'user_profile',
      fact: 'Owner prefers pour-over coffee.',
      meta: { reason: 'Switched to tea' },
    });
    assert.equal(forgotten.status, 'forgotten');
    assert.equal((await core.memory.recall({ path: 'user_profile/owner' })).hits.length, 0);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
