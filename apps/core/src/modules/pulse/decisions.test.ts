import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { introspection } from './introspection.js';
import { sleepReview } from './review.js';
import type { MindLog } from './log.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';

const empty = {
  scene: 'Synthetic decisions',
  appraisal: null,
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-decisions-'));
  let ctx!: ModuleContext;
  let now = Date.parse('2026-12-01T12:00:00Z');
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'decision-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const self = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  await ctx.use('pulse').whenReady();
  return {
    ctx,
    db,
    self,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    async close() {
      self.close();
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
for (const noEvidence of [false, true])
  test(`pending decisions preserve omissions and explicit no evidence=${noEvidence}`, async () => {
    const f = await fixture();
    const { ctx, db, self, now } = f;
    try {
      const pulse = ctx.use('pulse');
      await pulse.commit({
        origin: 'owner' as const,
        kind: 'owner_revise',
        summary: 'Synthetic expectations',
        ops: [1, 2].map(i =>
          ctx
            .use('self')
            .expect(
              {
                about: 'world',
                claim: `Synthetic result ${i}`,
                confidence: 2,
                settleBy: new Date(now + 86400000).toISOString(),
              },
              { conversationId: 'source', requestId: 'source' },
              now,
            ),
        ),
      });
      const ids = self
        .prepare('SELECT id FROM expectations ORDER BY id')
        .all()
        .map(row => String(row.id));
      const runs = [
        {
          at: now,
          requestId: 'turn',
          entry: 1,
          throughEntry: 1,
          text: 'The result arrived.',
          tokens: 10,
          owner: 'The result arrived.',
          wivyn: 'I see.',
          attachments: false,
          origin: 'owner' as const,
        },
      ];
      ctx.use('models').complete = async () =>
        JSON.stringify({
          ...empty,
          stances: [{ requestId: 'turn', op: 'none' }],
          settled: [
            noEvidence
              ? { id: ids[0], outcome: 'no_evidence' }
              : {
                  id: ids[0],
                  outcome: true,
                  evidence: [{ requestId: 'turn', role: 'owner', text: 'The result arrived.' }],
                },
          ],
        });
      await introspection(db, ctx, pulse as unknown as MindLog).run({
        kind: 'introspect',
        id: 'job',
        conversationId: 'synthetic',
        signal: new AbortController().signal,
        checkpoint() {},
        runs,
      });
      const rejected = JSON.parse(
        String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
      );
      assert.deepEqual(
        rejected.map((row: any) => [row.reason, JSON.parse(row.op.after).id]),
        [['missing_settlement_decision', ids[1]]],
      );
      assert.equal(
        self.prepare('SELECT count(*) n FROM expectations WHERE outcome IS NOT NULL').get()!.n,
        noEvidence ? 0 : 1,
      );
      assert.equal(self.prepare('SELECT outcome FROM expectations WHERE id=?').get(ids[1]!)!.outcome, null);
    } finally {
      await f.close();
    }
  });

test('one stance decision per turn allows three operations and reports missing and duplicate turns', async () => {
  const f = await fixture();
  const { ctx, db, self, now } = f;
  try {
    const run = (i: number) => ({
      at: now + i,
      requestId: `turn-${i}`,
      entry: i,
      throughEntry: i,
      text: `Judgment ${i}`,
      tokens: 10,
      owner: `Judgment ${i}`,
      wivyn: `Judgment ${i}`,
      attachments: false,
          origin: 'owner' as const,
    });
    const runs = [1, 2, 3].map(run);
    const stance = (i: number) => ({
      requestId: `turn-${i}`,
      op: 'assert',
      topic: `Topic ${i}`,
      position: `Judgment ${i}`,
      evidence: [{ requestId: `turn-${i}`, role: 'wivyn', text: `Judgment ${i}` }],
    });
    let output = { ...empty, stances: [stance(1), stance(2)] };
    ctx.use('models').complete = async () => JSON.stringify(output);
    const handler = introspection(db, ctx, ctx.use('pulse') as unknown as MindLog);
    const job = {
      kind: 'introspect' as const,
      id: 'job',
      conversationId: 'synthetic',
      signal: new AbortController().signal,
      checkpoint() {},
      runs,
    };
    await handler.run(job);
    assert.equal(self.prepare('SELECT count(*) n FROM stances').get()!.n, 2);
    let rejected = JSON.parse(
      String(
        db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC").get()!.rejected,
      ),
    );
    assert.deepEqual(
      rejected.map((r: any) => r.reason),
      ['missing_stance_decision'],
    );
    output = { ...empty, stances: [stance(1), stance(2), stance(3), stance(3)] };
    await handler.run({ ...job, conversationId: 'second' });
    assert.equal(self.prepare('SELECT count(*) n FROM stances').get()!.n, 5);
    rejected = JSON.parse(
      String(
        db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC").get()!.rejected,
      ),
    );
    assert.deepEqual(
      rejected.map((r: any) => r.reason),
      ['operation_limit'],
    );
    ctx.use('models').complete = async () =>
      JSON.stringify({
        ...empty,
        stances: [
          { ...stance(1), op: 'hold', stance: 'unknown' },
          { requestId: 'turn-2', op: 'none' },
          { requestId: 'turn-3', op: 'none' },
        ],
      });
    await handler.run({ ...job, conversationId: 'third' });
    rejected = JSON.parse(
      String(
        db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC").get()!.rejected,
      ),
    );
    assert.deepEqual(
      rejected.map((r: any) => r.reason),
      ['invalid_stance_target'],
    );
  } finally {
    await f.close();
  }
});

test('a missing candidate is not checkpointed; complete 24-candidate output is measured', async () => {
  const f = await fixture();
  const { ctx, db, now } = f;
  try {
    const ids = Array.from({ length: 5 }, () => randomUUID());
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner' as const,
        kind: 'owner_revise',
        summary: 'Synthetic candidates',
        ops: ids.map((id, i) => ({
          module: 'self' as const,
          op: 'dispositions',
          id: JSON.stringify([id]),
          before: null,
          after: {
            id,
            kind: 'habit',
            statement: `Synthetic disposition ${i}`,
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: now,
            updated_at: now,
            last_evidence_at: now,
          },
        })),
      });
    let missing = '';
    const { mindCompletionView } = await import('./completion.js');
    ctx.use('models').complete = async request => {
      const input = JSON.parse(request.input);
      assert.equal(input.candidates.length, 5);
      missing = JSON.parse(mindCompletionView(request)!.input).candidates[4].id;
      const omitted = input.candidates[4].id;
      return JSON.stringify({
        verdicts: input.candidates
          .filter((row: any) => row.id !== omitted)
          .map((row: any) => ({
            candidate: row.id,
            decision: 'keep',
            supportingEpisodes: row.support,
            opposingEpisodes: [],
          })),
      });
    };
    const phase = sleepReview(ctx, () => db);
    const options = {
      id: 'night',
      phase: 2,
      changesetId: 'phase',
      since: now - 1000,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    };
    const plan = await phase.plan(options);
    assert.deepEqual(
      plan.rejected!.map(row => row.reason),
      ['missing_candidate_verdict'],
    );
    await ctx
      .use('pulse')
      .commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Synthetic partial review',
        ops: plan.ops,
        rejected: plan.rejected ?? [],
      });
    assert.equal(db.prepare('SELECT count(*) n FROM candidate_reviews WHERE id=?').get(missing)!.n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM candidate_reviews').get()!.n, 4);
    const episodes = Array.from({ length: 6 }, () => randomUUID());
    const candidates = Array.from({ length: 24 }, () => randomUUID());
    const verdicts = candidates.map(candidate => ({
      candidate,
      decision: 'keep',
      supportingEpisodes: episodes.slice(0, 3),
      opposingEpisodes: episodes.slice(3),
    }));
    const output = {
      verdicts,
      dispositions: candidates
        .slice(0, 8)
        .map(candidate => ({
          candidate,
          kind: 'habit',
          statement: 'I check synthetic results.',
          episodes: episodes.slice(0, 3),
        })),
      autobiography: candidates
        .slice(8, 16)
        .map(candidate => ({
          candidate,
          text: 'I observed synthetic results.',
          episodes: episodes.slice(0, 3),
        })),
      relationshipEvents: candidates
        .slice(16)
        .map(candidate => ({
          candidate,
          kind: 'shared_win',
          text: 'We checked synthetic results.',
          episodes: episodes.slice(0, 3),
          impact: { trust: 1, ease: 0, resonance: 1 },
        })),
      beliefs: [],
      narrative: 'I check synthetic results.',
      relationshipSummary: 'We checked synthetic results.',
      summaryEpisodes: episodes,
    };
    console.log(
      JSON.stringify({
        issue: 'WIVYN-208',
        candidates: 24,
        supportPerVerdict: 3,
        oppositionPerVerdict: 3,
        proposalCounts: [8, 8, 8],
        outputEstimatedTokens: estimateTokens(JSON.stringify(output)),
        verdictsOnlyEstimatedTokens: estimateTokens(JSON.stringify({ verdicts })),
      }),
    );
  } finally {
    await f.close();
  }
});

