import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activationEngine } from './activation.js';
import { forgetting } from './forgetting.js';
import { memoryOp, openMemoryStore } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from '../pulse/log.js';

test('a hot trigger seeds the newest 64 active nodes through archival, forgetting, compensation and reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hot-trigger-'));
  let store = await openMemoryStore(root, () => 10000);
  const db = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const log = mindLog(
    db,
    () => [store.participant],
    () => 10000,
  );
  const rows = Array.from({ length: 5000 }, (_, i) =>
    nodeRow(`n${String(i).padStart(4, '0')}`, {
      title: 'Orchid',
      content: 'Synthetic orchid',
      when_to_recall: 'Orchid',
      created_at: i,
    }),
  );
  const expected = (skip = 0) =>
    rows
      .slice(5000 - 64 - skip, 5000 - skip)
      .map(row => String(row.id))
      .sort();
  const matches = () => [...store.triggers.match('a HOT SIGNAL today')].sort();
  try {
    assert.deepEqual(
      log.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic hot trigger',
        ops: rows.flatMap(row => [
          memoryOp('nodes', row),
          memoryOp('triggers', { term: 'hot signal', node_id: String(row.id) }),
        ]),
      }).rejected,
      [],
    );
    assert.deepEqual(matches(), expected());
    const engine = await activationEngine(store);
    assert.deepEqual(
      (await engine.recall({ text: 'hot signal', limit: 5000 })).map(row => row.node.id).sort(),
      expected(),
    );
    const newest = rows.at(-1)!;
    const archived = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic archival',
      ops: [memoryOp('nodes', { ...newest, status: 'archived' }, newest)],
    });
    assert.deepEqual(archived.rejected, []);
    assert.deepEqual(matches(), expected(1));
    assert.deepEqual(log.revert(archived.changesetId).skipped, []);
    assert.deepEqual(matches(), expected());
    const plan = forgetting(store)({ nodeId: String(newest.id) }, 10000);
    const forgotten = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic forgetting',
      ops: plan.ops,
    });
    assert.deepEqual(forgotten.rejected, []);
    assert.deepEqual(matches(), expected(1));
    assert.deepEqual(log.revert(forgotten.changesetId).skipped, []);
    assert.deepEqual(matches(), expected());
    store.close();
    store = await openMemoryStore(root, () => 10000);
    assert.deepEqual(matches(), expected());
  } finally {
    db.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
