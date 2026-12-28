import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { openCore, gateway, streamed, settled, until } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from '../memory/store.js';
import { typedFactOps } from '../../testing/memory-node.js';
import { SLEEP_COOLDOWN_MS, SLEEP_IDLE_MS } from './sleep.js';
const pressure = (at: number) =>
  Array.from({ length: 3 }, (_, i) =>
    typedFactOps(`pressure-${i}`, { created_at: at }),
  ).flat();

test('sleep requires idle pressure or local crossing, drains introspection and yields only at a phase boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-'));
  let now = 1000,
    ctx!: ModuleContext;
  let release!: () => void,
    entered = false,
    hold = true;
  const called: number[] = [];
  const model = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Synthetic answer'));
  });
  const extra = [
    defineModule(c => ({
      name: 'fixture-sleep',
      start() {
        ctx = c;
      },
      contributes: {
        'pulse.sleep': [1, 2, 3, 4].map(phase => ({
          phase: phase as 1 | 2 | 3 | 4,
          async plan() {
            called.push(phase);
            if (phase === 1 && hold) {
              entered = true;
              await new Promise<void>(resolve => {
                release = resolve;
              });
            }
            return { ops: [] };
          },
        })),
      },
    })),
  ];
  let core = await openCore(root, { env: model.env(), now: () => now, extra });
  try {
    const pulse = ctx.use('pulse');
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Pressure fixture',
      ops: pressure(now),
    });
    now += SLEEP_IDLE_MS - 1;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 0);
    now++;
    const draining = pulse.drainDue();
    await until(() => entered);
    const conversationId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: '好',
    });
    await until(() => ctx.use('conversations').isWorking(conversationId));
    release();
    await draining;
    await settled(core, conversationId);
    assert.deepEqual(called, [1]);
    assert.equal(pulse.sleeps()[0]!.phase, 1);
    // Restart does not turn downtime into an idle interval.
    await core.close();
    hold = false;
    now += 1200000;
    core = await openCore(root, { env: model.env(), now: () => now, extra });
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps()[0]!.phase, 1);
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.deepEqual(called, [1, 2, 3, 4]);
    assert.equal(ctx.use('pulse').sleeps()[0]!.state, 'completed');
    assert.equal((ctx.use('pulse').sleeps()[0]!.changesets as unknown[]).length, 4);
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps().length, 1);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    assert.equal(
      db.prepare("SELECT conversation_id FROM jobs WHERE kind='sleep'").get()!.conversation_id,
      null,
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='introspect' AND state='done'").get()!.n,
      1,
    );
    db.close();
  } finally {
    release?.();
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('night rollback restores all participant truth including objects changed by successive phases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-revert-'));
  let now = 1000,
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-sleep-ops',
        start() {
          ctx = c;
        },
        contributes: {
          'pulse.sleep': [1, 2, 3, 4].map(phase => ({
            phase: phase as 1 | 2 | 3 | 4,
            async plan() {
              return {
                ops: [
                  ...typedFactOps(`sleep-${phase}`, { created_at: now }),
                  c
                    .use('self')
                    .expect(
                      {
                        about: 'world',
                        claim: `Synthetic expectation ${phase}`,
                        confidence: 1,
                        settleBy: new Date(now + 86400000).toISOString(),
                      },
                      { conversationId: 'synthetic', requestId: `phase-${phase}` },
                      now,
                    ),
                  c
                    .use('emotion')
                    .concern({ id: `sleep-${phase}`, status: 'open', summary: 'Synthetic concern' }, now),
                  {
                    module: 'pulse' as const,
                    op: 'workspace',
                    id: '["sleep-shared"]',
                    before:
                      phase === 1
                        ? null
                        : {
                            conversation_id: 'sleep-shared',
                            scene: `Synthetic phase ${phase - 1}`,
                            updated_at: now,
                          },
                    after: {
                      conversation_id: 'sleep-shared',
                      scene: `Synthetic phase ${phase}`,
                      updated_at: now,
                    },
                  },
                ],
              };
            },
          })),
        },
      })),
    ],
  });
  try {
    await ctx
      .use('pulse')
      .commit({ origin: 'owner', kind: 'owner_revise', summary: 'Pressure', ops: pressure(now) });
    const before = ctx.contributions('pulse.participant').map(p => Buffer.from(p.digest()).toString('hex'));
    now += 1200000;
    await ctx.use('pulse').drainDue();
    const night = ctx.use('pulse').sleeps()[0]!;
    const reverted = await ctx.use('pulse').revertSleep(String(night.id));
    assert.deepEqual(reverted.skipped, []);
    assert.deepEqual(
      ctx.contributions('pulse.participant').map(p => Buffer.from(p.digest()).toString('hex')),
      before,
    );
    assert.equal(ctx.use('pulse').sleeps()[0]!.state, 'reverted');
    assert.deepEqual((await ctx.use('pulse').revertSleep(String(night.id))).skipped, []);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const mode of ['phase', 'rollback'])
  test(`SIGKILL during sleep ${mode} resumes exactly once`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-crash-'));
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/sleep-crash.ts', root, mode],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
        let errors = '';
        child.stderr.on('data', data => {
          errors += data;
        });
        child.on('error', reject);
        child.on('exit', (code, signal) =>
          signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
        );
      });
      let now = 2401000,
        ctx!: ModuleContext;
      const core = await openCore(root, {
        env: {},
        now: () => now,
        extra: [
          defineModule(c => ({
            name: 'fixture-recover',
            start() {
              ctx = c;
            },
          })),
        ],
      });
      try {
        await ctx.use('pulse').whenReady();
        if (mode === 'phase') {
          now += 1200000;
          await ctx.use('pulse').drainDue();
        }
        const row = ctx.use('pulse').sleeps()[0]!;
        assert.equal(row.state, mode === 'phase' ? 'completed' : 'reverted');
        assert.equal((row.changesets as unknown[]).length, 4);
        const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
        if (mode === 'rollback')
          assert.equal(
            db.prepare('SELECT count(*) AS n FROM changesets WHERE reverts IS NOT NULL').get()!.n,
            4,
          );
        db.close();
      } finally {
        await core.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

test('cross-midnight completion consumes its start date and old episodes do not keep pressure high', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-calendar-'));
  let now = new Date(2026, 2, 7, 23, 39).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-crossing',
        start() {
          ctx = c;
        },
        contributes: {
          'pulse.sleep': [
            {
              phase: 1,
              async plan() {
                now += 120000;
                return { ops: [] };
              },
            },
          ],
        },
      })),
    ],
  });
  try {
    await ctx
      .use('pulse')
      .commit({ origin: 'owner', kind: 'owner_revise', summary: 'Pressure', ops: pressure(now) });
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps()[0]!.day, '2026-03-07');
    assert.equal(ctx.use('pulse').sleeps()[0]!.state, 'completed');
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps().length, 1);
    now = new Date(2026, 2, 9, 0, 1).getTime();
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps().length, 2);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('sleep compensation skips and reports a later foreground edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-conflict-'));
  let now = 1000,
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-conflict',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse');
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Pressure and expiring fact',
      ops: [
        ...pressure(now),
        ...typedFactOps('sleep-node', { created_at: now, valid_until: now + 600_000 }),
      ],
    });
    now += 1200000;
    await pulse.drainDue();
    const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    const row = db.prepare("SELECT * FROM memory_facts WHERE id='sleep-node'").get()!;
    db.close();
    assert.equal(row.status, 'forgotten', 'phase 1 must expire fact past valid_until');
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Later edit',
      ops: [
        memoryOp(
          'memory_facts',
          { ...row, status: 'active', forgotten_at: null, forget_reason: null, confidence: 0.4 } as never,
          row as never,
        ),
      ],
    });
    const result = await pulse.revertSleep(String(pulse.sleeps()[0]!.id));
    assert.ok(result.skipped.some(item => item.reason === 'changed_after_changeset'));
    assert.equal(ctx.use('memory').recall({ path: 'workstream/sleep-node' }).hits[0]!.confidence, 0.4);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('sleep retries a model outage then commits malformed phase outputs and finishes the night', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-retry-'));
  let now = 1000,
    ctx!: ModuleContext,
    calls = 0;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-sleep-retry',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic evidence',
        ops: [
          ...Array.from({ length: 3 }, (_, i) =>
            typedFactOps(`retry-${i}`, {
              created_at: now,
              evidence: { conversationId: `synthetic-${i}`, requestId: `synthetic-${i}`, quote: 'Synthetic quote' },
            }),
          ).flat(),
          {
            module: 'self',
            op: 'dispositions',
            id: '["disp-retry"]',
            before: null,
            after: {
              id: 'disp-retry',
              kind: 'habit',
              statement: 'I finish retries cleanly.',
              strength: 0.7,
              status: 'held',
              support: '[]',
              counter: '[]',
              first_seen: now,
              updated_at: now,
              last_evidence_at: now,
            },
          },
        ],
      });
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-pending-disp-retry', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: 'disp-retry', before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
    // Keep outage recovery and root-shape rejection independent of JSON format retries.
    ctx.use('models').complete = async () => {
      calls++;
      if (calls === 1) throw new Error('synthetic unavailable');
      return 'null';
    };
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps()[0]!.state, 'sleeping');
    // Phase 1 (typed consolidation) is deterministic and completes without a model call; phase 2 hits outage.
    assert.equal(ctx.use('pulse').sleeps()[0]!.phase, 1);
    now += 29999;
    await ctx.use('pulse').drainDue();
    assert.equal(calls, 1);
    now++;
    await ctx.use('pulse').drainDue();
    assert.equal(ctx.use('pulse').sleeps()[0]!.state, 'completed');
    assert.equal(calls, 2);
    const records = db
      .prepare('SELECT sleep_phase,rejected FROM changesets WHERE sleep_id=? ORDER BY sleep_phase')
      .all(String(ctx.use('pulse').sleeps()[0]!.id));
    assert.equal(records.length, 4);
    assert.equal(JSON.parse(String(records[0]!.rejected)).length, 0);
    assert.equal(JSON.parse(String(records[1]!.rejected)).length, 1);
  } finally {
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('sleep allows multiple same-day cycles after cooldown when pressure is met', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-cooldown-'));
  let now = new Date(2026, 10, 20, 10, 0).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-sleep-cooldown',
        start() {
          ctx = c;
        },
        contributes: {
          'pulse.sleep': [1, 2, 3, 4].map(phase => ({
            phase: phase as 1 | 2 | 3 | 4,
            async plan() {
              return { ops: [] };
            },
          })),
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse');
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Batch 1', ops: pressure(now) });
    now += SLEEP_IDLE_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 1);
    // New pressure during cooldown does not trigger a second sleep yet.
    now += 60_000;
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Batch 2',
      ops: Array.from({ length: 3 }, (_, i) =>
        typedFactOps(`pressure-b2-${i}`, { created_at: now }),
      ).flat(),
    });
    now += SLEEP_IDLE_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 1);
    // Once cooldown has elapsed and idle, second same-day sleep runs.
    now += SLEEP_COOLDOWN_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 2);
    assert.equal(pulse.sleeps()[0]!.day, pulse.sleeps()[1]!.day);
    // After cooldown with no new pressure, no third sleep runs on the same day.
    now += SLEEP_COOLDOWN_MS + SLEEP_IDLE_MS;
    await ctx.use('pulse').drainDue();
    assert.equal(pulse.sleeps().length, 2);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('standing concerns and curiosities alone never trigger sleep and their pressure contribution is capped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-standing-'));
  let now = new Date(2026, 10, 20, 10, 0).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-sleep-standing',
        start() {
          ctx = c;
        },
        contributes: {
          'pulse.sleep': [1, 2, 3, 4].map(phase => ({
            phase: phase as 1 | 2 | 3 | 4,
            async plan() {
              return { ops: [] };
            },
          })),
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse');
    // 6 open concerns (raw 3.0) + 10 open curiosities (raw 2.0) = 5.0 raw standing pressure, but zero new episodes.
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Standing concerns and curiosities',
      ops: [
        ...Array.from({ length: 6 }, (_, i) =>
          ctx
            .use('emotion')
            .concern({ id: `standing-concern-${i}`, status: 'open', summary: `Concern ${i}` }, now),
        ),
        ...Array.from({ length: 10 }, (_, i) => ({
          module: 'pulse' as const,
          op: 'curiosities',
          id: `["standing-curiosity-${i}"]`,
          before: null,
          after: {
            id: `standing-curiosity-${i}`,
            question: `Question ${i}`,
            origin_conversation: null,
            origin_request: null,
            intensity: 0.7,
            status: 'open',
            exploration: null,
            created_at: now,
            updated_at: now,
          },
        })),
      ],
    });
    // Repeated same-day cooldown intervals never trigger sleep when there are no new unconsolidated episodes.
    now += SLEEP_IDLE_MS + SLEEP_COOLDOWN_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 0);
    now += SLEEP_COOLDOWN_MS * 4;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 0);
    // Establish a same-day baseline sleep via manual trigger, then verify standing pressure alone stays idle after cooldown.
    const baseline = await core.pulse.sleep({});
    await until(() => pulse.sleeps().some(s => s.id === baseline.sleepId && s.state === 'completed'));
    now += SLEEP_COOLDOWN_MS + SLEEP_IDLE_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 1);
    // A tiny episode on the same day stays below 3 because standing pressure is capped at 1.0 (0.5 + 1.0 < 3).
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Small note after sleep',
      ops: typedFactOps('after-sleep-small', { created_at: now }),
    });
    now += SLEEP_IDLE_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 1);
    // Adding one more unconsolidated fact (2 + 1.0 standing = 3.0) triggers sleep.
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Enough new facts',
      ops: typedFactOps('after-sleep-more-1', { created_at: now }),
    });
    now += SLEEP_IDLE_MS;
    await pulse.drainDue();
    assert.equal(pulse.sleeps().length, 2);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('manual pulse.sleep bypasses idle/cooldown/pressure, is idempotent while sleeping, and rejects when a conversation is active', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-manual-'));
  let now = new Date(2026, 10, 20, 14, 0).getTime(),
    ctx!: ModuleContext;
  let releaseModel: (() => void) | undefined;
  const model = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    releaseModel = () => res.end(streamed('Done'));
  });
  const called: number[] = [];
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-manual-sleep',
        start() {
          ctx = c;
        },
        contributes: {
          'pulse.sleep': [1, 2, 3, 4].map(phase => ({
            phase: phase as 1 | 2 | 3 | 4,
            async plan() {
              called.push(phase);
              return { ops: [] };
            },
          })),
        },
      })),
    ],
  });
  try {
    const pulse = ctx.use('pulse');
    await pulse.whenReady();
    // Active foreground conversation blocks manual sleep with sleep_busy.
    const conversationId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: '好',
    });
    await until(() => ctx.use('conversations').isWorking(conversationId) && Boolean(releaseModel));
    await assert.rejects(
      () => core.pulse.sleep({}),
      (err: any) => err?.code === 'sleep_busy',
    );
    releaseModel!();
    await settled(core, conversationId);
    // Immediately after conversation settles (no idle wait, no pressure), manual sleep starts and runs to completion.
    const first = await core.pulse.sleep({});
    assert.equal(first.status, 'started');
    const second = await core.pulse.sleep({});
    assert.equal(second.sleepId, first.sleepId);
    await until(() => pulse.sleeps().some(s => s.id === first.sleepId && s.state === 'completed'));
    assert.deepEqual(called, [1, 2, 3, 4]);
    // Immediately triggering again bypasses cooldown and starts a second sleep cycle.
    called.length = 0;
    const third = await core.pulse.sleep({});
    assert.equal(third.status, 'started');
    assert.notEqual(third.sleepId, first.sleepId);
    await until(() => pulse.sleeps().some(s => s.id === third.sleepId && s.state === 'completed'));
    assert.deepEqual(called, [1, 2, 3, 4]);
  } finally {
    releaseModel?.();
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
