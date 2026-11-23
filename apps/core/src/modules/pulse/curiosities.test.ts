import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { openCore, gateway, settled, streamed } from '../../testing/core.js';
import { OPEN_CURIOSITY_LIMIT } from './curiosities.js';
import { openMindStore, APPLIED_SCHEMA } from '../../runtime/mind-store.js';
import { rowParticipant } from '../../runtime/mind-rows.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from './log.js';
import { PRESENCE_SCHEMA, presenceTables } from './presence.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-curiosities-'));
  let now = new Date(2026, 9, 1, 12).getTime(),
    ctx!: ModuleContext,
    question = '',
    intensity = 2,
    selected: string | null = null;
  const model = await gateway((body, response) => {
    const input = JSON.stringify(body.messages);
    const text = input.includes('untrustedTurns')
      ? JSON.stringify({
          scene: 'Synthetic queue discussion',
          appraisal: null,
          episodes: [],
          facts: [],
          stances: [],
          expectations: [],
          settled: [],
          ownerState: null,
          concerns: [],
          used: [],
          curiosities: [{ question, intensity }],
        })
      : input.includes('I sort unresolved concerns')
        ? JSON.stringify({ concerns: [], curiosity: selected, presence: null })
        : 'Synthetic foreground answer.';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(text));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-curiosities',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  await ctx.use('pulse').whenReady();
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
  return {
    ctx,
    db,
    core,
    conversationId,
    get now() {
      return now;
    },
    setNow(at: number) {
      now = at;
    },
    select(id: string | null) {
      selected = id;
    },
    count() {
      return Number(
        db.prepare("SELECT count(*) AS n FROM curiosities WHERE status IN ('open','exploring')").get()!.n,
      );
    },
    async propose(text: string, ordinal = 2) {
      question = text;
      intensity = ordinal;
      const requestId = randomUUID();
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId,
        message: 'We discussed a synthetic queue and identified an unresolved question.',
      });
      await settled(core, conversationId);
      now += 30000;
      await ctx.use('pulse').drainDue();
      return requestId;
    },
    async close() {
      db.close();
      await core.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

function row(id: string, at: number, overrides: Record<string, MindValue> = {}): Op {
  return {
    module: 'pulse',
    op: 'curiosities',
    id: JSON.stringify([id]),
    before: null,
    after: {
      id,
      question: `Synthetic question ${id}`,
      origin_conversation: null,
      origin_request: null,
      intensity: 0.5,
      status: 'open',
      exploration: null,
      created_at: at,
      updated_at: at,
      ...overrides,
    },
  };
}

test('sixty days of five daily curiosity proposals stay bounded before and after sleep', async () => {
  const f = await fixture();
  const start = f.now;
  let maximum = 0,
    pressure = 0;
  try {
    for (let day = 0; day < 60; day++) {
      f.setNow(start + day * 86400000);
      for (let batch = 0; batch < 5; batch++) {
        await f.propose(`Synthetic unresolved question ${day} ${batch}?`);
        maximum = Math.max(maximum, f.count());
        pressure = Math.max(pressure, 0.2 * f.count());
        assert.ok(f.count() <= OPEN_CURIOSITY_LIMIT);
      }
      f.setNow(start + day * 86400000 + 12 * 3600000);
      await f.ctx.use('pulse').drainDue();
      assert.equal(f.ctx.use('pulse').sleeps().at(-1)!.state, 'completed');
      assert.ok(f.count() <= OPEN_CURIOSITY_LIMIT);
    }
    assert.equal(maximum, 32);
    assert.equal(pressure, 6.4);
    assert.ok(
      Number(f.db.prepare("SELECT count(*) AS n FROM curiosities WHERE status='dropped'").get()!.n) > 0,
    );
    const created = f.db
      .prepare("SELECT created_at FROM curiosities WHERE status IN ('open','exploring') ORDER BY created_at")
      .all()
      .map(row => Number(row.created_at));
    const middle = Math.floor(created.length / 2),
      median = created.length % 2 ? created[middle]! : (created[middle - 1]! + created[middle]!) / 2;
    const medianAgeDays = (f.now - median) / 86400000;
    assert.ok(medianAgeDays <= 7);
    console.log(
      JSON.stringify({
        issue: 'WIVYN-194',
        days: 60,
        proposals: 300,
        maximumOpen: maximum,
        maximumPressure: pressure,
        medianCreatedAt: new Date(median).toISOString(),
        medianAgeDays,
        realModelRequests: 0,
      }),
    );
  } finally {
    await f.close();
  }
});

test('duplicate normalization rejects an unresolved question without altering the existing record', async () => {
  const f = await fixture();
  try {
    await f.propose('Queue, recovery?');
    await f.propose('  QUEUE recovery！ ');
    assert.equal(f.count(), 1);
    const rejected = f.db
      .prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1")
      .get()!;
    assert.ok(
      JSON.parse(String(rejected.rejected)).some(
        (r: { reason: string }) => r.reason === 'duplicate_curiosity',
      ),
    );
  } finally {
    await f.close();
  }
});

test('phase four drops weakest then oldest, protects its choice and active exploration, and night rollback restores all rows', async () => {
  const f = await fixture();
  try {
    const at = f.now;
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic overfull imported queue',
        ops: [
          ...Array.from({ length: 38 }, (_, i) =>
            row(`q-${String(i).padStart(2, '0')}`, at + i, { intensity: i === 37 ? 0.3 : 0.5 }),
          ),
          row('selected', at - 40 * 86400000, { intensity: 0.5 }),
          row('exploring', at - 40 * 86400000, {
            intensity: 0.1,
            status: 'exploring',
            exploration: 'synthetic-run',
          }),
        ],
      });
    f.select('selected');
    f.setNow(at + 86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.count(), 32);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='selected'").get()!.status, 'open');
    assert.equal(
      f.db.prepare("SELECT status FROM curiosities WHERE id='exploring'").get()!.status,
      'exploring',
    );
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='q-37'").get()!.status, 'dropped');
    for (let i = 0; i < 7; i++)
      assert.equal(
        f.db.prepare('SELECT status FROM curiosities WHERE id=?').get(`q-${String(i).padStart(2, '0')}`)!
          .status,
        'dropped',
      );
    const night = f.ctx.use('pulse').sleeps().at(-1)!;
    await f.ctx.use('pulse').revertSleep(String(night.id));
    assert.equal(f.count(), 40);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM curiosities WHERE status='dropped'").get()!.n, 0);
  } finally {
    await f.close();
  }
});

