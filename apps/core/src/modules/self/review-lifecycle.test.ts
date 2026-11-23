import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { promptConstants } from '../pulse/prompts.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from '../pulse/consolidation.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { rowParticipant } from '../../runtime/mind-rows.js';
import { LOG_SCHEMA, KIND_SCHEMA, mindLog } from '../pulse/log.js';
import { SELF_SCHEMA } from './schema.js';
import { openSelfStore } from './store.js';
import { selfReview } from './review.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-lifecycle-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-review-lifecycle',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
  await ctx.use('pulse').whenReady();
  return {
    ctx,
    db,
    journal,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    async commit(ops: readonly Op[]) {
      const result = await ctx
        .use('pulse')
        .commit({ origin: 'owner', kind: 'owner_revise', summary: 'Synthetic review lifecycle', ops });
      assert.deepEqual(result.rejected, []);
    },
    async close() {
      journal.close();
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const disposition = (id: string, at: number, extra: Record<string, MindValue> = {}): Op => ({
  module: 'self',
  op: 'dispositions',
  id: JSON.stringify([id]),
  before: null,
  after: {
    id,
    kind: 'habit',
    statement: `Preference ${id}`,
    strength: 0.5,
    status: 'candidate',
    support: '[]',
    counter: '[]',
    first_seen: at,
    updated_at: at,
    last_evidence_at: at,
    ...extra,
  },
});
const episode = (id: string, at: number, content = 'Synthetic independent episode'): Op[] => [
  memoryOp('nodes', nodeRow(id, { title: id, content, when_to_recall: id, created_at: at, salience: 1 })),
  memoryOp('evidence', {
    node_id: id,
    conversation_id: `conversation-${id}`,
    request_id: `request-${id}`,
    role: 'owner',
    quote: content,
    start: 0,
    end: content.length,
  }),
];

test('three local nights merge normalized statements and union evidence into one held disposition', async () => {
  const f = await fixture();
  let night = 0;
  try {
    const statements = ['I check durable queues.', '  i CHECK durable queues! ', 'I check durable   queues'];
    f.ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      const data = JSON.parse(request.input),
        id = `source-${night}`;
      return JSON.stringify({
        verdicts: data.candidates.map((c: { id: string }) => ({
          candidate: c.id,
          decision: 'keep',
          supportingEpisodes: data.episodes.map((e: { id: string }) => e.id),
          opposingEpisodes: [],
        })),
        dispositions: [{ candidate: id, kind: 'habit', statement: statements[night], episodes: [id] }],
      });
    };
    for (night = 0; night < 3; night++) {
      f.advance(1);
      await f.commit(episode(`source-${night}`, f.now));
      f.advance(86400000 + 1200000);
      await f.ctx.use('pulse').drainDue();
      const rows = f.db.prepare('SELECT * FROM dispositions').all();
      assert.equal(rows.length, 1);
      assert.deepEqual(
        JSON.parse(String(rows[0]!.support)),
        Array.from({ length: night + 1 }, (_, i) => `source-${i}`),
      );
      assert.equal(rows[0]!.status, night === 2 ? 'held' : 'candidate');
      assert.equal(rows[0]!.last_evidence_at, f.now);
    }
  } finally {
    await f.close();
  }
});

test('two normalized proposals coalesce into one journal operation with the union of their evidence', async () => {
  const f = await fixture();
  try {
    await f.commit([
      ...episode('a', f.now),
      ...episode('b', f.now - 86400000),
      ...episode('c', f.now - 2 * 86400000),
    ]);
    const candidates = ['a', 'b'].map(id => ({ id, statement: id, support: [id], related: [] }));
    const planned = f.ctx.use('self').reviewPlan(
      {
        verdicts: candidates.map(c => ({
          candidate: c.id,
          decision: 'keep',
          supportingEpisodes: ['a', 'b', 'c'],
          opposingEpisodes: [],
        })),
        dispositions: [
          { candidate: 'a', kind: 'habit', statement: 'I check the queue.', episodes: ['a'] },
          { candidate: 'b', kind: 'habit', statement: ' i CHECK the queue! ', episodes: ['b', 'c'] },
        ],
      },
      { now: f.now, candidates, episodes: f.ctx.use('memory').episodeBasis(['a', 'b', 'c']) },
    );
    assert.equal(planned.ops.filter(op => op.op === 'dispositions').length, 1);
    await f.commit(planned.ops);
    const rows = f.db.prepare('SELECT * FROM dispositions').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, 'held');
    assert.deepEqual(JSON.parse(String(rows[0]!.support)), ['a', 'b', 'c']);
  } finally {
    await f.close();
  }
});

