import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { promptConstants } from './prompts.js';

const DAY = 86_400_000;

// The owner's one press of 退回这一夜 on the mind page: every phase of a real night runs against a fake model, then the
// night is reverted through the same protocol call the page makes. What the page reads and what she is given on her
// next turn must both be as they were before she slept.
test('reverting a night from the mind page returns the page and her behaviour to before she slept', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-night-revert-'));
  let now = new Date(2026, 10, 20, 20).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-night-revert',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse'),
      emotion = ctx.use('emotion');
    await pulse.whenReady();
    const asked = new Set<string>();
    ctx.use('models').complete = async request => {
      const input = JSON.parse(request.input);
      if (request.system === promptConstants.consolidation) {
        asked.add('consolidation');
        return JSON.stringify({
          reflections: [
            {
              op: 'add',
              kind: 'belief',
              title: 'Orchard recovery',
              content: 'I observed orchard queue recovery in independent sessions.',
              whenToRecall: 'Orchard queue recovery',
              confidence: 2,
              episodes: ['orchard-1', 'orchard-2'],
              triggers: [],
              links: [],
            },
          ],
        });
      }
      if (request.system === promptConstants.waking) {
        asked.add('waking');
        return JSON.stringify({
          concerns: [{ id: 'settled', status: 'resolved' }],
          curiosity: null,
          presence: {
            text: 'The orchard queue result is ready to revisit.',
            source: { kind: 'concern', id: 'due' },
          },
        });
      }
      asked.add('review');
      return JSON.stringify({
        verdicts: input.candidates.map((row: { id: string; support: string[] }) => ({
          candidate: row.id,
          decision: 'keep',
          supportingEpisodes: row.support,
          opposingEpisodes: [],
        })),
        autobiography: ['orchard-1', 'orchard-2'].map(id => ({
          candidate: id,
          text: 'I helped recover the orchard queue.',
          episodes: [id],
        })),
        narrative: 'I am someone who stays with a problem until it is understood.',
        summaryEpisodes: ['orchard-1', 'orchard-2'],
      });
    };
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic day before the night',
      ops: [
        ...['orchard-1', 'orchard-2'].flatMap(id => [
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
            conversation_id: randomUUID(),
            request_id: randomUUID(),
            role: 'owner',
            quote: 'Orchard result',
            start: 0,
            end: 14,
          }),
        ]),
        emotion.concern(
          { id: 'due', status: 'open', summary: 'Synthetic due concern', horizonAt: now, intensity: 0.7 },
          now,
        ),
        emotion.concern(
          { id: 'settled', status: 'open', summary: 'Synthetic concern the night settles' },
          now,
        ),
      ],
    });
    now += DAY;

    const page = async () => {
      const status = await core.pulse.status({}),
        nodes = await core.memory.nodes({});
      return {
        nodes,
        opened: await Promise.all(nodes.nodes.map(node => core.memory.node({ id: node.id }))),
        portrait: await core.self.portrait({}),
        concerns: await core.emotion.concerns({}),
        thread: await core.emotion.thread({ days: 30 }),
        presence: await core.pulse.presence({}),
        state: status.state,
        lastSleepAt: status.lastSleepAt,
      };
    };
    const behaviour = () => {
      const recalled = ctx
        .use('memory')
        .activate({
          text: 'Orchard queue recovery',
          cwd: null,
          mood: { valence: 0, arousal: 0, dominance: 0 },
          concerns: [],
          exclude: new Set(),
          now,
        });
      return {
        recall: [...recalled.focus.map(row => row.node.id), ...recalled.tips.map(row => row.id)].sort(),
        ground: ctx.use('self').ground(now),
        // Memory keeps one mark of the revert (below), so its whole truth is compared through what the page and her
        // recall read instead.
        digests: ctx
          .contributions('pulse.participant')
          .filter(participant => participant.name !== 'memory')
          .map(participant => Buffer.from(participant.digest()).toString('hex')),
      };
    };
    const reflectionMarks = () => {
      const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'), { readOnly: true });
      try {
        return db.prepare("SELECT count(*) AS n FROM tombstones WHERE scope='reflection'").get()!.n;
      } finally {
        db.close();
      }
    };
    const [pageBefore, behaviourBefore] = [await page(), behaviour()];

    await pulse.drainDue();
    const night = pulse.sleeps().at(-1)!;
    assert.equal(night.state, 'completed');
    assert.deepEqual([...asked].sort(), ['consolidation', 'review', 'waking']);
    const slept = await page();
    assert.ok(
      slept.nodes.nodes.some(node => node.source === 'reflected' && node.title === 'Orchard recovery'),
    );
    assert.ok(slept.presence.text);
    assert.ok(slept.lastSleepAt);
    assert.notDeepEqual(slept.concerns, pageBefore.concerns);
    assert.notDeepEqual(behaviour().recall, behaviourBefore.recall);

    const { changesets } = await core.pulse.changesets({});
    const phases = changesets.filter(change => change.origin === 'sleep');
    assert.equal(phases.length, 4);
    const review = await core.pulse.changeset({
      id: phases.find(change => change.summary.endsWith('phase 2'))!.id,
    });
    assert.ok(
      review.ops.some(op => op.op === 'narrative'),
      'the night wrote her a narrative for tomorrow',
    );

    // Any phase of the night stands for the whole night on the page.
    const reverted = await core.pulse.revert({ id: phases[1]!.id });
    assert.deepEqual(reverted.skipped, []);
    assert.deepEqual(await page(), pageBefore);
    assert.deepEqual(behaviour(), behaviourBefore);
    // The one thing left is the owner's pruning itself: she will not draw the same conclusion from the same words again.
    assert.equal(reflectionMarks(), 1);
    assert.ok(
      (await core.pulse.changesets({})).changesets
        .filter(change => change.origin === 'sleep')
        .every(change => change.reverted),
    );

    // The narrative that night wrote for the next day never goes live.
    now += DAY;
    assert.equal((await core.self.portrait({})).narrative, '');
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