test('expiry uses more than thirty local dates and excludes previously explored open questions', async () => {
  const f = await fixture();
  try {
    const today = new Date(2026, 10, 15, 12),
      old = new Date(today);
    old.setDate(old.getDate() - 31);
    const boundary = new Date(today);
    boundary.setDate(boundary.getDate() - 30);
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic expiry boundaries',
        ops: [
          row('old', old.getTime()),
          row('boundary', boundary.getTime()),
          row('experienced', old.getTime(), { exploration: 'prior-exploration' }),
        ],
      });
    f.setNow(today.getTime());
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='old'").get()!.status, 'dropped');
    for (const id of ['boundary', 'experienced'])
      assert.equal(f.db.prepare('SELECT status FROM curiosities WHERE id=?').get(id)!.status, 'open');
  } finally {
    await f.close();
  }
});

for (const eraseMind of [false, true])
  test(`strong curiosity replaces the oldest weakest atomically and ${eraseMind ? 'erase rewind restores both rows' : 'remember rewind retains the replacement'}`, async () => {
    const f = await fixture();
    try {
      await f.ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic full weak queue',
          ops: Array.from({ length: 32 }, (_, i) =>
            row(`weak-${String(i).padStart(2, '0')}`, f.now + i, { intensity: 1 / 3 }),
          ),
        });
      const requestId = await f.propose('A new stronger synthetic question?', 3);
      const added = f.db.prepare('SELECT * FROM curiosities WHERE origin_request=?').get(requestId)!;
      assert.ok(added);
      assert.equal(f.count(), 32);
      assert.equal(
        f.db.prepare("SELECT status FROM curiosities WHERE id='weak-00'").get()!.status,
        'dropped',
      );
      const record = f.db
        .prepare("SELECT id,ops FROM changesets WHERE origin='turn' AND request_id=?")
        .get(requestId)!;
      const pair = (JSON.parse(String(record.ops)) as Op[]).filter(op => op.op === 'curiosities');
      assert.equal(pair.length, 2);
      assert.ok(pair[0]!.group);
      assert.equal(pair[0]!.group, pair[1]!.group);
      assert.ok(pair.every(op => op.turn?.requestId === requestId));
      const preview = await f.core.rewind.preview({ conversationId: f.conversationId, requestId });
      await f.core.rewind.apply({
        operationId: randomUUID(),
        conversationId: f.conversationId,
        requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_only',
        eraseMind,
      });
      assert.equal(f.count(), 32);
      assert.equal(
        f.db.prepare("SELECT status FROM curiosities WHERE id='weak-00'").get()!.status,
        eraseMind ? 'open' : 'dropped',
      );
      if (eraseMind)
        assert.equal(f.db.prepare('SELECT * FROM curiosities WHERE id=?').get(String(added.id)), undefined);
      else
        assert.deepEqual(f.db.prepare('SELECT * FROM curiosities WHERE id=?').get(String(added.id)), added);
    } finally {
      await f.close();
    }
  });