test('a missing fresh-episode verdict returns after the completed sleep watermark with no new evidence', async () => {
  const f = await fixture();
  try {
    const { promptConstants } = await import('./prompts.js');
    const { mindCompletionView } = await import('./completion.js');
    const ids = Array.from({ length: 5 }, () => randomUUID());
    let reviews = 0,
      missing = '';
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner' as const,
        kind: 'owner_revise',
        summary: 'Synthetic pending overnight candidates',
        ops: ids.map((id, i) => ({
          module: 'self' as const,
          op: 'dispositions',
          id: JSON.stringify([id]),
          before: null,
          after: {
            id,
            kind: 'habit',
            statement: `Synthetic overnight disposition ${i}`,
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: f.now,
            updated_at: f.now,
            last_evidence_at: f.now,
          },
        })),
      });
    f.ctx.use('models').complete = async request => {
      if (request.system === promptConstants.typedConsolidation) return '{"merges":[],"expirations":[],"summaries":[]}';
      if (request.system === promptConstants.waking)
        return '{"concerns":[],"curiosity":null,"presence":null}';
      assert.equal(request.system, promptConstants.review);
      reviews++;
      const input = JSON.parse(request.input),
        original = JSON.parse(mindCompletionView(request)!.input);
      if (reviews === 1) {
        assert.equal(input.candidates.length, 5);
        missing = original.candidates[4].id;
      } else {
        assert.ok(original.candidates.some((row: any) => row.id === missing));
        assert.equal(original.candidates[0].id, missing);
      }
      return JSON.stringify({
        verdicts: input.candidates
          .filter((_: unknown, index: number) => reviews > 1 || index < 4)
          .map((row: any) => ({
            candidate: row.id,
            decision: 'keep',
            supportingEpisodes: [],
            opposingEpisodes: [],
          })),
        narrative: '',
        relationshipSummary: '',
        summaryEpisodes: [],
      });
    };
    await f.ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-night', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: ids[0]!, before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(reviews, 1);
    assert.equal(f.db.prepare('SELECT count(*) n FROM candidate_reviews').get()!.n, 4);
    const first = f.ctx.use('pulse').sleeps().at(-1)!;
    assert.equal(first.state, 'completed');
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(reviews, 2);
    assert.equal(f.db.prepare('SELECT count(*) n FROM candidate_reviews').get()!.n, 5);
    assert.equal(f.ctx.use('pulse').sleeps().at(-1)!.state, 'completed');
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(reviews, 2, 'fully reviewed old evidence does not cause endless model calls');
  } finally {
    await f.close();
  }
});
