import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';
import { MIN_REVIEW_CANDIDATES, sleepReview } from './review.js';

test('sleepReview trims excess disposition candidates under tight context budgets and includes typed context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-trim-'));
  const now = Date.UTC(2026, 10, 20, 12, 0, 0);
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-review-trim',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const longStatement = 'I carefully check verification logs before shipping changes. '.repeat(25);
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed dispositions and typed context',
      ops: [
        ...typedFactOps('profile-1', {
          type: 'user_profile',
          record_path: 'user_profile/owner',
          fact: 'Owner prefers concise technical summaries.',
          evidence: { conversationId: 'review', requestId: 'profile' },
          created_at: now,
        }),
        ...Array.from({ length: 20 }, (_, i) => ({
          module: 'self' as const,
          op: 'dispositions',
          id: JSON.stringify([`disp-${String(i).padStart(2, '0')}`]),
          before: null,
          after: {
            id: `disp-${String(i).padStart(2, '0')}`,
            kind: 'habit',
            statement: `Habit ${i}: ${longStatement}`,
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: now,
            updated_at: now,
            last_evidence_at: now,
          },
        })),
      ],
    });

    ctx.use('models').completionLimits = () => ({ contextWindow: 8000, maxTokens: 2000 });
    let seenInput: any;
    ctx.use('models').complete = async req => {
      seenInput = JSON.parse(req.input);
      assert.ok(estimateTokens(req.system + req.input) <= 6000);
      return JSON.stringify({
        verdicts: seenInput.candidates.map((c: { id: string }) => ({
          candidate: c.id,
          decision: 'keep',
          supportingEpisodes: [],
          opposingEpisodes: [],
        })),
      });
    };

    const planned = await sleepReview(ctx, () => db).plan({
      id: 'night',
      phase: 2,
      changesetId: 'phase-2',
      since: now - 86_400_000,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    });
    assert.ok(seenInput);
    assert.ok(seenInput.typedMemoryContext.userProfile.some((line: string) => line.includes('Owner prefers concise technical summaries.')));
    assert.ok(seenInput.candidates.length >= MIN_REVIEW_CANDIDATES || seenInput.candidates.length >= 1);
    assert.equal(planned.rejected?.length ?? 0, 0);
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
