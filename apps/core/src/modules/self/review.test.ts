import { typedFactOps } from '../../testing/memory-node.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { localDay } from '../../runtime/local-day.js';
import type { EpisodeBasis } from '../../runtime/mind-episodes.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';

const ep = (id: string, createdAt: number): EpisodeBasis => ({
  id,
  createdAt,
  rewound: false,
  turns: [{ conversationId: `c-${id}`, requestId: `r-${id}` }],
});

async function reviewFixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-gaps-'));
  let now = new Date(2026, 10, 20, 12).getTime();
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-review-gaps',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  return {
    ctx,
    db,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    async close() {
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('review counts evidence and verdicts in code, schedules next-day ground and forgets episodes cleanly', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const f = await reviewFixture();
  try {
    const self = f.ctx.use('self');
    const pulse = f.ctx.use('pulse');
    const candidates = [{ id: 'a', statement: 'A synthetic candidate', support: ['a'], related: [] }];
    const episodes = ['a', 'b', 'c'].map((id, i) => ep(id, f.now - i * 86400000));
    const disposition = {
      candidate: 'a',
      kind: 'value',
      statement: 'A supported synthetic preference.',
      episodes: ['a', 'b', 'c'],
    };
    const unjudged = self.reviewPlan({ dispositions: [disposition] }, { now: f.now, candidates, episodes });
    assert.equal(unjudged.rejected[0]!.reason, 'counterexample_verdict_required');

    const oneDay = self.reviewPlan(
      {
        verdicts: [
          { candidate: 'a', decision: 'keep', supportingEpisodes: ['a', 'b', 'c'], opposingEpisodes: [] },
        ],
        dispositions: [{ ...disposition, episodes: ['a'] }],
      },
      { now: f.now, candidates, episodes },
    );
    assert.equal((oneDay.ops[0]!.after as { status: string }).status, 'candidate');

    const full = self.reviewPlan(
      {
        verdicts: [
          { candidate: 'a', decision: 'keep', supportingEpisodes: ['a', 'b', 'c'], opposingEpisodes: [] },
        ],
        dispositions: [disposition],
        autobiography: [{ candidate: 'a', text: 'One supported autobiographical entry.', episodes: ['a'] }],
        relationshipEvents: [
          {
            candidate: 'a',
            kind: 'disclosure',
            text: 'A supported relational event.',
            episodes: ['a'],
            impact: { trust: 2, ease: -1, resonance: 0 },
          },
        ],
        narrative: 'Synthetic learned narrative.',
        relationshipSummary: 'Synthetic learned relationship.',
        summaryEpisodes: ['a', 'b', 'c'],
      },
      { now: f.now, candidates, episodes },
    );
    assert.deepEqual(full.rejected, []);
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Seed fact a', ops: typedFactOps('a', { created_at: f.now, evidence: { conversationId: 'c-a', requestId: 'r-a', quote: 'Synthetic quote a' } }) });
    await pulse.commit({ origin: 'sleep', kind: 'sleep_reflect', summary: 'Self review commit', ops: full.ops });

    assert.equal(f.db.prepare('SELECT status FROM dispositions').get()!.status, 'held');
    assert.equal(self.ground(f.now).narrative, '');
    const relationship = f.db.prepare('SELECT * FROM relationship ORDER BY id DESC LIMIT 1').get()!;
    assert.equal(relationship.trust, 0.02);
    assert.equal(relationship.ease, -0.01);
    assert.equal(relationship.resonance, 0);

    f.advance(localDay(f.now).nextStart - f.now);
    assert.equal(self.ground(f.now).narrative, 'Synthetic learned narrative.');

    const forgetOps = self.forgetEpisodes(['a'], episodes.slice(1), f.now);
    const forgotten = await pulse.commit({
      origin: 'owner',
      kind: 'forget',
      summary: 'Forget episode a from self',
      ops: [...f.ctx.use('memory').forgetting({ turns: [{ conversationId: 'c-a', requestId: 'r-a' }] }, f.now).ops, ...forgetOps],
    });
    assert.deepEqual(forgotten.rejected, []);
    assert.equal(self.ground(f.now).narrative, '');
    assert.equal(self.ground(f.now).relationship, '');
    assert.equal(f.db.prepare('SELECT status FROM dispositions').get()!.status, 'candidate');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM autobiography').get()!.n, 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n, 0);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM ground_basis WHERE episode_id='a'").get()!.n, 0);
  } finally {
    await f.close();
  }
});