test('weaken does not refresh evidence age; day30 survives, day31 retires in phase2 and whole-night rollback restores it', async () => {
  const f = await fixture(),
    start = f.now;
  let requests = 0;
  try {
    await f.commit([disposition('aging', start), disposition('held', start, { status: 'held' })]);
    f.ctx.use('models').complete = async () => {
      requests++;
      throw Error('code-only review must not call a model');
    };
    f.advance(29 * 86400000);
    const candidate = { id: 'aging', statement: 'Preference aging', support: [], related: [] };
    const weakened = f.ctx
      .use('self')
      .reviewPlan(
        {
          verdicts: [
            { candidate: 'aging', decision: 'weaken', supportingEpisodes: [], opposingEpisodes: [] },
          ],
        },
        { now: f.now, candidates: [candidate], episodes: [] },
      );
    await f.commit(weakened.ops);
    assert.equal(
      f.db.prepare("SELECT last_evidence_at FROM dispositions WHERE id='aging'").get()!.last_evidence_at,
      start,
    );
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM dispositions WHERE id='aging'").get()!.status, 'candidate');
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(f.db.prepare("SELECT status FROM dispositions WHERE id='aging'").get()!.status, 'retired');
    assert.equal(f.db.prepare("SELECT status FROM dispositions WHERE id='held'").get()!.status, 'held');
    const night = f.ctx.use('pulse').sleeps().at(-1)!;
    const records = f.journal
      .prepare('SELECT sleep_phase,ops FROM changesets WHERE sleep_id=? AND reverts IS NULL')
      .all(String(night.id));
    assert.ok(
      records.some(
        row =>
          row.sleep_phase === 2 &&
          (JSON.parse(String(row.ops)) as Op[]).some(
            op =>
              op.op === 'dispositions' &&
              op.id === '["aging"]' &&
              (op.after as { status: string }).status === 'retired',
          ),
      ),
    );
    assert.deepEqual((await f.ctx.use('pulse').revertSleep(String(night.id))).skipped, []);
    const restored = f.db.prepare("SELECT * FROM dispositions WHERE id='aging'").get()!;
    assert.equal(restored.status, 'candidate');
    assert.equal(restored.strength, 0.25);
    assert.equal(restored.last_evidence_at, start);
    assert.equal(requests, 0);
  } finally {
    await f.close();
  }
});

test('seventy candidates converge to64 by weakest then oldest evidence, held rows remain uncapped and compensation restores all', async () => {
  const f = await fixture();
  try {
    const rows = Array.from({ length: 70 }, (_, i) =>
      disposition(`candidate-${String(i).padStart(2, '0')}`, f.now, {
        strength: i < 8 ? 0.1 : 0.9,
        last_evidence_at: i < 8 ? f.now - (8 - i) * 1000 : f.now - 10 * 86400000,
      }),
    );
    await f.commit([
      ...rows,
      ...Array.from({ length: 10 }, (_, i) =>
        disposition(`held-${i}`, f.now - 365 * 86400000, { status: 'held' }),
      ),
    ]);
    f.ctx.use('models').complete = async () => {
      throw Error('code-only capacity must not call a model');
    };
    f.advance(86400000);
    await f.ctx.use('pulse').drainDue();
    assert.equal(
      f.db.prepare("SELECT count(*) AS n FROM dispositions WHERE status='candidate'").get()!.n,
      64,
    );
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM dispositions WHERE status='held'").get()!.n, 10);
    assert.deepEqual(
      f.db
        .prepare("SELECT id FROM dispositions WHERE status='retired' ORDER BY id")
        .all()
        .map(row => row.id),
      Array.from({ length: 6 }, (_, i) => `candidate-${String(i).padStart(2, '0')}`),
    );
    const night = f.ctx.use('pulse').sleeps().at(-1)!;
    assert.deepEqual((await f.ctx.use('pulse').revertSleep(String(night.id))).skipped, []);
    assert.equal(
      f.db.prepare("SELECT count(*) AS n FROM dispositions WHERE status='candidate'").get()!.n,
      70,
    );
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM dispositions WHERE status='held'").get()!.n, 10);
  } finally {
    await f.close();
  }
});