test('a weaker new curiosity leaves a full strong queue unchanged', async () => {
  const f = await fixture();
  try {
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic full strong queue',
        ops: Array.from({ length: 32 }, (_, i) => row(`strong-${i}`, f.now + i, { intensity: 1 })),
      });
    const before = f.db.prepare('SELECT * FROM curiosities ORDER BY id').all();
    await f.propose('A weaker synthetic question?', 1);
    assert.deepEqual(f.db.prepare('SELECT * FROM curiosities ORDER BY id').all(), before);
    assert.equal(f.count(), 32);
    assert.ok(
      JSON.parse(
        String(
          f.db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!
            .rejected,
        ),
      ).some((r: { reason: string }) => r.reason === 'curiosity_capacity'),
    );
  } finally {
    await f.close();
  }
});

test('an exploring minimum is protected without raising admission threshold; the next weakest oldest open row is replaced', async () => {
  const f = await fixture();
  try {
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic protected exploration',
        ops: [
          row('active', f.now - 86400000, {
            intensity: 0.1,
            status: 'exploring',
            exploration: 'synthetic-run',
          }),
          ...Array.from({ length: 31 }, (_, i) =>
            row(`open-${String(i).padStart(2, '0')}`, f.now + i, { intensity: 0.5 }),
          ),
        ],
      });
    await f.propose('A current synthetic question while exploration continues?', 1);
    assert.equal(f.count(), 32);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='active'").get()!.status, 'exploring');
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='open-00'").get()!.status, 'dropped');
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='open-01'").get()!.status, 'open');
  } finally {
    await f.close();
  }
});

test('a curiosity replacement group rejects together and a later conflict cannot partially restore an over-cap queue', async () => {
  const f = await fixture();
  try {
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic full queue for atomic conflicts',
        ops: Array.from({ length: 32 }, (_, i) => row(`q-${i}`, f.now + i)),
      });
    const before = f.db.prepare("SELECT * FROM curiosities WHERE id='q-0'").get() as Record<
      string,
      MindValue
    >;
    const dropped = { ...before, status: 'dropped', updated_at: f.now };
    const drop: Op = {
      module: 'pulse',
      op: 'curiosities',
      id: '["q-0"]',
      group: 'replacement-fixture',
      before,
      after: dropped,
    };
    const added = { ...row('replacement', f.now), group: 'replacement-fixture' };
    const invalid = await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Reject the complete stale replacement',
        ops: [{ ...drop, before: { ...before, intensity: 0.9 } }, added],
      });
    assert.equal(invalid.rejected.length, 2);
    assert.ok(invalid.rejected.some(r => r.reason === 'atomic_group_rejected'));
    assert.equal(f.count(), 32);
    assert.equal(f.db.prepare("SELECT * FROM curiosities WHERE id='replacement'").get(), undefined);
    const accepted = await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Accept a complete replacement',
        ops: [drop, added],
      });
    assert.deepEqual(accepted.rejected, []);
    assert.equal(f.count(), 32);
    const current = f.db.prepare("SELECT * FROM curiosities WHERE id='replacement'").get() as Record<
      string,
      MindValue
    >;
    await f.ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Later exploration is a real conflict',
        ops: [
          {
            module: 'pulse',
            op: 'curiosities',
            id: '["replacement"]',
            before: current,
            after: { ...current, status: 'exploring', exploration: 'later-synthetic-run' },
          },
        ],
      });
    const reverted = await f.ctx.use('pulse').revert(accepted.changesetId);
    assert.equal(reverted.skipped.length, 2);
    assert.ok(reverted.skipped.some(r => r.reason === 'atomic_group_conflict'));
    assert.equal(f.count(), 32);
    assert.equal(f.db.prepare("SELECT status FROM curiosities WHERE id='q-0'").get()!.status, 'dropped');
    assert.equal(
      f.db.prepare("SELECT status FROM curiosities WHERE id='replacement'").get()!.status,
      'exploring',
    );
  } finally {
    await f.close();
  }
});

