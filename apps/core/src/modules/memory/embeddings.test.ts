import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemoryStore, memoryOp, memoryTables } from './store.js';
import { memoryEmbeddings } from './embeddings.js';
import { nodeRow } from '../../testing/memory-node.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from '../pulse/log.js';
import { rowParticipant } from '../../runtime/mind-rows.js';

test('derived vectors never alter truth digests or journal operations and follow node compensation/deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-derived-cues-'));
  const store = await openMemoryStore(join(root, 'memory'), () => 1000),
    journal = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const log = mindLog(
      journal,
      () => [store.participant],
      () => 1000,
    ),
    embeddings = await memoryEmbeddings(store);
  try {
    const created = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic node',
      ops: [memoryOp('nodes', nodeRow('node', { kind: 'concept' }))],
    });
    const digest = Buffer.from(store.participant.digest()),
      cue = embeddings.cues()[0]!;
    await embeddings.writeCueVectors(
      {
        model: 'fixture',
        values: [{ nodeId: cue.nodeId, textHash: cue.textHash, vector: [1, 0] }],
        now: 1000,
      },
      new AbortController().signal,
    );
    assert.deepEqual(Buffer.from(store.participant.digest()), digest);
    assert.equal(log.records().length, 1);
    assert.equal(
      log
        .records()
        .flatMap(record => record.ops)
        .some(op => op.op === 'cue_embeddings'),
      false,
    );
    const rejected = log.commit({
      origin: 'tool',
      kind: 'memory_remember',
      summary: 'New vector proposals are retired',
      ops: [
        {
          module: 'memory',
          op: 'cue_embeddings',
          id: '["node"]',
          before: null,
          after: {
            node_id: 'node',
            model: 'fixture',
            dims: 2,
            vector: [0, 0, 128, 63, 0, 0, 0, 0],
            text_hash: [],
          },
        },
      ],
    });
    assert.equal(rejected.rejected[0]!.reason, 'unknown_mind_operation');
    assert.deepEqual(log.revert(created.changesetId).skipped, []);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 0);
  } finally {
    await log.close();
    store.close();
    journal.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('historical vector journal operations are ignored during cold replay and compensation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-legacy-cues-'));
  let store = await openMemoryStore(join(root, 'memory'), () => 1000);
  const journal = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  try {
    const oldTables = {
      ...memoryTables,
      cue_embeddings: {
        keys: ['node_id'],
        columns: ['node_id', 'model', 'dims', 'vector', 'text_hash'],
        blobs: ['vector', 'text_hash'],
      },
    };
    store.close();
    const { DatabaseSync } = await import('node:sqlite');
    const old = new DatabaseSync(join(root, 'memory/memory.sqlite'));
    old.function('cjk_bigrams', _text => '');
    const participant = (await rowParticipant(old, 'memory', oldTables, () => 1000)).participant;
    const legacy = mindLog(
      journal,
      () => [participant],
      () => 1000,
    );
    const record = legacy.commit({
      origin: 'tool',
      kind: 'memory_remember',
      summary: 'Historical vectors',
      ops: [
        memoryOp('nodes', nodeRow('old', { kind: 'concept' })),
        {
          module: 'memory',
          op: 'cue_embeddings',
          id: '["old"]',
          before: null,
          after: {
            node_id: 'old',
            model: 'old-model',
            dims: 2,
            vector: [0, 0, 128, 63, 0, 0, 0, 0],
            text_hash: Array<number>(32).fill(0),
          },
        },
      ],
    });
    assert.deepEqual(record.rejected, []);
    await legacy.close();
    old.close();
    for (const suffix of ['', '-wal', '-shm'])
      await rm(join(root, 'memory/memory.sqlite') + suffix, { force: true });
    store = await openMemoryStore(join(root, 'memory'), () => 1000);
    const log = mindLog(
      journal,
      () => [store.participant],
      () => 1000,
    );
    log.replay();
    assert.equal(store.nodes(['old']).length, 1);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 0);
    assert.deepEqual(log.revert(record.changesetId).skipped, []);
    assert.equal(store.nodes(['old']).length, 0);
    await log.close();
  } finally {
    store.close();
    journal.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('contiguous vectors and suffix pruning preserve brute-force cosine threshold, top-eight neighbors and ties', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cosine-exact-'));
  const store = await openMemoryStore(root, () => 1000),
    embeddings = await memoryEmbeddings(store);
  const journal = await openMindStore(join(root, 'journal.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]),
    log = mindLog(
      journal,
      () => [store.participant],
      () => 1000,
    );
  try {
    const count = 96,
      dims = 257;
    let state = 183;
    const rng = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state / 4294967296) * 2 - 1;
    };
    log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic cosine fixture',
      ops: Array.from({ length: count }, (_, i) =>
        memoryOp('nodes', nodeRow(String(i).padStart(3, '0'), { kind: 'concept' })),
      ),
    });
    const vectors = Array.from({ length: count }, (_, i) =>
      Array.from({ length: dims }, (_, d) =>
        i < 12 ? (d === 0 ? 1 : 0) : d === 0 ? Math.sqrt(i % 3 === 0 ? 0.75 : 0.8) * Math.sqrt(dims) : rng(),
      ),
    );
    const values = embeddings
      .cues()
      .map((cue, i) => ({ nodeId: cue.nodeId, textHash: cue.textHash, vector: vectors[i]! }));
    await embeddings.writeCueVectors({ model: 'fixture', values, now: 1000 }, new AbortController().signal);
    const normalized = vectors.map(vector => {
      const bytes = Float32Array.from(vector),
        norm = Math.sqrt([...bytes].reduce((sum, value) => sum + value * value, 0));
      return Float32Array.from(bytes, value => value / norm);
    });
    const actual = new Map<string, string[]>();
    for await (const batch of embeddings.weaveBatches({
      model: 'fixture',
      nodeIds: null,
      after: null,
      now: 1000,
      signal: new AbortController().signal,
    }))
      actual.set(
        batch.cursor,
        batch.ops
          .filter(op => op.after !== null)
          .map(op => String((op.after as { dst: string }).dst))
          .sort(),
      );
    for (let i = 0; i < count; i++) {
      const expected = normalized
        .map((vector, j) => ({
          id: String(j).padStart(3, '0'),
          score: Math.max(
            -1,
            Math.min(
              1,
              vector.reduce((sum, value, d) => sum + value * normalized[i]![d]!, 0),
            ),
          ),
        }))
        .filter((value, j) => j !== i && value.score >= 0.75)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, 8)
        .map(value => value.id)
        .sort();
      assert.deepEqual(actual.get(String(i).padStart(3, '0')), expected);
    }
  } finally {
    await log.close();
    store.close();
    journal.close();
    await rm(root, { recursive: true, force: true });
  }
});