test('long existing/fresh candidates remain balanced under the token cap and all20 existing candidates rotate within five nights', async () => {
  const f = await fixture(),
    oldIds = new Set(Array.from({ length: 20 }, (_, i) => `disposition-${i}`)),
    seen = new Set<string>();
  let measuring = false,
    reviewCalls = 0;
  const body = (i: number) => String.fromCodePoint(0x4e00 + i).repeat(700);
  try {
    await f.commit(Array.from({ length: 20 }, (_, i) => episode(`old-${i}`, f.now, body(i))).flat());
    await f.commit(
      Array.from({ length: 20 }, (_, i) =>
        disposition(`disposition-${i}`, f.now, { statement: body(i), support: JSON.stringify([`old-${i}`]) }),
      ),
    );
    f.ctx.use('models').complete = async request => {
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= SLEEP_INPUT_TOKEN_LIMIT);
      if (request.system === promptConstants.consolidation) return '{"reflections":[]}';
      const data = JSON.parse(request.input);
      if (!measuring)
        return JSON.stringify({
          verdicts: data.candidates.map((c: { id: string; support: string[] }) => ({
            candidate: c.id,
            decision: 'keep',
            supportingEpisodes: c.support,
            opposingEpisodes: [],
          })),
        });
      reviewCalls++;
      const existing = new Set(
        data.candidates
          .filter((row: { id: string; statement: string }) => row.statement.codePointAt(0)! - 0x4e00 < 20)
          .map((row: { id: string }) => row.id),
      );
      const old = data.candidates.filter((c: { id: string }) => existing.has(c.id)),
        fresh = data.candidates.filter((c: { id: string }) => !existing.has(c.id));
      assert.ok(old.length > 0 && fresh.length > 0);
      assert.ok(Math.abs(old.length - fresh.length) <= 1);
      assert.ok(data.candidates.length < 24, 'the long fixture actually exhausts its input budget');
      for (const c of old as { statement: string }[])
        seen.add(`disposition-${c.statement.codePointAt(0)! - 0x4e00}`);
      return JSON.stringify({
        verdicts: data.candidates.map((c: { id: string }) => ({
          candidate: c.id,
          decision: 'keep',
          supportingEpisodes: data.episodes.map((e: { id: string }) => e.id),
          opposingEpisodes: [],
        })),
      });
    };
    f.advance(1200000);
    await f.ctx.use('pulse').drainDue();
    measuring = true;
    for (let night = 0; night < 5; night++) {
      f.advance(86400000);
      await f.commit(
        Array.from({ length: 12 }, (_, i) =>
          episode(`fresh-${night}-${i}`, f.now, body(20 + night * 12 + i)),
        ).flat(),
      );
      f.advance(1200000);
      await f.ctx.use('pulse').drainDue();
    }
    assert.equal(reviewCalls, 5);
    assert.deepEqual([...seen].sort(), [...oldIds].sort());
  } finally {
    await f.close();
  }
});

test('a logged evidence-clock initialization survives cold replay of rows from before the appended column', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-clock-replay-')),
    directory = join(root, 'self'),
    path = join(directory, 'self.sqlite');
  let now = new Date(2026, 10, 1, 12).getTime();
  const old = await openMindStore(path, [SELF_SCHEMA]);
  const oldRows = await rowParticipant(
    old,
    'self',
    {
      dispositions: {
        keys: ['id'],
        columns: 'id kind statement strength status support counter first_seen updated_at'.split(' '),
      },
    },
    () => now,
  );
  let participant = oldRows.participant;
  const journal = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]),
    log = mindLog(
      journal,
      () => [participant],
      () => now,
    );
  let current: Awaited<ReturnType<typeof openSelfStore>> | undefined;
  try {
    const legacy = {
      id: 'legacy',
      kind: 'habit',
      statement: 'Legacy synthetic candidate',
      strength: 0.5,
      status: 'candidate',
      support: '[]',
      counter: '[]',
      first_seen: now,
      updated_at: now,
    };
    assert.deepEqual(
      log.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Historical candidate',
        ops: [{ module: 'self', op: 'dispositions', id: '["legacy"]', before: null, after: legacy }],
      }).rejected,
      [],
    );
    old.close();
    current = await openSelfStore(directory, () => now);
    participant = current.participant;
    assert.equal(
      current.db.prepare('SELECT last_evidence_at FROM dispositions').get()!.last_evidence_at,
      null,
    );
    const evidenceAt = now;
    now += 31 * 86400000;
    const planned = selfReview(current.db).plan({}, { now, candidates: [], episodes: [] });
    assert.deepEqual(
      log.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'Logged candidate expiry',
        ops: planned.ops,
      }).rejected,
      [],
    );
    const expected = { ...current.db.prepare('SELECT * FROM dispositions').get()! };
    assert.equal(expected.status, 'retired');
    assert.equal(expected.last_evidence_at, evidenceAt);
    current.close();
    current = undefined;
    for (const suffix of ['', '-wal', '-shm']) await rm(path + suffix, { force: true });
    current = await openSelfStore(directory, () => now);
    participant = current.participant;
    log.replay();
    assert.deepEqual({ ...current.db.prepare('SELECT * FROM dispositions').get()! }, expected);
  } finally {
    current?.close();
    journal.close();
    await rm(root, { recursive: true, force: true });
  }
});
