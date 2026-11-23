import { estimateTokens } from '../../runtime/mind-tokens.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { localDay } from '../../runtime/local-day.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from '../pulse/consolidation.js';
import { promptConstants } from '../pulse/prompts.js';

test('review counts evidence and verdicts in code, rebuilds next-day ground and forgets across both participants atomically', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-self-review-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-review',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  try {
    const memory = ctx.use('memory'),
      self = ctx.use('self'),
      pulse = ctx.use('pulse');
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Source episodes',
      ops: ['a', 'b', 'c'].flatMap((id, i) => [
        memoryOp('nodes', nodeRow(id, { created_at: now - i * 86400000, salience: 1 })),
        memoryOp('evidence', {
          node_id: id,
          conversation_id: `c-${i}`,
          request_id: `r-${i}`,
          role: 'owner',
          quote: `Quote ${i}`,
          start: 0,
          end: 7,
        }),
      ]),
    });
    const candidates = [{ id: 'a', statement: 'A synthetic candidate', support: ['a'], related: [] }],
      episodes = memory.episodeBasis(['a', 'b', 'c']);
    const disposition = {
      candidate: 'a',
      kind: 'value',
      statement: 'A supported synthetic preference.',
      episodes: ['a', 'b', 'c'],
    };
    const unjudged = self.reviewPlan({ dispositions: [disposition] }, { now, candidates, episodes });
    assert.equal(unjudged.rejected[0]!.reason, 'counterexample_verdict_required');
    const judged = (sources: string[], basis = episodes) =>
      self.reviewPlan(
        {
          verdicts: [
            { candidate: 'a', decision: 'keep', supportingEpisodes: ['a', 'b', 'c'], opposingEpisodes: [] },
          ],
          dispositions: [{ ...disposition, episodes: sources }],
        },
        { now, candidates, episodes: basis },
      );
    assert.equal((judged(['a']).ops[0]!.after as { status: string }).status, 'candidate');
    assert.equal(
      (
        judged(
          ['a', 'b', 'c'],
          episodes.map(episode => ({ ...episode, rewound: true })),
        ).ops[0]!.after as { status: string }
      ).status,
      'candidate',
    );
    assert.equal((judged(['a', 'b', 'c']).ops[0]!.after as { status: string }).status, 'held');
    const calls: string[] = [];
    ctx.use('models').complete = async request => {
      calls.push(request.system);
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      const input = JSON.parse(request.input);
      assert.ok(
        input.candidates.every((candidate: { related: unknown }) => Array.isArray(candidate.related)),
      );
      assert.equal(Object.hasOwn(input.state, 'narrative'), false);
      assert.equal(Object.hasOwn(input.state.relationship, 'summary'), false);
      return JSON.stringify({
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
      });
    };
    now += 1200000;
    await pulse.drainDue();
    assert.equal(calls.length, 2);
    assert.equal(db.prepare('SELECT status FROM dispositions').get()!.status, 'held');
    assert.equal(self.ground(now).narrative, '');
    const relationship = db.prepare('SELECT * FROM relationship ORDER BY id DESC LIMIT 1').get()!;
    assert.equal(relationship.trust, 0.02);
    assert.equal(relationship.ease, -0.01);
    assert.equal(relationship.resonance, 0);
    now = localDay(now).nextStart;
    assert.equal(self.ground(now).narrative, 'Synthetic learned narrative.');
    const forgotten = await pulse.forget({ nodeId: 'a' });
    assert.deepEqual(forgotten.rejected, []);
    assert.equal(self.ground(now).narrative, '');
    assert.equal(self.ground(now).relationship, '');
    assert.equal(db.prepare('SELECT status FROM dispositions').get()!.status, 'candidate');
    assert.equal(db.prepare('SELECT count(*) AS n FROM autobiography').get()!.n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM ground_basis WHERE episode_id='a'").get()!.n, 0);
    const dispositionRow = db.prepare('SELECT * FROM dispositions').get()!;
    assert.ok(!(JSON.parse(String(dispositionRow.support)) as string[]).includes('a'));
    assert.ok(!(JSON.parse(String(dispositionRow.counter)) as string[]).includes('a'));
    const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const ops = JSON.parse(
      String(journal.prepare('SELECT ops FROM changesets WHERE id=?').get(forgotten.changesetId)!.ops),
    ) as { module: string }[];
    assert.ok(ops.some(op => op.module === 'memory'));
    assert.ok(ops.some(op => op.module === 'self'));
    journal.close();
    const immediate = self
      .reviewPlan(
        { narrative: 'Cannot use normal path', relationshipSummary: '', summaryEpisodes: ['b'] },
        { now, candidates, episodes },
      )
      .ops.find(op => op.op === 'narrative');
    if (immediate)
      assert.equal((immediate.after as { live_from: number }).live_from, localDay(now).nextStart);
    now += 1200000;
    await pulse.drainDue();
    assert.equal(calls.length, 4, 'forgotten blank summaries re-enable both model phases');
  } finally {
    await core.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function reviewFixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-gaps-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: ModuleContext;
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
  const addEpisode = async (id: string) =>
    ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic new episode',
        ops: [
          memoryOp('nodes', nodeRow(id, { created_at: now, salience: 1 })),
          memoryOp('evidence', {
            node_id: id,
            conversation_id: id,
            request_id: id,
            role: 'owner',
            quote: 'Synthetic quote',
            start: 0,
            end: 15,
          }),
        ],
      });
  return {
    ctx,
    db,
    addEpisode,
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

test('64 dispositions and 24 beliefs leave room for new episodes; verdicts persist without proposals', async () => {
  const f = await reviewFixture();
  try {
    const dispositions = Array.from({ length: 64 }, (_, i) => ({
      id: `a-d-${String(i).padStart(2, '0')}`,
      kind: 'value',
      statement: 'Synthetic prior preference',
      strength: 0.8,
      status: 'held',
      support: '[]',
      counter: '[]',
      first_seen: f.now,
      updated_at: f.now,
      last_evidence_at: f.now,
    }));
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Full existing candidates',
        ops: [
          ...dispositions.map(row => ({
            module: 'self' as const,
            op: 'dispositions',
            id: JSON.stringify([row.id]),
            before: null,
            after: row,
          })),
          ...Array.from({ length: 24 }, (_, i) =>
            memoryOp(
              'nodes',
              nodeRow(`belief-${i}`, { kind: 'belief', source: 'inferred', created_at: f.now }),
            ),
          ),
        ],
      });
    let calls = 0;
    f.ctx.use('models').complete = async request => {
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      calls++;
      const input = JSON.parse(request.input);
      assert.ok(input.candidates.length <= 24);
      const fresh = input.candidates.find((c: { id: string; support: string[] }) => c.support.includes(c.id));
      assert.ok(fresh);
      const retiredAlias = input.state.dispositions[0]?.id,
        weakenedAlias = input.state.dispositions[1]?.id;
      if (calls > 1)
        assert.equal(
          f.db.prepare("SELECT status FROM dispositions WHERE id='a-d-00'").get()!.status,
          'retired',
        );
      return JSON.stringify({
        verdicts: [
          { candidate: fresh.id, decision: 'keep', supportingEpisodes: [fresh.id], opposingEpisodes: [] },
          ...input.candidates
            .filter((c: { id: string }) => c.id === retiredAlias || c.id === weakenedAlias)
            .map((c: { id: string }) => ({
              candidate: c.id,
              decision: c.id === retiredAlias ? 'drop' : 'weaken',
              supportingEpisodes: [],
              opposingEpisodes: [],
            })),
        ],
        dispositions: [
          { candidate: fresh.id, kind: 'habit', statement: 'Synthetic new habit', episodes: [fresh.id] },
        ],
      });
    };
    await f.addEpisode('fresh-1');
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM dispositions WHERE id='a-d-00'").get()!.status, 'retired');
    assert.equal(f.db.prepare("SELECT strength FROM dispositions WHERE id='a-d-01'").get()!.strength, 0.4);
    assert.equal(
      f.db.prepare("SELECT status FROM dispositions WHERE id='a-d-01'").get()!.status,
      'candidate',
    );
    assert.equal(
      f.db.prepare("SELECT count(*) AS n FROM dispositions WHERE statement='Synthetic new habit'").get()!.n,
      1,
    );
    f.advance(86400000);
    await f.addEpisode('fresh-2');
    await f.ctx.use('pulse').drainDue();
    assert.equal(calls, 2);
  } finally {
    await f.close();
  }
});

