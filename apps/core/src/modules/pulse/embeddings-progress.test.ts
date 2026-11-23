import { LOG_SCHEMA, KIND_SCHEMA } from './log.js';
import { REWIND_SCHEMA } from './rewind.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cueJobs, CUE_JOB_INDEX_SCHEMA } from './embeddings.js';
import { mindQueue, QUEUE_SCHEMA } from './queue.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { Op } from '../../runtime/mind.js';

type Vector = { model: string; textHash: string; vector: readonly number[] };
type Item = { nodeId: string; text: string; textHash: string; embedded: Vector | null };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cue-progress-')),
    db = new DatabaseSync(join(root, 'pulse.sqlite'));
  db.exec(LOG_SCHEMA + KIND_SCHEMA + QUEUE_SCHEMA + CUE_JOB_INDEX_SCHEMA + REWIND_SCHEMA);
  const items = new Map<string, Item>(
    Array.from({ length: 12 }, (_, i) => {
      const id = `node-${String(i).padStart(2, '0')}`;
      return [id, { nodeId: id, text: id, textHash: id, embedded: null }];
    }),
  );
  const graph = new Map<string, string[]>();
  let model = 'model-a',
    interrupt = false,
    interrupted = false,
    interruptCleanup = false;
  const op = (kind: string, id: string, after: Op['after']): Op => ({
    module: 'memory',
    op: kind,
    id: JSON.stringify([id]),
    before: null,
    after,
  });
  const memory = {
    cues: () => [...items.values()],
    hasCueData: () => graph.size > 0 || [...items.values()].some(i => i.embedded),
    clearCueEdges: (limit: number) =>
      [
        ...[...graph].flatMap(([src, neighbors]) =>
          neighbors.map(dst => op('clear-edge', src + '>' + dst, null)),
        ),
      ].slice(0, limit),
    clearCueVectors: (current: string | null, limit: number) => {
      const rows = [...items.values()]
        .filter(i => i.embedded && i.embedded.model !== current)
        .slice(0, limit);
      for (const item of rows) item.embedded = null;
      return rows.length;
    },
    writeCueVectors: async ({
      model,
      values,
    }: {
      model: string;
      values: readonly { nodeId: string; textHash: string; vector: readonly number[] }[];
    }) => {
      for (const value of values)
        items.get(value.nodeId)!.embedded = { model, textHash: value.textHash, vector: [...value.vector] };
      return values.length;
    },
    async *weaveBatches({ nodeIds, after }: { nodeIds: readonly string[] | null; after: string | null }) {
      for (const id of nodeIds ?? [...items.keys()]) {
        if (after !== null && id <= after) continue;
        const source = items.get(id)!.embedded!;
        const neighbors = [...items.values()]
          .filter(i => i.nodeId !== id && i.embedded?.vector[0] === source.vector[0])
          .map(i => i.nodeId)
          .sort()
          .slice(0, 8);
        yield { ops: [op('neighbors', id, { neighbors })], cursor: id };
        if (interrupt && !interrupted && nodeIds?.length === 3) {
          interrupted = true;
          model = 'model-b';
        }
      }
    },
  };
  const models = {
    onChange: () => {},
    embeddingModel: () => ({ fingerprint: model }),
    embed: async (texts: readonly string[]) =>
      texts.map(text => (text.startsWith('changed') ? [0, 1] : [1, 0])),
  };
  const conversations = {
    workspaces: async () => [],
    settledRuns: async () => [],
    onWorking: () => () => {},
  };
  const services = { models, memory, conversations };
  const ctx = {
    now: () => 1000,
    has: (name: string) => name in services,
    use: (name: keyof typeof services) => services[name],
    contributions: () => [],
  } as unknown as ModuleContext;
  const log = {
    commit({ ops }: { ops: readonly Op[] }) {
      for (const operation of ops) {
        const id = JSON.parse(operation.id)[0] as string;
        if (operation.op === 'vector') items.get(id)!.embedded = operation.after as Vector;
        else if (operation.op === 'clear-vector') items.get(id)!.embedded = null;
        else if (operation.op === 'clear-edge') {
          const [src, dst] = id.split('>') as [string, string];
          const remaining = graph.get(src)!.filter(other => other !== dst);
          if (remaining.length) graph.set(src, remaining);
          else graph.delete(src);
        } else graph.set(id, [...(operation.after as { neighbors: string[] }).neighbors]);
      }
      if (interruptCleanup && ops.some(operation => operation.op === 'clear-edge')) {
        interruptCleanup = false;
        model = 'model-a';
      }
    },
  } as unknown as Parameters<typeof cueJobs>[2];
  const cues = cueJobs(db, ctx, log),
    queue = mindQueue(db, ctx, [cues.handler], cues.scan);
  await queue.start();
  const latest = () =>
    String(
      db.prepare("SELECT checkpoint FROM jobs WHERE kind='embed' ORDER BY rowid DESC LIMIT 1").get()!
        .checkpoint,
    );
  const change = (ids: readonly string[]) => {
    for (const id of ids) {
      const item = items.get(id)!;
      item.text = 'changed ' + id;
      item.textHash = item.text;
    }
  };
  return {
    db,
    queue,
    latest,
    change,
    graph,
    edgeCount: () => [...graph.values()].reduce((sum, ids) => sum + ids.length, 0),
    interrupt() {
      interrupt = true;
    },
    restore() {
      model = 'model-a';
    },
    interrupted: () => interrupted,
    interruptCleanup() {
      interruptCleanup = true;
      model = 'model-b';
    },
    async close() {
      await queue.stop();
      db.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('full rebuild checkpoints stay smaller than a one-node incremental checkpoint', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture();
  try {
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 96);
    const full = Buffer.byteLength(f.latest());
    f.change(['node-00']);
    await f.queue.drainDue();
    const incremental = Buffer.byteLength(f.latest());
    assert.ok(
      full <= incremental,
      `Full checkpoint ${full} bytes exceeded one-node checkpoint ${incremental} bytes`,
    );
  } finally {
    await f.close();
  }
});

test('a prior completed model cannot hide a newer interrupted incremental task when that model returns', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture();
  try {
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 96);
    f.change(['node-00', 'node-01', 'node-02']);
    f.interrupt();
    await f.queue.drainDue();
    assert.ok(f.interrupted());
    assert.equal(f.edgeCount(), 90);
    f.restore();
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 78);
    for (const id of ['node-00', 'node-01', 'node-02'])
      assert.deepEqual(
        f.graph.get(id),
        ['node-00', 'node-01', 'node-02'].filter(other => other !== id),
      );
    assert.equal(JSON.parse(f.latest()).complete, true);
  } finally {
    await f.close();
  }
});

test('switching back after another model partially clears the shared graph invalidates the old completion', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await fixture();
  try {
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 96);
    f.interruptCleanup();
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 80);
    await f.queue.drainDue();
    assert.equal(f.edgeCount(), 96);
    assert.equal(JSON.parse(f.latest()).model, 'model-a');
    assert.equal(JSON.parse(f.latest()).complete, true);
  } finally {
    await f.close();
  }
});
