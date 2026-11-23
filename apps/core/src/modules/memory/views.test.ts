import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('memory and emotion protocol methods page pure views and journal owner actions without raw affect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-views-'));
  const now = new Date(2026, 10, 20, 12).getTime();
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-mind-views',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversation = await core.root(),
      pulse = ctx.use('pulse');
    const ops = [
      memoryOp(
        'nodes',
        nodeRow('anchor', {
          kind: 'concept',
          title: 'Coffee 咖啡 concept',
          scope: '/synthetic',
          created_at: now,
        }),
      ),
    ];
    const missing = randomUUID();
    for (let i = 0; i < 120; i++) {
      const id = `node-${String(i).padStart(3, '0')}`;
      ops.push(
        memoryOp('nodes', nodeRow(id, { kind: 'concept', scope: '/synthetic', created_at: now })),
        memoryOp('edges', { src: 'anchor', dst: id, kind: 'relates_to', weight: 0.5, updated_at: now }),
        memoryOp('edges', { src: id, dst: 'anchor', kind: 'evokes', weight: 0.5, updated_at: now }),
        memoryOp('evidence', {
          node_id: 'anchor',
          conversation_id: i === 0 ? missing : conversation,
          request_id: randomUUID(),
          role: 'owner',
          quote: 'An exact synthetic quote.',
          start: 0,
          end: 25,
        }),
      );
    }
    ops.push(memoryOp('nodes', nodeRow('episode', { created_at: now })));
    ops.push(
      ...Array.from({ length: 120 }, (_, i) =>
        ctx
          .use('emotion')
          .concern(
            {
              id: `concern-${String(i).padStart(3, '0')}`,
              status: 'open',
              summary: 'A synthetic unfinished concern',
            },
            now,
          ),
      ),
    );
    ops.push(
      ...ctx
        .use('emotion')
        .appraise(
          {
            turn: { conversationId: conversation, requestId: randomUUID() },
            from: { valence: 0.4, arousal: 0, dominance: 0, felt: null, at: now },
            novelty: 1,
            agency: 0,
            relational: 0,
            drives: { competence: 1, coherence: 0, connection: 0, autonomy: 0 },
            felt: 'I noticed the synthetic result.',
          },
          now,
        ),
    );
    assert.deepEqual(
      (await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Protocol fixtures', ops }))
        .rejected,
      [],
    );
    const before = Number(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n);
    const first = await core.memory.nodes({ kind: 'concept', scope: '/synthetic' });
    assert.equal(first.nodes.length, 100);
    assert.ok(first.next);
    const second = await core.memory.nodes({ kind: 'concept', scope: '/synthetic', cursor: first.next! });
    assert.equal(second.nodes.length, 21);
    assert.equal(second.next, null);
    assert.equal(new Set([...first.nodes, ...second.nodes].map(node => node.id)).size, 121);
    await assert.rejects(core.memory.nodes({ kind: 'episode', cursor: first.next! }), /invalid_cursor/);
    assert.ok((await core.memory.nodes({ query: '咖啡' })).nodes.some(node => node.id === 'anchor'));
    let edgeCursor: string | undefined,
      evidenceCursor: string | undefined,
      edges = 0,
      evidence = 0,
      unavailable = 0;
    do {
      const detail = await core.memory.node({
        id: 'anchor',
        ...(edgeCursor ? { edgesCursor: edgeCursor } : {}),
      });
      edges += detail.edges.length;
      assert.ok(
        detail.edges.every(
          edge =>
            edge.other.id === (edge.from === 'anchor' ? edge.to : edge.from) && edge.other.title.length > 0,
        ),
        'each edge names the node at its far end',
      );
      assert.doesNotMatch(JSON.stringify(detail), /"(?:valence|arousal|salience|confidence|weight)"/);
      edgeCursor = detail.nextEdges ?? undefined;
    } while (edgeCursor);
    do {
      const detail = await core.memory.node({ id: 'anchor', ...(evidenceCursor ? { evidenceCursor } : {}) });
      evidence += detail.evidence.length;
      unavailable += detail.evidence.filter(row => !row.available).length;
      evidenceCursor = detail.nextEvidence ?? undefined;
    } while (evidenceCursor);
    assert.equal(edges, 240);
    assert.equal(evidence, 120);
    assert.equal(unavailable, 1);
    const concerns = await core.emotion.concerns({});
    assert.equal(concerns.concerns.length, 100);
    assert.equal((await core.emotion.concerns({ cursor: concerns.next! })).concerns.length, 20);
    const thread = await core.emotion.thread({ days: 3 });
    assert.equal(thread.days.length, 3);
    assert.equal(thread.days.at(-1)!.tone, 'bright');
    assert.deepEqual(thread.days.at(-1)!.felt, ['I noticed the synthetic result.']);
    assert.doesNotMatch(
      JSON.stringify({ concerns, thread }),
      /"(?:valence|arousal|dominance|intensity|trust|ease|resonance)"/,
    );
    assert.equal(
      Number(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n),
      before,
      'read methods cannot create mind changesets',
    );
    const revised = await core.memory.revise({
      id: 'anchor',
      content: 'The owner explicitly revised this concept.',
    });
    assert.equal(
      (await core.memory.node({ id: revised.nodeId })).node.content,
      'The owner explicitly revised this concept.',
    );
    assert.equal((await core.memory.node({ id: 'anchor' })).node.supersededBy, revised.nodeId);
    await assert.rejects(
      core.memory.revise({ id: 'episode', content: 'Cannot change an episode.' }),
      /episode_immutable/,
    );
    const released = await core.emotion.release({ id: 'concern-000' });
    assert.ok(!(await core.emotion.concerns({})).concerns.some(row => row.id === 'concern-000'));
    const forgotten = await core.memory.forget({ id: 'anchor' });
    await assert.rejects(core.memory.node({ id: 'anchor' }), /unknown_node/);
    for (const result of [revised, released, forgotten])
      assert.equal(
        db.prepare('SELECT origin FROM changesets WHERE id=?').get(result.changesetId)!.origin,
        'owner',
      );
    assert.ok(core.events.some(event => event.module === 'memory' && event.event === 'changed'));
    assert.ok(core.events.some(event => event.module === 'emotion' && event.event === 'changed'));
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
