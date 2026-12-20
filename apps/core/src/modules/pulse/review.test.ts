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
import {
  SLEEP_INPUT_TOKEN_LIMIT,
  SLEEP_MAX_INPUT_TOKEN_LIMIT,
  SLEEP_MIN_INPUT_TOKEN_LIMIT,
  sleepInputTokenLimit,
} from './consolidation.js';
import { MIN_REVIEW_CANDIDATES, REVIEW_QUOTE_SOFT_CAP, sleepReview } from './review.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';

async function openFixture(now: number) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-budget-'));
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'review-budget-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  await ctx.use('pulse').whenReady();
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  return {
    root,
    core,
    ctx,
    db,
    async close() {
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('sleepInputTokenLimit scales with mind model contextWindow and output reserve and falls back to 64k when unconfigured', async () => {
  const f = await openFixture(2_000_000);
  try {
    assert.equal(sleepInputTokenLimit(f.ctx), SLEEP_INPUT_TOKEN_LIMIT);
    const models = f.ctx.use('models');

    models.completionLimits = () => ({ contextWindow: 200_000, maxTokens: 16_384 });
    assert.equal(sleepInputTokenLimit(f.ctx), Math.floor((200_000 - 16_384) * 0.6));

    models.completionLimits = () => ({ contextWindow: 1_000_000, maxTokens: 256_000 });
    assert.equal(sleepInputTokenLimit(f.ctx), SLEEP_MAX_INPUT_TOKEN_LIMIT);

    models.completionLimits = () => ({ contextWindow: 32_768, maxTokens: 4_096 });
    const smallLimit = sleepInputTokenLimit(f.ctx);
    assert.ok(smallLimit >= SLEEP_MIN_INPUT_TOKEN_LIMIT && smallLimit <= 32_768 - 4_096);

    models.completionLimits = () => ({ contextWindow: 12_000, maxTokens: 2_048 });
    assert.equal(sleepInputTokenLimit(f.ctx), 12_000 - 2_048);

    // Even if a model advertises maxTokens >= contextWindow / 2, reserve caps at 50% of contextWindow.
    models.completionLimits = () => ({ contextWindow: 128_000, maxTokens: 128_000 });
    assert.equal(sleepInputTokenLimit(f.ctx), Math.floor(64_000 * 0.6));
  } finally {
    await f.close();
  }
});

test('review retains all quotes and self state for a 30k-token day without silent degradation', async () => {
  const now = 2_000_000;
  const f = await openFixture(now);
  try {
    await f.ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed 48 active episodes with verbatim quotes (~30k tokens)',
      ops: Array.from({ length: 48 }, (_, i) => {
        const id = `ep-${i}`;
        return [
          memoryOp(
            'nodes',
            nodeRow(id, {
              kind: 'episode',
              status: 'active',
              source: 'observed',
              created_at: now - (48 - i) * 1000,
              content: `Episode ${i} summary: ${'concrete engineering observation '.repeat(25)}`,
              title: `Episode ${i}`,
              when_to_recall: `Episode ${i}`,
              salience: 1,
            }),
          ),
          memoryOp('evidence', {
            node_id: id,
            conversation_id: id,
            request_id: id,
            role: 'owner',
            quote: `Owner exact words for episode ${i}: ${'keep original evidence intact '.repeat(12)}`,
            start: 0,
            end: 60,
          }),
        ];
      }).flat(),
    });

    let seenInput: any;
    f.ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      seenInput = JSON.parse(request.input);
      return JSON.stringify({
        verdicts: seenInput.candidates.map((row: any) => ({
          candidate: row.id,
          decision: 'keep',
          supportingEpisodes: row.support,
          opposingEpisodes: [],
        })),
      });
    };

    const plan = await sleepReview(f.ctx, () => f.db).plan({
      id: 'night-30k',
      phase: 2,
      changesetId: 'phase-2',
      since: now - 100_000,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    });

    assert.equal(seenInput.candidates.length, 24);
    assert.ok(seenInput.episodes.every((ep: any) => Array.isArray(ep.quotes) && ep.quotes.length === 1));
    const data = plan.data as any;
    assert.equal(data.budget, SLEEP_INPUT_TOKEN_LIMIT);
    assert.equal(data.trimmed.droppedQuotes, 0);
    assert.equal(data.trimmed.candidates, 0);
    assert.equal(data.trimmed.stateRows, 0);
  } finally {
    await f.close();
  }
});

