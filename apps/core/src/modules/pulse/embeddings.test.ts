import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ModelInput } from '@wivyn/protocol';
import { defineModule } from '../../runtime/module.js';
import { gateway, openCore } from '../../testing/core.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import type { MemoryApi } from '../memory/types.js';
import type { ModelsApi } from '../models/index.js';
import type { PulseApi } from './types.js';

test('cue embeddings are optional, weave top-eight edges offline, rebuild by fingerprint and replay binary rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cue-vectors-'));
  const requests: { model: string; input: string[] }[] = [];
  const server = await gateway((body, response) => {
    const request = body as unknown as { model: string; input: string[] };
    requests.push(request);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({ data: request.input.map((_text, index) => ({ index, embedding: [1, 0] })) }),
    );
  });
  let memory!: MemoryApi, pulse!: PulseApi, models!: ModelsApi;
  const extra = [
    defineModule(ctx => ({
      name: 'fixture-cues',
      start() {
        memory = ctx.use('memory');
        pulse = ctx.use('pulse');
        models = ctx.use('models');
      },
    })),
  ];
  let core = await openCore(root, { now: () => 1000, extra });
  const path = join(root, 'data/modules/memory/memory.sqlite');
  let db = new DatabaseSync(path);
  const configuration = (embedding?: string, key = 'synthetic'): ModelInput => ({
    gateway: {
      name: 'Fixture',
      api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: key,
      models: [{ id: 'chat', contextWindow: 32768, maxTokens: 4096, reasoning: false, images: false }],
    },
    defaultModel: 'chat',
    compaction: { enabled: false, thresholdPercent: 85 },
    ...(embedding ? { embedding: { modelId: embedding, dimensions: 2 } } : {}),
  });
  try {
    await core.models.save(configuration());
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic cue graph',
      ops: Array.from({ length: 12 }, (_, index) =>
        memoryOp(
          'nodes',
          nodeRow(`node-${index}`, {
            kind: 'concept',
            title: `Cue ${index}`,
            when_to_recall: `bookcue${index}`,
            content: 'BODY_MUST_NOT_BE_EMBEDDED',
          }),
        ),
      ),
    });
    await pulse.drainDue();
    assert.equal(requests.length, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM edges WHERE kind='similar_cue'").get()!.n, 0);
    await core.models.save(configuration('embed-one'));
    const fingerprint = models.embeddingModel()!.fingerprint;
    await pulse.drainDue();
    assert.equal(requests.length, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 12);
    const degrees = db
      .prepare("SELECT src,count(*) AS n FROM edges WHERE kind='similar_cue' GROUP BY src")
      .all();
    assert.equal(degrees.length, 12);
    assert.ok(degrees.every(row => row.n === 8));
    assert.ok(
      requests.every(request => request.input.every(text => !text.includes('BODY_MUST_NOT_BE_EMBEDDED'))),
    );
    const embed = models.embed;
    models.embed = async () => {
      throw new Error('activation_must_not_embed');
    };
    assert.ok(
      memory.activate({
        text: 'bookcue0',
        cwd: null,
        mood: { valence: 0, arousal: 0, dominance: 0 },
        concerns: [],
        exclude: new Set(),
        now: 1000,
      }).focus.length,
    );
    assert.equal(requests.length, 1);
    models.embed = embed;
    await pulse.drainDue();
    assert.equal(requests.length, 1);
    const before = db.prepare("SELECT * FROM nodes WHERE id='node-0'").get()!;
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Body-only change',
      ops: [memoryOp('nodes', { ...before, content: 'A body-only revision' } as never, before as never)],
    });
    await pulse.drainDue();
    assert.equal(requests.length, 1);
    const changed = db.prepare("SELECT * FROM nodes WHERE id='node-0'").get()!;
    const weave = memory.weaveBatches;
    let incremental: readonly string[] | null = null;
    memory.weaveBatches = async function* (input) {
      incremental = input.nodeIds;
      yield* weave(input);
    };
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Recall cue change',
      ops: [
        memoryOp('nodes', { ...changed, when_to_recall: 'A revised book cue' } as never, changed as never),
      ],
    });
    await pulse.drainDue();
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.input.length, 1);
    assert.deepEqual(incremental, ['node-0']);
    memory.weaveBatches = weave;
    const recalled = await memory.recall({ text: 'Semantically related but lexically absent' });
    assert.equal(recalled.length, 12);
    assert.equal(requests.length, 3);
    await core.models.save(configuration('embed-two'));
    assert.notEqual(models.embeddingModel()!.fingerprint, fingerprint);
    await pulse.drainDue();
    assert.equal(requests.length, 4);
    assert.equal(db.prepare('SELECT count(DISTINCT model) AS n FROM cue_embeddings').get()!.n, 1);
    assert.equal(
      String(db.prepare('SELECT model FROM cue_embeddings LIMIT 1').get()!.model),
      models.embeddingModel()!.fingerprint,
    );
    const modelTwo = models.embeddingModel()!.fingerprint;
    await core.models.save(configuration('embed-two', 'rotated-synthetic'));
    assert.equal(models.embeddingModel()!.fingerprint, modelTwo);
    await pulse.drainDue();
    assert.equal(requests.length, 4);
    await core.close();
    db.close();
    for (const suffix of ['', '-wal', '-shm']) await rm(path + suffix, { force: true });
    core = await openCore(root, { now: () => 1000, extra });
    await pulse.whenReady();
    db = new DatabaseSync(path);
    assert.equal(db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM edges WHERE kind='similar_cue'").get()!.n, 96);
    await pulse.drainDue();
    assert.equal(requests.length, 5);
    assert.equal(db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 12);
    await core.models.save(configuration());
    await pulse.drainDue();
    assert.equal(db.prepare('SELECT count(*) AS n FROM cue_embeddings').get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM edges WHERE kind='similar_cue'").get()!.n, 0);
    assert.equal(requests.length, 5);
  } finally {
    await core.close();
    db.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('weaving resumes its durable source cursor after SIGKILL and discards a switched model mid-rebuild', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-weave-restart-'));
  const { spawn } = await import('node:child_process');
  const server = await gateway((body, res) => {
    const input = (body as unknown as { input: string[] }).input;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) }));
  });
  let memory!: MemoryApi, pulse!: PulseApi;
  const starts: (string | null)[] = [];
  const extra = [
    defineModule(ctx => ({
      name: 'fixture-weave-restart',
      start() {
        memory = ctx.use('memory');
        pulse = ctx.use('pulse');
        const original = memory.weaveBatches;
        memory.weaveBatches = async function* (input) {
          starts.push(input.after);
          yield* original(input);
        };
      },
    })),
  ];
  const configuration = (model: string): ModelInput => ({
    gateway: {
      name: 'Fixture',
      api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: 'synthetic',
      models: [{ id: 'chat', contextWindow: 8192, maxTokens: 1024, reasoning: false, images: false }],
    },
    defaultModel: 'chat',
    compaction: { enabled: false, thresholdPercent: 85 },
    embedding: { modelId: model, dimensions: 2 },
  });
  let core = await openCore(root, { now: () => 1000, extra });
  const graph = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Crash fixture nodes',
      ops: Array.from({ length: 12 }, (_, i) =>
        memoryOp('nodes', nodeRow(`node-${String(i).padStart(2, '0')}`, { kind: 'concept' })),
      ),
    });
    await core.models.save(configuration('first'));
    await core.close();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/mind-weave-crash.ts', root],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr.on('data', data => (errors += data));
      child.on('error', reject);
      child.on('exit', (code, signal) =>
        signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
      );
    });
    const progress = JSON.parse(
      String(
        journal.prepare("SELECT checkpoint FROM jobs WHERE kind='embed' ORDER BY rowid DESC LIMIT 1").get()!
          .checkpoint,
      ),
    );
    assert.equal(progress.cursor, 'node-02');
    assert.equal(graph.prepare("SELECT count(*) AS n FROM edges WHERE kind='similar_cue'").get()!.n, 24);
    core = await openCore(root, { now: () => 1000, extra });
    await pulse.drainDue();
    assert.equal(starts.at(-1), 'node-02');
    const expected = graph
      .prepare("SELECT src,dst,weight FROM edges WHERE kind='similar_cue' ORDER BY src,dst")
      .all();
    assert.equal(expected.length, 96);
    const original = memory.weaveBatches;
    let switched = false;
    memory.weaveBatches = async function* (input) {
      for await (const batch of original(input)) {
        yield batch;
        if (!switched) {
          switched = true;
          await core.models.save(configuration('third'));
        }
      }
    };
    await core.models.save(configuration('second'));
    await pulse.drainDue();
    assert.equal(switched, true);
    await pulse.drainDue();
    assert.equal(graph.prepare('SELECT count(DISTINCT model) AS n FROM cue_embeddings').get()!.n, 1);
    assert.deepEqual(
      graph.prepare("SELECT src,dst,weight FROM edges WHERE kind='similar_cue' ORDER BY src,dst").all(),
      expected,
    );
    const ids = graph.prepare('SELECT DISTINCT model FROM cue_embeddings').all();
    assert.equal(ids.length, 1);
  } finally {
    await core.close();
    graph.close();
    journal.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
