import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import type { Op, Rejection } from '../../runtime/mind.js';
import { localDay } from '../../runtime/local-day.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('self and pulse contracts page safe views, acknowledge presence separately and compensate a whole sleep', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-self-pulse-views-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: ModuleContext;
  const options = {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-self-pulse',
        start() {
          ctx = c;
        },
      })),
    ],
  };
  let core = await openCore(root, options);
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const pulse = ctx.use('pulse'),
      live = localDay(now).nextStart;
    const ops: Op[] = Array.from({ length: 120 }, (_, i) => ({
      module: 'self',
      op: 'dispositions',
      id: JSON.stringify([`held-${String(i).padStart(3, '0')}`]),
      before: null,
      after: {
        id: `held-${String(i).padStart(3, '0')}`,
        kind: 'value',
        statement: 'A synthetic held preference',
        strength: 0.8,
        status: 'held',
        support: '[]',
        counter: '[]',
        first_seen: now,
        updated_at: now,
        last_evidence_at: now,
      },
    }));
    ops.push(
      {
        module: 'self',
        op: 'narrative',
        id: '[1]',
        before: null,
        after: {
          id: 1,
          text: 'A supported synthetic narrative.',
          generation: 1,
          live_from: live,
          updated_at: now,
        },
      },
      {
        module: 'self',
        op: 'relationship',
        id: '[1]',
        before: null,
        after: {
          id: 1,
          trust: 0.137,
          ease: -0.249,
          resonance: 0.361,
          summary: 'A synthetic relationship summary.',
          live_from: live,
          updated_at: now,
        },
      },
    );
    const rejected: Rejection[] = Array.from({ length: 120 }, (_, i) => ({
      op: {
        module: 'emotion',
        op: 'appraisals',
        id: `rejected-${i}`,
        before: null,
        after: { valence: 0.923, arousal: 0.812 },
      },
      reason: 'synthetic_rejection',
    }));
    const created = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic safe-view fixture',
      ops,
      rejected,
    });
    assert.equal(created.rejected.length, 120);
    const count = () => Number(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n),
      before = count();
    const portrait = await core.self.portrait({});
    assert.equal(portrait.narrative, 'A supported synthetic narrative.');
    assert.equal(portrait.dispositions.length, 100);
    assert.equal((await core.self.portrait({ cursor: portrait.next! })).dispositions.length, 20);
    const detail = await core.pulse.changeset({ id: created.changesetId });
    assert.equal(detail.ops.length, 100);
    assert.ok(detail.nextOps);
    assert.equal(detail.rejected.length, 100);
    assert.ok(detail.nextRejected);
    assert.equal(
      (await core.pulse.changeset({ id: created.changesetId, opsCursor: detail.nextOps! })).ops.length,
      22,
    );
    assert.equal(
      (await core.pulse.changeset({ id: created.changesetId, rejectedCursor: detail.nextRejected! })).rejected
        .length,
      20,
    );
    assert.doesNotMatch(
      JSON.stringify(detail),
      /0\.923|0\.812|0\.137|-0\.249|0\.361|"(?:valence|arousal|strength|trust|ease|resonance)"/,
    );
    assert.deepEqual(await core.pulse.presence({}), { text: null, composedAt: null });
    assert.equal((await core.pulse.status({})).state, 'awake');
    assert.deepEqual((await core.pulse.settings({})).budget, { perRunTokens: 80000, dailyTokens: 300000 });
    assert.equal(count(), before, 'read contracts must not write mind state');
    await core.pulse.settings({ budget: { perRunTokens: 40000, dailyTokens: 100000 } });
    assert.equal(count(), before + 1);
    await assert.rejects(
      core.pulse.settings({ budget: { perRunTokens: 0, dailyTokens: 100000 } }),
      /invalid_input/,
    );
    const original = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Conflict source',
      ops: [memoryOp('nodes', nodeRow('conflict', { kind: 'concept' }))],
    });
    await core.memory.revise({ id: 'conflict', content: 'Later synthetic edit' });
    const skipped = await core.pulse.revert({ id: original.changesetId });
    assert.equal(skipped.skipped[0]!.reason, 'changed_after_changeset');
    assert.equal(skipped.nextSkipped, null);
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Due waking source',
      ops: [
        ctx
          .use('emotion')
          .concern(
            { id: 'due', status: 'open', summary: 'An unresolved synthetic result', horizonAt: now - 1 },
            now,
          ),
      ],
    });
    ctx.use('models').complete = async () =>
      JSON.stringify({
        concerns: [],
        curiosity: null,
        presence: { text: 'The synthetic result remains open.', source: { kind: 'concern', id: 'due' } },
      });
    now += 86400000;
    await pulse.drainDue();
    assert.equal((await core.self.portrait({})).narrative, 'A supported synthetic narrative.');
    const status = await core.pulse.status({});
    assert.equal(status.lastSleepAt, new Date(now).toISOString());
    assert.equal(status.state, 'awake');
    const night = pulse.sleeps()[0]!,
      phase = String(
        db.prepare('SELECT id FROM changesets WHERE sleep_id=? AND sleep_phase=4').get(String(night.id))!.id,
      );
    assert.ok((await core.pulse.presence({})).text);
    const undone = await core.pulse.revert({ id: phase });
    assert.deepEqual(undone.skipped, []);
    assert.equal((await core.pulse.status({})).lastSleepAt, null);
    assert.equal(pulse.sleeps()[0]!.state, 'reverted');
    assert.equal((await core.pulse.presence({})).text, null);
    for (const row of db.prepare('SELECT id FROM changesets WHERE sleep_id=?').all(String(night.id)))
      assert.equal((await core.pulse.changeset({ id: String(row.id) })).reverted, true);
    now += 86400000;
    await pulse.drainDue();
    const waking = await core.pulse.presence({});
    assert.ok(waking.text);
    const readAt = count();
    await core.pulse.presence({});
    assert.equal(count(), readAt);
    await core.pulse.presenceShown({ composedAt: waking.composedAt! });
    assert.equal((await core.pulse.presence({})).text, null);
    const put = db.prepare("INSERT INTO events VALUES (?,'tamper',?,?)");
    for (let i = 0; i < 120; i++)
      put.run(`event-${i}`, JSON.stringify({ reason: 'synthetic', valence: 0.777, trust: 0.666 }), now + i);
    const events = await core.pulse.status({});
    assert.equal(events.events.length, 100);
    assert.equal((await core.pulse.status({ cursor: events.nextEvents! })).events.length, 20);
    assert.doesNotMatch(JSON.stringify(events), /0\.777|0\.666/);
    for (let i = 0; i < 120; i++)
      await pulse.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: `Synthetic timeline ${i}`,
        ops: [],
      });
    let cursor: string | undefined;
    const ids: string[] = [];
    do {
      const page = await core.pulse.changesets({ ...(cursor ? { cursor } : {}) });
      ids.push(...page.changesets.map(row => row.id));
      cursor = page.next ?? undefined;
    } while (cursor);
    assert.equal(ids.length, count());
    assert.equal(new Set(ids).size, count());
    await assert.rejects(core.self.portrait({ cursor: events.nextEvents! }), /invalid_cursor/);
    assert.ok(core.events.some(event => event.module === 'self' && event.event === 'changed'));
    assert.ok(core.events.some(event => event.module === 'pulse' && event.event === 'changed'));
    await core.close();
    core = await openCore(root, options);
    assert.equal((await core.pulse.presence({})).text, null);
    assert.deepEqual((await core.pulse.settings({})).budget, { perRunTokens: 40000, dailyTokens: 100000 });
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
