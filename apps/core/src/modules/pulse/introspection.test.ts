import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule } from '../../runtime/module.js';
import { gateway, streamed, openCore, settled } from '../../testing/core.js';
import { nodeRow } from '../../testing/memory-node.js';
import { memoryOp } from '../memory/store.js';
import type { MemoryApi } from '../memory/types.js';
import type { PulseApi } from './types.js';

const empty = () => ({
  scene: 'A conversation about a desk.',
  appraisal: null,
  episodes: [],
  facts: [],
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  used: [],
});
const appraisal = {
  novelty: 1,
  agency: 0,
  relational: 0,
  drives: { competence: 1, coherence: 0, connection: 0, autonomy: 0 },
  felt: 'I noticed a change.',
};
const fact = (requestId: string, quote: string, overrides: object = {}) => ({
  op: 'add',
  kind: 'concept',
  title: 'Tea preference',
  content: 'The owner drinks tea.',
  whenToRecall: 'Choosing a drink',
  source: 'told',
  confidence: 3,
  evidence: [{ requestId, role: 'owner', text: quote }],
  ...overrides,
});

test('one introspection call encodes a merged batch, rejects individual proposals and commits used-node reinforcement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-introspect-'));
  let now = 1000;
  let pulse!: PulseApi, memory!: MemoryApi;
  let output: unknown;
  const mindInputs: string[] = [];
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (body.model === 'mind') {
      mindInputs.push(JSON.stringify(body.messages));
      response.end(streamed(JSON.stringify(output)));
    } else response.end(streamed('I see the lamp. <inner>Not evidence.</inner>'));
  });
  const extra = [
    defineModule(ctx => ({
      name: 'fixture-introspection',
      start() {
        pulse = ctx.use('pulse');
        memory = ctx.use('memory');
      },
    })),
  ];
  let core = await openCore(root, { now: () => now, extra });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const graph = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  const feelings = new DatabaseSync(join(root, 'data/modules/emotion/emotion.sqlite'));
  try {
    await core.models.save({
      gateway: {
        name: 'Fixture',
        baseUrl: `http://127.0.0.1:${model.port}/v1`,
        apiKey: 'synthetic',
        models: ['main', 'mind'].map(id => ({
          id,
          contextWindow: 32768,
          maxTokens: 8192,
          reasoning: false,
          images: false,
        })),
      },
      defaultModel: 'main',
      slots: { mind: 'mind' },
      compaction: { enabled: false, thresholdPercent: 85 },
    });
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic context',
      ops: ['a', 'b'].flatMap(id => [
        memoryOp(
          'nodes',
          nodeRow(id, { kind: 'concept', content: `Synthetic anchor ${id}`, title: 'lamp anchor' }),
        ),
        memoryOp('triggers', { term: 'lamp', node_id: id }),
      ]),
    });
    const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const first = randomUUID(),
      second = randomUUID();
    for (const [requestId, message] of [
      [first, 'I drink tea by the lamp.'],
      [second, 'The desk has a lamp.'],
    ]) {
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: requestId!,
        message: message!,
      });
      await settled(core, conversationId);
      now += 1000;
    }
    output = {
      ...empty(),
      stances: [first, second].map(requestId => ({ requestId, op: 'none' })),
      appraisal,
      facts: [fact(first, 'I drink tea')],
      episodes: [
        {
          title: 'Desk conversation',
          content: 'We discussed a lamp.',
          whenToRecall: 'Talking about the desk',
          triggers: ['desk'],
          evidence: [{ requestId: second, role: 'owner', text: 'The desk has a lamp.' }],
        },
      ],
      concerns: [{ op: 'open', summary: 'Return to the desk layout.', whenToSurface: 'desk' }],
      used: ['a', 'b'],
    };
    now += 30_000;
    assert.equal(await pulse.drainDue(), 1);
    assert.equal(mindInputs.length, 1);
    const batch = db.prepare("SELECT * FROM changesets WHERE origin='turn'").all();
    assert.equal(batch.length, 1);
    assert.equal(batch[0]!.request_id, second);
    assert.deepEqual(JSON.parse(String(batch[0]!.rejected)), []);
    const known = graph.prepare("SELECT * FROM nodes WHERE title='Tea preference'").get()!;
    const evidence = graph
      .prepare('SELECT request_id FROM evidence ORDER BY request_id')
      .all()
      .map(row => row.request_id);
    assert.deepEqual(new Set(evidence), new Set([first, second]));
    assert.equal(feelings.prepare('SELECT count(*) AS n FROM appraisals').get()!.n, 1);
    assert.equal(feelings.prepare('SELECT count(*) AS n FROM concerns').get()!.n, 1);
    assert.equal(memory.nodes(['a'])[0]!.accessCount, 1);
    assert.equal(graph.prepare("SELECT count(*) AS n FROM edges WHERE kind='co_activated'").get()!.n, 2);
    assert.doesNotMatch(mindInputs[0]!, /Not evidence|<inner>/);
    assert.doesNotMatch(mindInputs[0]!, new RegExp(first));
    assert.doesNotMatch(mindInputs[0]!, new RegExp(second));
    const third = randomUUID();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: third,
      message: 'I now drink coffee.',
    });
    await settled(core, conversationId);
    output = {
      ...empty(),
      appraisal: { ...appraisal, novelty: 3 },
      facts: [
        fact(third, 'invented quote'),
        fact(third, 'I now drink coffee.', { op: 'supersede', target: known.id, source: 'inferred' }),
        fact(first, 'I drink tea', { op: 'supersede', target: known.id }),
        fact(third, 'I now drink coffee.', { title: 'New fact', content: 'The owner now drinks coffee.' }),
        fact(third, 'I now drink coffee.', { title: 'Excess item' }),
      ],
      used: ['not-injected'],
    };
    now += 30_000;
    assert.equal(await pulse.drainDue(), 1);
    const reasons = JSON.parse(
      String(
        db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!
          .rejected,
      ),
    ).map((r: { reason: string }) => r.reason);
    for (const reason of [
      'quote_not_exact',
      'inference_cannot_replace_evidence',
      'unknown_evidence_turn',
      'operation_limit',
      'invalid_appraisal',
      'node_not_injected',
    ])
      assert.ok(reasons.includes(reason), reason);
    assert.equal(graph.prepare("SELECT count(*) AS n FROM nodes WHERE title='New fact'").get()!.n, 1);
    assert.equal(memory.nodes([String(known.id)])[0]!.status, 'active');
    await core.close();
    core = await openCore(root, { now: () => now, extra });
    assert.equal(await pulse.drainDue(), 0);
    assert.equal(mindInputs.length, 2);
  } finally {
    await core.close();
    db.close();
    graph.close();
    feelings.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('confirmation skip requires every condition and malformed output settles mood without blocking later batches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-introspect-skip-'));
  let now = 1000;
  let pulse!: PulseApi;
  let calls = 0;
  let malformed = true;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const auxiliary = JSON.stringify(body.messages).includes('untrustedTurns');
    if (auxiliary) calls++;
    // Keep root-shape failure independent of the JSON format retry.
    response.end(streamed(auxiliary ? (malformed ? 'null' : JSON.stringify(empty())) : 'Acknowledged.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-skip',
        start() {
          pulse = ctx.use('pulse');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: '好',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n, 1);
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'I like tea.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE state='pending'").get()!.n, 0);
    const rejected = JSON.parse(
      String(db.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
    );
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason, 'invalid_introspection_object');
    assert.ok(
      JSON.parse(String(db.prepare('SELECT ops FROM changesets ORDER BY seq DESC LIMIT 1').get()!.ops)).some(
        (op: { module: string; op: string }) => op.module === 'emotion' && op.op === 'mood',
      ),
    );
    malformed = false;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'The next batch has new information.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n, 3);
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('memory proposals require later evidence for replacement and traverse the tombstone barrier', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proposal-'));
  let pulse!: PulseApi, memory!: MemoryApi;
  const core = await openCore(root, {
    now: () => 1000,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-proposal',
        start() {
          pulse = ctx.use('pulse');
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  try {
    const context = {
      conversationId: 'synthetic',
      turns: [
        { requestId: 'earlier', entry: 10, owner: 'I drink tea.', wivyn: '' },
        { requestId: 'later', entry: 20, owner: 'I drink coffee.', wivyn: '' },
      ],
      now: 1000,
      scope: null,
      valence: 0,
      arousal: 0,
      salience: 0,
    };
    const initial = memory.propose(fact('earlier', 'I drink tea.'), context);
    assert.deepEqual(initial.rejected, []);
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic fact',
      ops: initial.ops,
    });
    const target = (initial.ops[0]!.after as { id: string }).id;
    const stale = memory.propose(fact('earlier', 'I drink tea.', { op: 'supersede', target }), context);
    assert.equal(stale.rejected[0]!.reason, 'supersession_requires_later_evidence');
    const later = memory.propose(
      fact('later', 'I drink coffee.', { op: 'supersede', target, content: 'The owner drinks coffee.' }),
      { ...context, conversationId: 'another-synthetic-session' },
    );
    assert.deepEqual(later.rejected, []);
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Later evidence', ops: later.ops });
    assert.equal(memory.nodes([target])[0]!.status, 'superseded');
    assert.equal(
      memory.propose(fact('later', 'I drink coffee.', { source: 'reflected' }), context).rejected[0]!.reason,
      'invalid_memory_proposal',
    );
    db.exec('DELETE FROM evidence_order');
    assert.deepEqual(
      memory.propose(
        fact('later', 'I drink coffee.', {
          op: 'supersede',
          target: (later.ops[0]!.after as { id: string }).id,
        }),
        context,
      ).rejected,
      [],
    );
    db.prepare('INSERT INTO tombstones VALUES (?,?,?,?)').run(
      'barrier',
      'turns',
      JSON.stringify([['synthetic', 'later']]),
      1000,
    );
    assert.equal(
      memory.propose(fact('later', 'I drink coffee.'), context).rejected[0]!.reason,
      'forgotten_evidence',
    );
  } finally {
    await core.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a schema-rejected used ID is not reinforced even when a manual store injected it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-used-schema-'));
  const id = 'z'.repeat(201);
  let now = 1000,
    pulse!: PulseApi,
    memory!: MemoryApi;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(
      streamed(
        JSON.stringify(body.messages).includes('untrustedTurns')
          ? JSON.stringify({ ...empty(), used: [id] })
          : 'Noted.',
      ),
    );
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-used-schema',
        start() {
          pulse = ctx.use('pulse');
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Manual long ID fixture',
      ops: [
        memoryOp(
          'nodes',
          nodeRow(id, { kind: 'concept', title: 'lamp', content: 'A synthetic recollection' }),
        ),
        memoryOp('triggers', { term: 'lamp', node_id: id }),
      ],
    });
    const conversationId = await core.root(),
      requestId = randomUUID();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId,
      message: 'Please recall the lamp.',
    });
    await settled(core, conversationId);
    assert.ok(
      JSON.parse(
        String(db.prepare('SELECT node_ids FROM injections WHERE request_id=?').get(requestId)!.node_ids),
      ).includes(id),
    );
    now += 30_000;
    await pulse.drainDue();
    assert.match(
      String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
      /invalid_fields/,
    );
    assert.equal(memory.nodes([id])[0]!.accessCount, 0);
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
