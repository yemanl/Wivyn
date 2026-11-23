import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { nodeRow } from '../../testing/memory-node.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from './store.js';

const day = 86400000,
  cap = 128;
async function fixture(cold: number, hot = 0) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-archive-'));
  let now = new Date(2026, 5, 1, 12).getTime(),
    ctx!: ModuleContext,
    modelCalls = 0;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'archive-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  await ctx.use('pulse').whenReady();
  const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'), { readOnly: true });
  const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
  ctx.use('models').complete = async () => {
    modelCalls++;
    throw Error('unexpected_archive_model_call');
  };
  const rows = Array.from({ length: hot + cold }, (_, i) =>
    nodeRow(`${i < hot ? 'hot' : 'cold'}-${String(i < hot ? i : i - hot).padStart(4, '0')}`, {
      kind: 'concept',
      title: 'Synthetic archival record',
      content: 'Synthetic archival evidence.',
      when_to_recall: 'Synthetic archival fixture',
      created_at: now - (i < hot ? 150 : 120) * day + Math.floor(i / 3),
      recent_access: i < hot ? JSON.stringify([now]) : '[]',
    }),
  );
  const seeded = await ctx
    .use('pulse')
    .commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic archival fixture',
      ops: rows.map(row => memoryOp('nodes', row)),
    });
  assert.deepEqual(seeded.rejected, []);
  return {
    ctx,
    db,
    journal,
    now: () => now,
    async night() {
      now += day;
      await ctx.use('pulse').drainDue();
      return ctx.use('pulse').sleeps().at(-1)!;
    },
    archived() {
      return Number(db.prepare("SELECT count(*) AS n FROM nodes WHERE status='archived'").get()!.n);
    },
    async close() {
      assert.equal(modelCalls, 0);
      db.close();
      journal.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('sleep archives all 1000 cold records behind 200 older hot records in oldest-first bounded nights', async () => {
  const f = await fixture(1000, 200);
  try {
    const expected = f.db
      .prepare("SELECT id FROM nodes WHERE id LIKE 'cold-%' ORDER BY created_at,id")
      .all()
      .map(row => row.id);
    for (let night = 1; night <= Math.ceil(1000 / cap); night++) {
      const sleep = await f.night();
      assert.equal(sleep.state, 'completed');
      assert.equal(f.archived(), Math.min(1000, night * cap));
      assert.deepEqual(
        f.db
          .prepare("SELECT id FROM nodes WHERE status='archived' ORDER BY created_at,id")
          .all()
          .map(row => row.id),
        expected.slice(0, night * cap),
      );
      assert.equal(
        f.db.prepare("SELECT count(*) AS n FROM nodes WHERE id LIKE 'hot-%' AND status='active'").get()!.n,
        200,
      );
    }
  } finally {
    await f.close();
  }
});

test('2342-record backlog drains at the nightly cap and whole-night compensation restores complete active rows', async () => {
  const f = await fixture(2342);
  try {
    const before = f.db.prepare('SELECT * FROM nodes ORDER BY created_at,id').all();
    const first = await f.night();
    assert.equal(f.archived(), cap);
    const record = f.journal
      .prepare('SELECT origin,ops FROM changesets WHERE sleep_id=? AND sleep_phase=1')
      .get(String(first.id))!;
    assert.equal(record.origin, 'sleep');
    assert.equal(
      JSON.parse(String(record.ops)).filter((op: { op: string }) => op.op === 'nodes').length,
      cap,
    );
    assert.deepEqual((await f.ctx.use('pulse').revertSleep(String(first.id))).skipped, []);
    assert.deepEqual(f.db.prepare('SELECT * FROM nodes ORDER BY created_at,id').all(), before);
    for (let night = 1; night <= Math.ceil(2342 / cap); night++) {
      const previous = f.archived();
      const sleep = await f.night();
      assert.equal(sleep.state, 'completed');
      assert.equal(f.archived() - previous, Math.min(cap, 2342 - previous));
      assert.equal(f.archived(), Math.min(2342, night * cap));
    }
  } finally {
    await f.close();
  }
});

test('cancelling a yielded archive plan leaves all memory and journal truth unchanged', async () => {
  const f = await fixture(0, 320);
  try {
    const before = f.db.prepare('SELECT * FROM nodes ORDER BY id').all();
    const changesets = f.journal.prepare('SELECT count(*) AS n FROM changesets').get()!.n;
    const controller = new AbortController();
    const pending = f.ctx.use('memory').archive(f.now(), controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(f.db.prepare('SELECT * FROM nodes ORDER BY id').all(), before);
    assert.equal(f.journal.prepare('SELECT count(*) AS n FROM changesets').get()!.n, changesets);
  } finally {
    await f.close();
  }
});

test('archive planning retains the existing strict age and activation predicates without writing truth', async () => {
  const f = await fixture(0);
  try {
    const now = f.now();
    const rows = [
      nodeRow('exactly-90-days', { kind: 'concept', created_at: now - 90 * day }),
      nodeRow('old-unused', { kind: 'concept', created_at: now - 120 * day }),
      nodeRow('old-dormant', {
        kind: 'concept',
        created_at: now - 120 * day,
        recent_access: JSON.stringify([now - 400 * day]),
      }),
      nodeRow('old-hot', {
        kind: 'concept',
        created_at: now - 150 * day,
        recent_access: JSON.stringify([now]),
      }),
      nodeRow('old-superseded', { kind: 'concept', created_at: now - 150 * day, status: 'superseded' }),
      nodeRow('old-archived', { kind: 'concept', created_at: now - 150 * day, status: 'archived' }),
    ];
    assert.deepEqual(
      (
        await f.ctx
          .use('pulse')
          .commit({
            origin: 'owner',
            kind: 'owner_revise',
            summary: 'Synthetic archival predicate boundaries',
            ops: rows.map(row => memoryOp('nodes', row)),
          })
      ).rejected,
      [],
    );
    const before = f.db.prepare('SELECT * FROM nodes ORDER BY id').all();
    const planned = await f.ctx.use('memory').archive(now);
    assert.deepEqual(planned.map(op => JSON.parse(op.id)[0]).sort(), ['old-dormant', 'old-unused']);
    assert.deepEqual(f.db.prepare('SELECT * FROM nodes ORDER BY id').all(), before);
  } finally {
    await f.close();
  }
});
