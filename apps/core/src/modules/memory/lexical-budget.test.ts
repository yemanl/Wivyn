import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openMemoryStore } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { activationEngine } from './activation.js';

test('lexical budget retains rare cues and follows deletion, archive, rollback and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-lexical-budget-'));
  let store = await openMemoryStore(root, () => 1000);
  try {
    const row = nodeRow('rare', {
      kind: 'concept',
      title: 'quasarneedle',
      content: 'common durable verification',
      when_to_recall: 'common durable verification',
      scope: '/synthetic',
    });
    const keys = Object.keys(row);
    const put = store.db.prepare(
      `INSERT INTO nodes(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`,
    );
    store.db.exec('BEGIN');
    for (let i = 0; i < 600; i++)
      put.run(...Object.values({ ...row, id: `node-${i}`, title: i === 599 ? 'quasarneedle' : 'common' }));
    store.db.exec('COMMIT');
    assert.equal(store.lexical('common durable verification').size, 0);
    assert.ok(store.lexical('common durable verification quasarneedle').has('node-599'));
    store.triggers.update('common', 'node-599', true, 1000);
    const engine = await activationEngine(store);
    const cue = {
      text: 'common durable verification',
      cwd: '/synthetic',
      mood: { valence: 0, arousal: 0, dominance: 0 },
      concerns: [],
      exclude: new Set<string>(),
      now: 1000,
    };
    assert.ok(engine.activate(cue).focus.some(hit => hit.node.id === 'node-599'));
    assert.equal(engine.activate({ ...cue, cwd: null }).focus.length, 1);
    assert.equal(
      engine.activate(cue).focus.length,
      4,
      'directory seeds still contribute alongside a trigger',
    );
    store.db.exec("BEGIN; DELETE FROM nodes WHERE id='node-599';");
    assert.equal(store.lexical('quasarneedle').size, 0);
    store.db.exec('ROLLBACK');
    assert.ok(store.lexical('quasarneedle').has('node-599'));
    store.db.exec("UPDATE nodes SET status='archived' WHERE id='node-599'");
    assert.equal(store.lexical('quasarneedle').size, 0);
    store.db.exec("UPDATE nodes SET status='active' WHERE id='node-599'");
    const before = store.lexical('quasarneedle');
    store.close();
    store = await openMemoryStore(root, () => 1000);
    assert.deepEqual(store.lexical('quasarneedle'), before);
    store.db.exec("DELETE FROM nodes WHERE id<>'node-599'");
    assert.ok(store.lexical('common durable verification').has('node-599'));
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