test('30 repeated relationship events change metrics once; invalid summary leaves the complete group untouched', async () => {
  const f = await reviewFixture();
  try {
    await f.addEpisode('source');
    await f.ctx
      .use('pulse')
      .commit({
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
    const self = f.ctx.use('self'),
      context = () => ({
        now: f.now,
        candidates: [{ id: 'review-source', statement: 'Synthetic', support: ['source'], related: [] }],
        episodes: f.ctx.use('memory').episodeBasis(['source']),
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
          text: 'Synthetic event',
          episodes: ['source'],
          impact: { trust: 2, ease: -1, resonance: 1 },
        },
      ],
      relationshipSummary: 'Synthetic summary',
      summaryEpisodes: ['source'],
    };
    const rejected = self.reviewPlan({ ...output, summaryEpisodes: ['unknown'] }, context());
    assert.ok(
      !rejected.ops.some(op =>
        ['relationship', 'relationship_events', 'relationship_impacts'].includes(op.op),
      ),
    );
    const tooLong = self.reviewPlan({ ...output, relationshipSummary: 'x'.repeat(4001) }, context());
    assert.ok(
      !tooLong.ops.some(op =>
        ['relationship', 'relationship_events', 'relationship_impacts'].includes(op.op),
      ),
    );
    let requests = 0;
    f.ctx.use('models').complete = async request => {
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      requests++;
      return JSON.stringify(output);
    };
    for (let night = 0; night < 30; night++) {
      f.advance(86400000);
      await f.addEpisode(`new-${night}`);
      await f.ctx.use('pulse').drainDue();
    }
    assert.equal(requests, 30);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n, 1);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_impacts').get()!.n, 1);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM autobiography').get()!.n, 1);
    const row = f.db.prepare('SELECT trust,ease,resonance FROM relationship ORDER BY id DESC LIMIT 1').get()!;
    assert.deepEqual({ ...row }, { trust: 0.02, ease: -0.01, resonance: 0.01 });
    console.log(JSON.stringify({ repeatedNights: 30, relationship: row }));
  } finally {
    await f.close();
  }
});

