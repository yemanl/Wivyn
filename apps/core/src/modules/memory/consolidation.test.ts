import { estimateTokens } from '../../runtime/mind-tokens.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { memoryOp } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { independentEpisodes } from '../../runtime/mind-episodes.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from '../pulse/consolidation.js';
import { promptConstants } from '../pulse/prompts.js';
const proposal = {
  op: 'add',
  kind: 'belief',
  title: 'Shared pattern',
  content: 'Derived only from synthetic episodes.',
  whenToRecall: 'Synthetic recurring pattern',
  confidence: 2,
  episodes: ['one', 'two'],
  triggers: [],
  links: [],
};
test('reflections preserve original turn evidence over five generations, require independent episodes and leave atomic rollback barriers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-reflection-'));
  let now = 1000,
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-reflection',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  try {
    const memory = ctx.use('memory'),
      pulse = ctx.use('pulse');
    const ops = ['one', 'two', 'three'].flatMap((id, i) => [
      memoryOp('nodes', nodeRow(id, { created_at: now + i, salience: 1 })),
      memoryOp('evidence', {
        node_id: id,
        conversation_id: `conversation-${i}`,
        request_id: `request-${i}`,
        role: 'owner',
        quote: `Quote ${i}`,
        start: 20,
        end: 27,
      }),
    ]);
    ops.push(memoryOp('nodes', nodeRow('fact', { kind: 'concept', source: 'told' })));
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Evidence fixture', ops });
    assert.equal(
      memory.reflect({ ...proposal, episodes: ['one'] }, ['one', 'two'], now).rejected[0]?.reason,
      'reflection_requires_independent_episodes',
    );
    assert.equal(
      memory.reflect({ ...proposal, op: 'supersede', target: 'fact' }, ['one', 'two'], now).rejected[0]
        ?.reason,
      'inference_cannot_replace_evidence',
    );
    let target: string | undefined,
      last = '';
    for (let generation = 1; generation <= 5; generation++) {
      const planned = memory.reflect(
        { ...proposal, ...(target ? { op: 'supersede', target } : {}) },
        ['one', 'two'],
        ++now,
      );
      assert.deepEqual(planned.rejected, []);
      const added = planned.ops.find(op => op.op === 'nodes' && op.before === null)!;
      target = String((added.after as { id: string }).id);
      assert.equal((added.after as { generation: number }).generation, generation);
      const result = await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Synthetic phase reflection',
        ops: planned.ops,
      });
      last = result.changesetId;
      assert.deepEqual(result.rejected, []);
      assert.deepEqual(
        db
          .prepare(
            'SELECT conversation_id,request_id,quote,start,end FROM evidence WHERE node_id=? ORDER BY conversation_id',
          )
          .all(target)
          .map(row => ({ ...row })),
        [
          {
            conversation_id: 'conversation-0',
            request_id: 'request-0',
            quote: 'Quote 0',
            start: 20,
            end: 27,
          },
          {
            conversation_id: 'conversation-1',
            request_id: 'request-1',
            quote: 'Quote 1',
            start: 20,
            end: 27,
          },
        ],
      );
    }
    await pulse.revert(last);
    assert.equal(db.prepare("SELECT count(*) AS n FROM tombstones WHERE scope='reflection'").get()!.n, 1);
    assert.equal(memory.reflect(proposal, ['one', 'two'], now).rejected[0]?.reason, 'reverted_reflection');
    assert.equal(
      memory.reflect({ ...proposal, episodes: ['one', 'two', 'three'] }, ['one', 'two', 'three'], now)
        .rejected.length,
      0,
    );
    assert.equal(memory.blocked([{ conversationId: 'conversation-0', requestId: 'request-0' }]), false);
    const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const inverse = JSON.parse(
      String(journal.prepare('SELECT ops FROM changesets WHERE reverts=?').get(last)!.ops),
    ) as { op: string }[];
    assert.ok(inverse.some(op => op.op === 'tombstones'));
    assert.ok(inverse.some(op => op.op === 'nodes'));
    journal.close();
    await pulse.forget({ nodeId: 'one' });
    assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE source='reflected'").get()!.n, 0);
  } finally {
    await core.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('sleep phase one has one bounded model input, hides prior reflected text and archives only in code', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-reflection-input-'));
  let now = 1000,
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-consolidation',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const ops = [];
    for (let i = 0; i < 45; i++)
      ops.push(
        memoryOp(
          'nodes',
          nodeRow(`episode-${i}`, { created_at: now, salience: 1, content: 'Synthetic episode '.repeat(90) }),
        ),
        memoryOp('evidence', {
          node_id: `episode-${i}`,
          conversation_id: `c-${i}`,
          request_id: `r-${i}`,
          role: 'owner',
          quote: 'Synthetic quote',
          start: 0,
          end: 15,
        }),
      );
    ops.push(
      memoryOp(
        'nodes',
        nodeRow('old-reflection', {
          kind: 'belief',
          source: 'reflected',
          content: 'PREVIOUS_BODY_MUST_BE_ABSENT',
        }),
      ),
      memoryOp('edges', {
        src: 'episode-0',
        dst: 'old-reflection',
        kind: 'relates_to',
        weight: 1,
        updated_at: now,
      }),
      memoryOp('nodes', nodeRow('unused-old', { kind: 'concept', created_at: now - 100 * 86400000 })),
    );
    await ctx.use('pulse').commit({ origin: 'owner', kind: 'owner_revise', summary: 'Replay fixture', ops });
    let calls = 0;
    ctx.use('models').complete = async request => {
      if (request.system !== promptConstants.consolidation) return '{}';
      calls++;
      assert.equal(request.slot, 'mind');
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      assert.ok(!request.input.includes('PREVIOUS_BODY_MUST_BE_ABSENT'));
      assert.ok(JSON.parse(request.input).episodes.length <= 40);
      return JSON.stringify({ reflections: [] });
    };
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.equal(calls, 1);
    assert.equal(ctx.use('memory').nodes(['unused-old'])[0]!.status, 'archived');
    assert.ok(promptConstants.consolidation);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('independence is deterministic, excludes inherited shared requests and requires a six-hour within-conversation gap', () => {
  const episode = (id: string, at: number, conversationId: string, requestId: string) => ({
    id,
    createdAt: at,
    rewound: false,
    turns: [{ conversationId, requestId }],
  });
  assert.equal(
    independentEpisodes([episode('a', 0, 'same', 'a'), episode('b', 21600000 - 1, 'same', 'b')]).length,
    1,
  );
  assert.equal(
    independentEpisodes([episode('a', 0, 'same', 'a'), episode('b', 21600000, 'same', 'b')]).length,
    2,
  );
  assert.equal(
    independentEpisodes([episode('a', 0, 'one', 'shared'), episode('b', 21600000, 'fork', 'shared')]).length,
    1,
  );
});

test('SIGKILL after compensation append recovers both reflection removal and its tombstone', async () => {
  const { spawn } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-reflection-crash-'));
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/reflection-crash.ts', root],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr.on('data', data => {
        errors += data;
      });
      child.on('error', reject);
      child.on('exit', (code, signal) =>
        signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
      );
    });
    const core = await openCore(root, {
      env: {},
      now: () => 1000,
      extra: [
        defineModule(ctx => ({
          name: 'fixture-recovery',
          async ready() {
            await ctx.use('pulse').whenReady();
          },
        })),
      ],
    });
    try {
      const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
      assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE source='reflected'").get()!.n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM tombstones WHERE scope='reflection'").get()!.n, 1);
      db.close();
    } finally {
      await core.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