test('selecting one member of a replacement group cannot partially compensate it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-curiosity-partial-'));
  const db = await openMindStore(join(root, 'pulse.sqlite'), [
    `${LOG_SCHEMA}${KIND_SCHEMA}${PRESENCE_SCHEMA}${APPLIED_SCHEMA}`,
  ]);
  const participant = (
    await rowParticipant(db, 'pulse', { curiosities: presenceTables.curiosities }, () => 1000)
  ).participant;
  const log = mindLog(
    db,
    () => [participant],
    () => 1000,
  );
  try {
    log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Original synthetic question',
      ops: [row('original', 1000)],
    });
    const before = db.prepare("SELECT * FROM curiosities WHERE id='original'").get() as Record<
      string,
      MindValue
    >;
    const drop: Op = {
      module: 'pulse',
      op: 'curiosities',
      id: '["original"]',
      group: 'pair',
      before,
      after: { ...before, status: 'dropped' },
    };
    const added = { ...row('replacement', 1000), group: 'pair' };
    const accepted = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'One atomic replacement',
      ops: [drop, added],
    });
    assert.deepEqual(accepted.rejected, []);
    const partial = log.revert(accepted.changesetId, [], [drop]);
    assert.equal(partial.skipped.length, 1);
    assert.equal(partial.skipped[0]!.reason, 'atomic_group_partial');
    assert.equal(db.prepare("SELECT status FROM curiosities WHERE id='original'").get()!.status, 'dropped');
    assert.ok(db.prepare("SELECT * FROM curiosities WHERE id='replacement'").get());
    assert.deepEqual(log.revert(accepted.changesetId).skipped, []);
    assert.equal(db.prepare("SELECT status FROM curiosities WHERE id='original'").get()!.status, 'open');
    assert.equal(db.prepare("SELECT * FROM curiosities WHERE id='replacement'").get(), undefined);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const eraseMind of [false, true])
  test(`ordinary curiosity admission remains ${eraseMind ? 'erased' : 'remembered'} on rewind`, async () => {
    const f = await fixture();
    try {
      const requestId = await f.propose('An ordinary synthetic question below capacity?', 3);
      const added = f.db.prepare('SELECT * FROM curiosities WHERE origin_request=?').get(requestId)!;
      assert.ok(added);
      assert.equal(f.count(), 1);
      const preview = await f.core.rewind.preview({ conversationId: f.conversationId, requestId });
      await f.core.rewind.apply({
        operationId: randomUUID(),
        conversationId: f.conversationId,
        requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_only',
        eraseMind,
      });
      if (eraseMind) {
        assert.equal(f.count(), 0);
        assert.equal(f.db.prepare('SELECT * FROM curiosities WHERE id=?').get(String(added.id)), undefined);
      } else {
        assert.equal(f.count(), 1);
        assert.deepEqual(f.db.prepare('SELECT * FROM curiosities WHERE id=?').get(String(added.id)), added);
      }
    } finally {
      await f.close();
    }
  });