test('30 nights without new episodes or blank summaries make zero model requests', async () => {
  const f = await reviewFixture();
  let calls = 0;
  try {
    await f.addEpisode('old-source');
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Existing self content',
        ops: [
          {
            module: 'self',
            op: 'dispositions',
            id: '["existing"]',
            before: null,
            after: {
              id: 'existing',
              kind: 'value',
              statement: 'Synthetic retained preference',
              strength: 0.2,
              status: 'candidate',
              support: '["old-source"]',
              counter: '[]',
              first_seen: f.now,
              updated_at: f.now,
              last_evidence_at: f.now,
            },
          },
        ],
      });
    f.ctx.use('models').complete = async request => {
      calls++;
      const input = JSON.parse(request.input);
      return request.system === promptConstants.consolidation
        ? '{"reflections":[]}'
        : JSON.stringify({
            verdicts: input.candidates.map((candidate: any) => ({
              candidate: candidate.id,
              decision: 'keep',
              supportingEpisodes: candidate.support,
              opposingEpisodes: [],
            })),
            narrative: '',
            relationshipSummary: '',
            summaryEpisodes: ['old-source'],
          });
    };
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(calls, 2);
    calls = 0;
    for (let night = 0; night < 30; night++) {
      f.advance(86400000);
      await f.ctx.use('pulse').drainDue();
    }
    assert.equal(calls, 0);
    assert.equal(f.ctx.use('pulse').sleeps().length, 31);
    assert.ok(
      f.ctx
        .use('pulse')
        .sleeps()
        .every(row => row.state === 'completed'),
    );
  } finally {
    await f.close();
  }
});

