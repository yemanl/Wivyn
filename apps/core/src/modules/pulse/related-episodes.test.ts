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
import { sleepConsolidation, SLEEP_INPUT_TOKEN_LIMIT, RELATED_EPISODE_LIMIT } from './consolidation.js';
import { sleepReview, REVIEW_RELATED_EPISODE_LIMIT } from './review.js';
import { promptConstants } from './prompts.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';

test('successive nights cite older related episodes, grow a held disposition and keep opposition out of support', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-related-'));
  let now = new Date(2026, 10, 20, 20).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'related-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const selfDb = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  try {
    const pulse = ctx.use('pulse'),
      memory = ctx.use('memory');
    await pulse.whenReady();
    const seen: Record<number, any> = {};
    let day = 1;
    ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      const input = JSON.parse(request.input);
      if (request.system === promptConstants.typedConsolidation) {
        return '{"merges":[],"expirations":[],"summaries":[],"promotions":[]}';
      }
      if (request.system === promptConstants.consolidation) {
        seen[day] = { consolidation: input };
        assert.ok(
          input.episodes.every(
            (row: any) =>
              Array.isArray(row.quotes) &&
              row.quotes.length > 0 &&
              row.quotes[0].quote === 'Orchard result' &&
              row.quotes[0].role === 'owner',
          ),
        );
        if (day !== 2) return '{"reflections":[]}';
        assert.ok(input.relatedEpisodes.some((row: any) => Date.parse(row.createdAt) === now - 86400000));
        assert.ok(
          input.relatedEpisodes.every(
            (row: any) => row.kind === 'episode' && Array.isArray(row.quotes) && row.quotes.length > 0,
          ),
        );
        return JSON.stringify({
          reflections: [
            {
              op: 'add',
              kind: 'belief',
              title: 'Orchard recovery',
              content: 'I observed orchard queue recovery in independent sessions.',
              whenToRecall: 'Orchard queue recovery',
              confidence: 2,
              episodes: ['day-1', 'day-2'],
              triggers: [],
              links: [],
            },
          ],
        });
      }
      seen[day].review = input;
      assert.ok(
        input.episodes.every(
          (row: any) =>
            Array.isArray(row.quotes) &&
            row.quotes.length > 0 &&
            row.quotes[0].quote === 'Orchard result' &&
            row.quotes[0].role === 'owner',
        ),
      );
      assert.ok(
        input.candidates.every(
          (row: any) => Array.isArray(row.related) && !Object.hasOwn(row, 'counterexamples'),
        ),
      );
      if (day !== 3)
        return JSON.stringify({
          verdicts: input.candidates.map((row: any) => ({
            candidate: row.id,
            decision: 'keep',
            supportingEpisodes: row.support,
            opposingEpisodes: [],
          })),
        });
      for (const days of [0, 1, 2])
        assert.ok(input.episodes.some((row: any) => Date.parse(row.createdAt) === now - days * 86400000));
      return JSON.stringify({
        verdicts: [
          {
            candidate: 'day-3',
            decision: 'keep',
            supportingEpisodes: ['day-1', 'day-2', 'day-3'],
            opposingEpisodes: ['opposition'],
          },
          ...input.candidates
            .filter(
              (row: any) =>
                row.id !== input.episodes.filter((node: any) => Date.parse(node.createdAt) === now)[0]?.id,
            )
            .map((row: any) => ({
              candidate: row.id,
              decision: 'keep',
              supportingEpisodes: row.support,
              opposingEpisodes: [],
            })),
        ],
        dispositions: [
          {
            candidate: 'day-3',
            kind: 'habit',
            statement: 'I verify orchard queue recovery.',
            episodes: ['day-1', 'day-2', 'day-3'],
          },
        ],
      });
    };
    let since = now - 86400000;
    for (day = 1; day <= 3; day++) {
      if (day > 1) now += 86400000;
      const ids = day === 3 ? [`day-${day}`, 'opposition'] : [`day-${day}`];
      await pulse.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Independent orchard episodes',
        ops: ids.flatMap(id => [
          memoryOp(
            'nodes',
            nodeRow(id, {
              title: 'Orchard queue recovery',
              content: 'I verified orchard queue recovery.',
              when_to_recall: 'Orchard queue recovery',
              created_at: now,
              salience: 1,
            }),
          ),
          memoryOp('evidence', {
            node_id: id,
            conversation_id: id,
            request_id: id,
            role: 'owner',
            quote: 'Orchard result',
            start: 0,
            end: 14,
          }),
        ]),
      });
      const options = {
        id: `night-${day}`,
        phase: 1,
        changesetId: `phase-${day}`,
        since,
        now,
        signal: new AbortController().signal,
        modelNeeded: true,
      };
      const consolidation = await sleepConsolidation(ctx).plan(options);
      assert.deepEqual(consolidation.rejected ?? [], []);
      await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Orchard consolidation',
        ops: consolidation.ops,
      });
      if (day === 2)
        assert.ok(
          consolidation.ops.some(
            op => op.op === 'nodes' && op.after && (op.after as any).source === 'reflected',
          ),
        );
      const review = await sleepReview(ctx, () => db).plan({ ...options, phase: 2 });
      assert.deepEqual(review.rejected ?? [], []);
      await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Orchard review',
        ops: review.ops,
      });
      since = now;
    }
    const disposition = selfDb.prepare('SELECT * FROM dispositions').get()!;
    assert.equal(disposition.status, 'held');
    assert.deepEqual(JSON.parse(String(disposition.support)).sort(), ['day-1', 'day-2', 'day-3']);
    assert.deepEqual(JSON.parse(String(disposition.counter)), ['opposition']);
    const missing = ctx
      .use('self')
      .reviewPlan(
        {
          verdicts: [
            { candidate: 'day-3', decision: 'keep', supportingEpisodes: ['missing'], opposingEpisodes: [] },
          ],
          dispositions: [
            { candidate: 'day-3', kind: 'habit', statement: 'Unknown source', episodes: ['missing'] },
          ],
        },
        {
          now,
          candidates: [{ id: 'day-3', statement: 'Orchard queue', support: ['day-3'], related: [] }],
          episodes: memory.episodeBasis(['day-3']),
        },
      );
    assert.ok(missing.rejected.some(row => row.reason === 'unknown_episode_basis'));
    assert.ok(
      !missing.ops.some(op => op.op === 'dispositions' && (op.after as any)?.statement === 'Unknown source'),
    );
  } finally {
    selfDb.close();
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('related retrieval excludes non-episodes, missing evidence and archives; full requests retain their caps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-related-budget-'));
  let ctx!: ModuleContext;
  const now = 2000000;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'related-budget-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const pulse = ctx.use('pulse');
    await pulse.whenReady();
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic related budget sources',
      ops: Array.from({ length: 45 }, (_, i) => {
        const id = `related-${i}`,
          text = `Orchard recovery ${'detailed synthetic evidence '.repeat(200)}`;
        return [
          memoryOp(
            'nodes',
            nodeRow(id, {
              kind: i === 40 ? 'concept' : 'episode',
              status: i === 41 ? 'archived' : 'active',
              source: i === 40 ? 'reflected' : 'observed',
              created_at: i < 40 ? 1000 : now,
              content: text,
              title: 'Orchard recovery',
              when_to_recall: 'Orchard recovery',
              salience: 1,
            }),
          ),
          ...(i === 42
            ? []
            : [
                memoryOp('evidence', {
                  node_id: id,
                  conversation_id: id,
                  request_id: id,
                  role: 'owner',
                  quote: 'Orchard',
                  start: 0,
                  end: 7,
                }),
              ]),
        ];
      }).flat(),
    });
    const related = ctx.use('memory').relatedEpisodes('Orchard recovery', [], now, 64);
    for (const id of ['related-40', 'related-41', 'related-42'])
      assert.ok(!related.some(row => row.node.id === id));
    ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      const input = JSON.parse(request.input);
      if (request.system === promptConstants.typedConsolidation) {
        return '{"merges":[],"expirations":[],"summaries":[],"promotions":[]}';
      }
      if (input.neighbors) {
        assert.ok(input.relatedEpisodes.length <= RELATED_EPISODE_LIMIT);
        return '{"reflections":[]}';
      }
      assert.ok(
        new Set(input.candidates.flatMap((row: any) => row.related)).size <= REVIEW_RELATED_EPISODE_LIMIT,
      );
      return '{"verdicts":[]}';
    };
    const options = {
      id: 'budget-night',
      phase: 1,
      changesetId: 'budget',
      since: now - 1,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    };
    await sleepConsolidation(ctx).plan(options);
    await sleepReview(ctx, () => db).plan({ ...options, phase: 2 });
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
