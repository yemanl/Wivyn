import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';
import { promptConstants } from './prompts.js';

const DAY = 86_400_000;

test('reverting a night from the mind page returns the page and her behaviour to before she slept', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-night-revert-'));
  let now = new Date(2026, 10, 20, 20).getTime();
  let ctx!: ModuleContext;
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
    const pulse = ctx.use('pulse');
    const emotion = ctx.use('emotion');
    await pulse.whenReady();
    const asked = new Set<string>();
    ctx.use('models').complete = async request => {
      if (request.system === promptConstants.review) {
        asked.add('review');
        return JSON.stringify({
          verdicts: [
            { candidate: 'disp-orchard', decision: 'keep', supportingEpisodes: [], opposingEpisodes: [] },
          ],
          dispositions: [],
          autobiography: [],
          relationshipEvents: [],
          narrative: '',
          relationshipSummary: '',
          summaryEpisodes: [],
        });
      }
      if (request.system === promptConstants.waking) {
        asked.add('waking');
        return JSON.stringify({
          concerns: [{ id: 'orchard-concern', status: 'dormant' }],
          curiosity: null,
          presence: {
            text: 'The orchard release check is still pending.',
            source: { kind: 'concern', id: 'orchard-urgent' },
          },
        });
      }
      throw new Error(`unexpected completion prompt: ${request.system}`);
    };

    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed typed facts, disposition and concerns before sleep',
      ops: [
        ...typedFactOps('orchard-1', {
          type: 'workstream',
          record_path: 'workstream/orchard',
          recordName: 'Orchard',
          fact: 'Orchard queue recovery succeeded after worker restart.',
          evidence: { conversationId: 'orchard', requestId: 'recovery' },
          created_at: now - 3 * DAY,
        }),
        {
          module: 'memory',
          op: 'memory_record_evidence',
          id: JSON.stringify(['workstream/orchard', 'name', 'Orchard', 'orchard', 'recovery']),
          before: null,
          after: {
            record_path: 'workstream/orchard', field: 'name', value: 'Orchard',
            conversation_id: 'orchard', request_id: 'recovery', created_at: now - 3 * DAY,
          },
        },
        ...typedFactOps('orchard-exp', {
          type: 'workstream',
          record_path: 'workstream/orchard',
          recordName: 'Orchard',
          fact: 'Orchard maintenance window active until midnight.',
          created_at: now - 2 * DAY,
          evidence: { conversationId: 'orchard', requestId: 'expiry' },
          valid_until: now + 1000,
          includeRecord: false,
        }),
        {
          module: 'self',
          op: 'dispositions',
          id: '["disp-orchard"]',
          before: null,
          after: {
            id: 'disp-orchard',
            kind: 'habit',
            statement: 'I verify orchard recovery logs.',
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: now - 3 * DAY,
            updated_at: now - 3 * DAY,
            last_evidence_at: now - 3 * DAY,
          },
        },
        emotion.concern(
          {
            id: 'orchard-concern',
            status: 'open',
            summary: 'Old orchard cleanup',
            whenToSurface: 'orchard',
          },
          now,
        ),
        emotion.concern(
          {
            id: 'orchard-urgent',
            status: 'open',
            summary: 'Orchard release check',
            whenToSurface: 'orchard',
            horizonAt: now + 1000,
          },
          now,
        ),
      ],
    });
    await pulse.commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-pending-disp-orchard', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: 'disp-orchard', before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
    now += DAY;

    const page = async () => {
      const status = await core.pulse.status({});
      const records = await core.memory.records({});
      return {
        records,
        opened: await Promise.all(records.records.map(rec => core.memory.record({ path: rec.path }))),
        portrait: await core.self.portrait({}),
        concerns: await core.emotion.concerns({}),
        thread: await core.emotion.thread({ days: 30 }),
        presence: await core.pulse.presence({}),
        state: status.state,
        lastSleepAt: status.lastSleepAt,
      };
    };
    const behaviour = () => ({
      recall: ctx.use('memory').recall({ query: 'orchard' }).hits.map(h => h.id),
      prompt: ctx.use('memory').renderTypedMemoryPrompt(),
      ground: ctx.use('self').ground(now),
      digests: ctx
        .contributions('pulse.participant')
        .map(participant => Buffer.from(participant.digest()).toString('hex')),
    });
    const [pageBefore, behaviourBefore] = [await page(), behaviour()];

    await pulse.drainDue();
    const night = pulse.sleeps().at(-1)!;
    assert.equal(night.state, 'completed');
    assert.deepEqual([...asked].sort(), ['review', 'waking']);
    const slept = await page();
    assert.equal(slept.records.records.find(r => r.path === 'workstream/orchard')?.summary, null);
    assert.equal(slept.records.records.find(r => r.path === 'workstream/orchard')?.activeFactCount, 1);
    assert.ok(slept.presence.text);
    assert.ok(slept.lastSleepAt);
    assert.notDeepEqual(slept.concerns, pageBefore.concerns);

    const { changesets } = await core.pulse.changesets({});
    const phases = changesets.filter(change => change.origin === 'sleep' && change.summary.startsWith('Sleep '));
    assert.equal(phases.length, 4);

    // Any phase of the night stands for the whole night on the page.
    const reverted = await core.pulse.revert({ id: phases[1]!.id });
    assert.deepEqual(reverted.skipped, []);
    assert.deepEqual(await page(), pageBefore);
    assert.deepEqual(behaviour(), behaviourBefore);
    assert.ok(
      (await core.pulse.changesets({})).changesets
        .filter(change => change.origin === 'sleep' && change.summary.startsWith('Sleep '))
        .every(change => change.reverted),
    );
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