test('under tight budget, review trims excess candidates and slims quotes progressively before dropping state or all quotes', async () => {
  const now = 2_000_000;
  const f = await openFixture(now);
  try {
    // Seed 12 episodes, each with 3 quotes (including one oversized owner quote) plus an active disposition.
    const ops = Array.from({ length: 12 }, (_, i) => {
      const id = `tight-${i}`;
      return [
        memoryOp(
          'nodes',
          nodeRow(id, {
            kind: 'episode',
            status: 'active',
            source: 'observed',
            created_at: now - (12 - i) * 1000,
            content: `Tight budget episode ${i} ${'context detail '.repeat(45)}`,
            title: `Tight ${i}`,
            when_to_recall: `Tight ${i}`,
            salience: 1,
          }),
        ),
        memoryOp('evidence', {
          node_id: id,
          conversation_id: id,
          request_id: `${id}-a`,
          role: 'owner',
          quote: `Owner primary quote ${i}: ${'important nuance '.repeat(120)}`,
          start: 0,
          end: 40,
        }),
        memoryOp('evidence', {
          node_id: id,
          conversation_id: id,
          request_id: `${id}-b`,
          role: 'wivyn',
          quote: `Assistant secondary quote ${i}: ${'extra reply detail '.repeat(30)}`,
          start: 0,
          end: 40,
        }),
        memoryOp('evidence', {
          node_id: id,
          conversation_id: id,
          request_id: `${id}-c`,
          role: 'wivyn',
          quote: `Assistant third quote ${i}: ${'more reply detail '.repeat(30)}`,
          start: 0,
          end: 40,
        }),
      ];
    }).flat();

    await f.ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed tight budget episodes',
      ops,
    });

    // Simulate a compact 11.1k-window model (~7k input ceiling after 4096 output reserve) so excess candidates,
    // excess per-episode quotes, and oversized quote truncation all engage without wiping quotes.
    f.ctx.use('models').completionLimits = () => ({ contextWindow: 11_096, maxTokens: 4_096 });
    const expectedLimit = sleepInputTokenLimit(f.ctx);

    let seenInput: any;
    f.ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= expectedLimit);
      seenInput = JSON.parse(request.input);
      return JSON.stringify({
        verdicts: seenInput.candidates.map((row: any) => ({
          candidate: row.id,
          decision: 'keep',
          supportingEpisodes: row.support,
          opposingEpisodes: [],
        })),
      });
    };

    const plan = await sleepReview(f.ctx, () => f.db).plan({
      id: 'night-tight',
      phase: 2,
      changesetId: 'phase-2-tight',
      since: now - 100_000,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    });

    // Excess candidates trimmed down to MIN_REVIEW_CANDIDATES rather than wiping quotes first.
    assert.equal(seenInput.candidates.length, MIN_REVIEW_CANDIDATES);
    // Candidate episodes still retain their owner quote, slimmed rather than wiped out.
    assert.ok(seenInput.episodes.length > 0);
    const data = plan.data as any;
    assert.equal(data.budget, expectedLimit);
    assert.ok(data.trimmed.candidates > 0, `expected candidates trimmed, got ${JSON.stringify(data)}`);
    assert.ok(data.trimmed.excessQuotes > 0, `expected excessQuotes trimmed, got ${JSON.stringify(data)}`);
    assert.ok(data.trimmed.truncatedQuotes > 0, `expected truncatedQuotes > 0, got ${JSON.stringify(data)}`);
    assert.equal(data.trimmed.droppedQuotes, 0, `expected no quotes dropped, got ${JSON.stringify(data)}`);
    assert.ok(
      seenInput.episodes.every(
        (ep: any) =>
          Array.isArray(ep.quotes) &&
          ep.quotes.length >= 1 &&
          ep.quotes[0].role === 'owner' &&
          ep.quotes[0].quote.length <= REVIEW_QUOTE_SOFT_CAP + 1,
      ),
      `unexpected episode quotes: ${JSON.stringify(seenInput.episodes.map((e: any) => ({ id: e.id, quotes: e.quotes?.map((q: any) => ({ role: q.role, len: q.quote.length })) })))}`,
    );
  } finally {
    await f.close();
  }
});
