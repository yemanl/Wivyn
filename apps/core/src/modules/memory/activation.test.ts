import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { activationEngine, activationParameters } from './activation.js';
import { memoryOp, openMemoryStore } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from '../pulse/log.js';
import { openMindStore } from '../../runtime/mind-store.js';

test('activation abstains, follows nonlexical edges/triggers, excludes injected nodes and reinforces only confirmed use', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-activate-'));
  const store = await openMemoryStore(root, () => 1000);
  const db = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const log = mindLog(
    db,
    () => [store.participant],
    () => 1000,
  );
  const engine = await activationEngine(store);
  try {
    const rows = ['seed', 'hidden', 'triggered', 'hub', ...Array.from({ length: 15 }, (_, i) => `n${i}`)].map(
      id =>
        nodeRow(id, {
          title: id === 'seed' ? 'Compiler anchor' : id,
          content: id,
          when_to_recall: id,
          access_count: id === 'n14' ? 0 : 100,
        }),
    );
    log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Fixture graph',
      ops: [
        ...rows.map(row => memoryOp('nodes', row)),
        memoryOp('triggers', { term: 'special signal', node_id: 'triggered' }),
        memoryOp('edges', { src: 'seed', dst: 'hidden', kind: 'co_activated', weight: 1, updated_at: 1000 }),
        ...Array.from({ length: 15 }, (_, i) =>
          memoryOp('edges', { src: 'seed', dst: `n${i}`, kind: 'relates_to', weight: 1, updated_at: 1000 }),
        ),
        ...rows
          .filter(row => row.id !== 'hub')
          .map(row =>
            memoryOp('edges', { src: row.id, dst: 'hub', kind: 'relates_to', weight: 1, updated_at: 1000 }),
          ),
      ],
    });
    const cue = (text: string) => ({
      text,
      cwd: null,
      mood: { valence: 0, arousal: 0, dominance: 0 },
      concerns: [],
      exclude: new Set<string>(),
      now: 1000,
    });
    assert.deepEqual(engine.activate(cue('unrelated zebras')), { focus: [], tips: [], markers: [] });
    const result = engine.activate(cue('Compiler'));
    const ids = [...result.focus.map(r => r.node.id), ...result.tips.map(t => t.id)];
    assert.ok(ids.includes('hidden'));
    assert.ok(
      (await engine.recall({ text: 'Compiler', limit: 20 })).length > 12,
      'explicit recall reaches beyond the pre-turn surface',
    );
    assert.notEqual(result.focus[0]?.node.id, 'hub');
    assert.ok(ids.includes('n14'), 'low-access exploration slot');
    assert.ok(engine.activate(cue('special signal')).focus.some(r => r.node.id === 'triggered'));
    assert.ok(
      !engine
        .activate({ ...cue('Compiler'), exclude: new Set(ids) })
        .focus.some(r => ids.includes(r.node.id)),
    );
    assert.equal(store.nodes(['seed'])[0]!.accessCount, 100, 'read path never reinforces');
    const used = engine.used({
      used: ['seed', 'hidden', 'triggered'],
      injected: new Set(['seed', 'hidden']),
      now: 2000,
    });
    log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Confirmed use', ops: used });
    assert.equal(store.nodes(['seed'])[0]!.accessCount, 101);
    assert.equal(store.nodes(['triggered'])[0]!.accessCount, 100);
    assert.ok(
      store.db.prepare("SELECT 1 FROM edges WHERE src='hidden' AND dst='seed' AND kind='co_activated'").get(),
    );
    await assert.rejects(
      () => activationEngine(store, { ...activationParameters, mood: 0.151 }),
      /coefficient_limit/,
    );
  } finally {
    db.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