test('commit-time summary rejection also rejects relationship events and impacts', async () => {
  const f = await reviewFixture();
  try {
    await f.addEpisode('boundary');
    const planned = f.ctx
      .use('self')
      .reviewPlan(
        {
          verdicts: [
            {
              candidate: 'boundary',
              decision: 'keep',
              supportingEpisodes: ['boundary'],
              opposingEpisodes: [],
            },
          ],
          relationshipEvents: [
            {
              candidate: 'boundary',
              kind: 'shared_win',
              text: 'Synthetic boundary event',
              episodes: ['boundary'],
              impact: { trust: 2, ease: 1, resonance: 1 },
            },
          ],
          relationshipSummary: 'Synthetic relationship',
          summaryEpisodes: ['boundary'],
        },
        {
          now: f.now,
          candidates: [{ id: 'boundary', statement: 'Synthetic', support: ['boundary'], related: [] }],
          episodes: f.ctx.use('memory').episodeBasis(['boundary']),
        },
      );
    f.advance(86400000);
    const result = await f.ctx
      .use('pulse')
      .commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Delayed boundary plan',
        ops: planned.ops,
      });
    assert.ok(result.rejected.some(row => row.reason === 'ground_requires_new_next_day_version'));
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n, 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM relationship_impacts').get()!.n, 0);
    assert.deepEqual(
      { ...f.db.prepare('SELECT trust,ease,resonance FROM relationship ORDER BY id DESC LIMIT 1').get()! },
      { trust: 0, ease: 0, resonance: 0 },
    );
  } finally {
    await f.close();
  }
});

test('summary basis exposes only prior record evidence and accepted output records can add evidence', async () => {
  const f = await reviewFixture();
  try {
    await f.addEpisode('new-summary-source');
    const self = f.ctx.use('self'),
      episodes = f.ctx.use('memory').episodeBasis(['new-summary-source']);
    const context = {
      now: f.now,
      candidates: [
        {
          id: 'new-summary-source',
          statement: 'Synthetic event',
          support: ['new-summary-source'],
          related: [],
        },
      ],
      episodes,
    };
    const output = {
      verdicts: [
        {
          candidate: 'new-summary-source',
          decision: 'keep',
          supportingEpisodes: ['new-summary-source'],
          opposingEpisodes: [],
        },
      ],
      narrative: 'A synthetic supported account.',
      summaryEpisodes: ['new-summary-source'],
    };
    const unsupported = self.reviewPlan(output, context);
    assert.ok(unsupported.rejected.some(row => row.reason === 'summary_requires_underlying_evidence'));
    assert.ok(!unsupported.ops.some(row => row.op === 'narrative'));
    const accepted = self.reviewPlan(
      {
        ...output,
        autobiography: [
          {
            candidate: 'new-summary-source',
            text: 'A supported synthetic event.',
            episodes: ['new-summary-source'],
          },
        ],
      },
      context,
    );
    assert.equal(accepted.rejected.length, 0);
    assert.ok(accepted.ops.some(row => row.op === 'narrative'));
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Accepted synthetic account',
        ops: accepted.ops,
      });
    let calls = 0;
    f.ctx.use('models').complete = async request => {
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      calls++;
      const input = JSON.parse(request.input);
      assert.deepEqual(input.summaryBasisEpisodes, ['new-summary-source']);
      return '{"verdicts":[]}';
    };
    f.advance(86400000);
    await f.addEpisode('unrecorded-input');
    await f.ctx.use('pulse').drainDue();
    assert.equal(calls, 1);
  } finally {
    await f.close();
  }
});