test('30 repeated relationship events change metrics once; invalid summary leaves the complete group untouched', async () => {
  const f = await reviewFixture();
  try {
    await f.ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Persistent review candidate',
      ops: [
        {
          module: 'self',
          op: 'dispositions',
          id: '["review-source"]',
          before: null,
          after: {
            id: 'review-source',
            kind: 'value',
            statement: 'Synthetic source candidate',
            strength: 0.2,
            status: 'candidate',
            support: '["source"]',
            counter: '[]',
            first_seen: f.now,
            updated_at: f.now,
            last_evidence_at: f.now,
          },
        },
      ],
    });
    const self = f.ctx.use('self');
    const context = () => ({
      now: f.now,
      candidates: [{ id: 'review-source', statement: 'Synthetic', support: ['source'], related: [] }],
      episodes: [ep('source', f.now)],
    });
    const output = {
      verdicts: [
        {
          candidate: 'review-source',
          decision: 'keep',
          supportingEpisodes: ['source'],
          opposingEpisodes: [],
        },
      ],
      autobiography: [{ candidate: 'review-source', text: 'Synthetic autobiography', episodes: ['source'] }],
      relationshipEvents: [
        {
          candidate: 'review-source',
          kind: 'shared_win',
          text: 'Synthetic shared win',
          episodes: ['source'],
          impact: { trust: 2, ease: 2, resonance: 2 },
        },
      ],
      narrative: 'Synthetic narrative.',
      relationshipSummary: 'Synthetic relationship.',
      summaryEpisodes: ['source'],
    };
    for (let i = 0; i < 30; i++) {
      const plan = self.reviewPlan(output, context());
      if (i === 0) assert.deepEqual(plan.rejected, []);
      await f.ctx.use('pulse').commit({
        origin: 'sleep',
        kind: 'sleep_reflect',
        summary: `Repeat ${i}`,
        ops: plan.ops,
      });
    }
    const rel = f.db.prepare('SELECT trust,ease,resonance FROM relationship ORDER BY id DESC LIMIT 1').get()!;
    assert.equal(rel.trust, 0.02);
    assert.equal(rel.ease, 0.02);
    assert.equal(rel.resonance, 0.02);

    const invalid = self.reviewPlan(
      {
        verdicts: [
          {
            candidate: 'review-source',
            decision: 'keep',
            supportingEpisodes: ['source'],
            opposingEpisodes: [],
          },
        ],
        relationshipEvents: [
          {
            candidate: 'review-source',
            kind: 'friction',
            text: 'Missing summary event',
            episodes: ['source'],
            impact: { trust: -2, ease: -2, resonance: -2 },
          },
        ],
        relationshipSummary: '',
        summaryEpisodes: [],
      },
      context(),
    );
    assert.ok(invalid.rejected.length > 0);
    assert.equal(invalid.ops.some(op => op.op === 'relationship_events'), false);
  } finally {
    await f.close();
  }
});

test('30 nights without new episodes or blank summaries make zero model requests', async () => {
  const f = await reviewFixture();
  try {
    let calls = 0;
    f.ctx.use('models').complete = async () => {
      calls++;
      return '{"concerns":[],"curiosity":null,"presence":null}';
    };
    for (let night = 0; night < 30; night++) {
      f.advance(86400000);
      await f.ctx.use('pulse').drainDue();
    }
    assert.equal(calls, 0);
  } finally {
    await f.close();
  }
});

test('commit-time summary rejection also rejects relationship events and impacts', async () => {
  const f = await reviewFixture();
  try {
    const plan = f.ctx.use('self').reviewPlan(
      {
        verdicts: [{ candidate: 'c1', decision: 'keep', supportingEpisodes: ['e1'], opposingEpisodes: [] }],
        relationshipEvents: [
          {
            candidate: 'c1',
            kind: 'lore',
            text: 'A shared joke.',
            episodes: ['e1'],
            impact: { trust: 1, ease: 1, resonance: 1 },
          },
        ],
        relationshipSummary: 'We share a joke.',
        summaryEpisodes: ['e1'],
      },
      {
        now: f.now,
        candidates: [{ id: 'c1', statement: 's', support: ['e1'], related: [] }],
        episodes: [ep('e1', f.now)],
      },
    );
    assert.deepEqual(plan.rejected, []);
    const stripped = plan.ops.map(op => op.op === 'relationship' && op.after ? { ...op, after: { ...(op.after as Record<string, unknown>), live_from: f.now } } : op);
    const committed = await f.ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      summary: 'Strip ground_basis to force atomic group rejection',
      ops: stripped,
    });
    assert.ok(committed.rejected.length > 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n, 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship').get()!.n, 1);
  } finally {
    await f.close();
  }
});
