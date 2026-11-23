import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { nodeRow } from '../../testing/memory-node.js';
import { memoryOp } from '../memory/store.js';
import { sleepConsolidation } from './consolidation.js';
import { sleepReview } from './review.js';
import { promptConstants } from './prompts.js';

test('Chinese bigrams and triggers activate memories and retrieve old episodes in both sleep paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chinese-memory-'));
  let ctx!: ModuleContext;
  const now = Date.parse('2026-12-02T12:00:00Z');
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'chinese-memory',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const pulse = ctx.use('pulse'),
      memory = ctx.use('memory');
    await pulse.whenReady();
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic Chinese memories',
      ops: [
        memoryOp(
          'nodes',
          nodeRow('mint', {
            kind: 'concept',
            title: '薄荷',
            content: '我周日早上给阳台薄荷浇水。',
            when_to_recall: '薄荷浇水',
            created_at: now,
          }),
        ),
        memoryOp(
          'nodes',
          nodeRow('trigger', {
            kind: 'concept',
            title: '备用壶',
            content: '这件工具放在底层。',
            when_to_recall: '拿工具',
            created_at: now,
          }),
        ),
        memoryOp('triggers', { node_id: 'trigger', term: '小蓝壶' }),
        ...['old', 'new'].flatMap((id, i) => [
          memoryOp(
            'nodes',
            nodeRow(id, {
              title: '缓存地区',
              content: '我们核对缓存地区，补上地区字段以后结果一致。',
              when_to_recall: '缓存地区',
              created_at: now - (1 - i) * 86400000,
              salience: 1,
            }),
          ),
          memoryOp('evidence', {
            node_id: id,
            conversation_id: id,
            request_id: id,
            role: 'owner',
            quote: '缓存地区',
            start: 0,
            end: 4,
          }),
        ]),
      ],
    });
    const activate = (text: string) =>
      memory.activate({
        text,
        cwd: null,
        mood: { valence: 0, arousal: 0, dominance: 0 },
        concerns: [],
        exclude: new Set(),
        now,
      });
    const mint = activate('薄荷');
    assert.ok([...mint.focus.map(row => row.node.id), ...mint.tips.map(row => row.id)].includes('mint'));
    const triggered = activate('小蓝壶');
    assert.ok(
      [...triggered.focus.map(row => row.node.id), ...triggered.tips.map(row => row.id)].includes('trigger'),
    );
    const paths = new Set<string>();
    ctx.use('models').complete = async request => {
      const input = JSON.parse(request.input);
      if (request.system === promptConstants.consolidation) {
        paths.add('sleep1');
        assert.ok(
          input.relatedEpisodes.some(
            (node: any) => Date.parse(node.createdAt) === now - 86400000 && node.content.includes('缓存地区'),
          ),
        );
        return '{"reflections":[]}';
      }
      paths.add('sleep2');
      const old = input.episodes.find(
        (node: any) => Date.parse(node.createdAt) === now - 86400000 && node.content.includes('缓存地区'),
      );
      assert.ok(old);
      assert.ok(input.candidates.some((candidate: any) => candidate.related.includes(old.id)));
      return JSON.stringify({
        verdicts: input.candidates.map((candidate: any) => ({
          candidate: candidate.id,
          decision: 'keep',
          supportingEpisodes: candidate.support,
          opposingEpisodes: [],
        })),
      });
    };
    const options = {
      id: 'night',
      phase: 1,
      changesetId: 'phase',
      since: now - 1,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    };
    await sleepConsolidation(ctx).plan(options);
    await sleepReview(ctx, () => db).plan({ ...options, phase: 2 });
    assert.deepEqual([...paths], ['sleep1', 'sleep2']);
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
