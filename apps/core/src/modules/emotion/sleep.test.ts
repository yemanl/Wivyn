import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openEmotionStore, drives } from './store.js';
import { emotionSleep } from './sleep.js';
import { localDay } from '../../runtime/local-day.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from '../pulse/log.js';
for (const seed of [160, 827, 9201])
  test(`seed ${seed}: daily/monthly movement, sensitivity bounds and conserved total over 90 local days`, async t => {
    const previous = process.env.TZ;
    process.env.TZ = 'America/New_York';
    t.after(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });
    const root = await mkdtemp(join(tmpdir(), 'wivyn-emotion-sleep-'));
    let now = new Date(2026, 9, 1, 12).getTime(),
      state = seed;
    const rng = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const store = await openEmotionStore(root, () => now),
      journal = await openMindStore(join(root, 'journal.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
    const log = mindLog(
        journal,
        () => [store.participant],
        () => now,
      ),
      sleep = emotionSleep(store.db);
    const daily = new Map<string, number[]>(),
      monthly = new Map<string, number[]>();
    try {
      for (let day = 0; day < 90; day++) {
        now = new Date(2026, 9, 1 + day, 12).getTime();
        const sign = rng() < 0.5 ? -1 : 1;
        store.db
          .prepare('INSERT INTO mood_samples VALUES (?,?,?,?)')
          .run(now, sign * rng(), sign * rng(), sign * rng());
        const appraisal = store.appraise(
          {
            turn: { conversationId: 'synthetic', requestId: String(day) },
            from: store.moodAt(now),
            novelty: 0,
            agency: 0,
            relational: 0,
            drives: {
              competence: 2,
              coherence: -2,
              connection: day % 2 ? 2 : -2,
              autonomy: day % 2 ? -2 : 2,
            },
            felt: 'Synthetic sample',
          },
          now + 1,
        );
        log.commit({
          origin: 'turn',
          kind: 'introspect',
          turn: { conversationId: 'synthetic', requestId: String(day) },
          summary: 'Synthetic appraisal',
          ops: appraisal,
        });
        for (let pass = 0; pass < 2; pass++) {
          now += 3600000;
          const before = store.db.prepare('SELECT * FROM temperament').get()!;
          const prior = drives.map(name =>
            Number(store.db.prepare('SELECT sensitivity FROM drives WHERE name=?').get(name)!.sensitivity),
          );
          const result = log.commit({
            origin: 'sleep',
            kind: 'sleep_consolidate',
            summary: 'Synthetic adaptation',
            ops: sleep.plan(now, `fixture-${day}-${pass}`),
          });
          assert.deepEqual(result.rejected, []);
          const after = store.db.prepare('SELECT * FROM temperament').get()!;
          const next = drives.map(name =>
            Number(store.db.prepare('SELECT sensitivity FROM drives WHERE name=?').get(name)!.sensitivity),
          );
          assert.ok(Math.abs(next.reduce((sum, value) => sum + value, 0) - 4) < 1e-12);
          assert.ok(next.every(value => value >= 0.6 && value <= 1.4));
          const changes = ['valence', 'arousal', 'dominance'].map(dim =>
            Math.abs(Number(after[dim]) - Number(before[dim])),
          );
          const dayKey = localDay(now).date,
            monthKey = dayKey.slice(0, 7);
          const today = daily.get(dayKey) ?? [0, 0, 0],
            month = monthly.get(monthKey) ?? Array<number>(7).fill(0);
          for (let i = 0; i < 3; i++) {
            today[i]! += changes[i]!;
            month[i]! += changes[i]!;
            assert.ok(today[i]! <= 0.02 + 1e-12);
            assert.ok(month[i]! <= 0.1 + 1e-12);
          }
          for (let i = 0; i < 4; i++) {
            month[i + 3]! += Math.abs(next[i]! - prior[i]!);
            assert.ok(month[i + 3]! <= 0.1 + 1e-12);
          }
          daily.set(dayKey, today);
          monthly.set(monthKey, month);
        }
      }
      assert.equal(daily.size, 90);
    } finally {
      await log.close();
      store.close();
      journal.close();
      await rm(root, { recursive: true, force: true });
    }
  });

test('single extreme event cannot move baseline; flat input raises gain and high variance lowers it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-gain-'));
  try {
    for (const profile of ['extreme', 'flat', 'variable'] as const) {
      const now = new Date(2026, 10, 20, 12).getTime(),
        store = await openEmotionStore(join(root, profile), () => now);
      try {
        for (let i = 0; i < (profile === 'extreme' ? 1 : 6); i++)
          store.db
            .prepare('INSERT INTO mood_samples VALUES (?,?,?,?)')
            .run(
              now - i * 86400000,
              profile === 'flat' ? 0 : profile === 'extreme' ? 1 : i % 2 ? 1 : -1,
              0,
              0,
            );
        const ops = emotionSleep(store.db).plan(now, 'synthetic-step');
        const row = ops.find(op => op.op === 'temperament')!.after as { valence: number; gain: number };
        if (profile === 'extreme') assert.equal(row.valence, 0);
        if (profile === 'flat') assert.ok(row.gain > 1);
        if (profile === 'variable') assert.ok(row.gain < 1);
        const basis = JSON.parse(
          String((ops.find(op => op.op === 'temperament_history')!.after as { basis: string }).basis),
        );
        assert.equal(basis.activeDays, profile === 'extreme' ? 1 : 6);
      } finally {
        store.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('real sleep phase three journals its basis, decays replayed arousal only and makes no model call', async () => {
  const { openCore } = await import('../../testing/core.js');
  const { defineModule } = await import('../../runtime/module.js');
  const { memoryOp } = await import('../memory/store.js');
  const { nodeRow } = await import('../../testing/memory-node.js');
  const { DatabaseSync } = await import('node:sqlite');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sleep-emotion-integration-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-emotion-sleep',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const ops = [];
    for (let i = 0; i < 5; i++)
      ops.push(
        ...ctx
          .use('emotion')
          .settle(
            { valence: 0.5, arousal: 0, dominance: 0, felt: null, at: now - i * 86400000 },
            now - i * 86400000,
          ),
      );
    for (let i = 0; i < 3; i++)
      ops.push(
        memoryOp(
          'nodes',
          nodeRow(`episode-${i}`, { created_at: now, salience: 1, arousal: 0.8, valence: -0.3 }),
        ),
        memoryOp('evidence', {
          node_id: `episode-${i}`,
          conversation_id: `c-${i}`,
          request_id: `r-${i}`,
          role: 'owner',
          quote: 'Synthetic quote',
          start: 0,
          end: 15,
        }),
      );
    // Separate commits preserve chronological mood samples without duplicate-object proposals.
    for (const op of ops)
      await ctx
        .use('pulse')
        .commit({ origin: 'owner', kind: 'owner_revise', summary: 'Synthetic source state', ops: [op] });
    const calls: string[] = [];
    ctx.use('models').complete = async request => {
      calls.push(request.system);
      return JSON.stringify({ reflections: [] });
    };
    now += 1200000;
    await ctx.use('pulse').drainDue();
    assert.equal(calls.length, 2);
    assert.ok(calls.every(system => !system.includes('temperament_history')));
    const node = ctx.use('memory').nodes(['episode-0'])[0]!;
    assert.ok(Math.abs(node.arousal - 0.72) < 1e-12);
    assert.equal(node.valence, -0.3);
    const db = new DatabaseSync(join(root, 'data/modules/emotion/emotion.sqlite')),
      journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const row = db.prepare('SELECT * FROM temperament_history').get()!;
    assert.equal(JSON.parse(String(row.basis)).activeDays, 5);
    assert.ok(Number(row.valence) > 0);
    assert.equal(
      journal.prepare('SELECT sleep_phase FROM changesets WHERE id=?').get(String(row.changeset_id))!
        .sleep_phase,
      3,
    );
    db.close();
    journal.close();
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a skipped local midnight cannot shift the 14-day or monthly budget boundaries', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/Santiago';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-midnight-dst-')),
    now = new Date(2026, 8, 6, 12).getTime(),
    store = await openEmotionStore(root, () => now);
  try {
    for (let i = 0; i < 6; i++)
      store.db
        .prepare('INSERT INTO mood_samples VALUES (?,?,?,?)')
        .run(new Date(2026, 8, 6 - i, 12).getTime(), 1, 0, 0);
    store.db.exec('UPDATE temperament SET valence=0.1');
    store.db
      .prepare('INSERT INTO temperament_history VALUES (?,?,?,?,?,?,?)')
      .run(
        new Date(2026, 8, 1, 0, 30).getTime(),
        0.1,
        0,
        0,
        1,
        'synthetic-previous-step',
        JSON.stringify({ delta: { valence: 0.1 } }),
      );
    const ops = emotionSleep(store.db).plan(now, 'synthetic-current-step');
    const basis = JSON.parse(
      String((ops.find(op => op.op === 'temperament_history')!.after as { basis: string }).basis),
    );
    assert.equal(basis.windowStart, new Date(2026, 7, 24, 0).getTime());
    assert.equal((ops.find(op => op.op === 'temperament')!.after as { valence: number }).valence, 0.1);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
