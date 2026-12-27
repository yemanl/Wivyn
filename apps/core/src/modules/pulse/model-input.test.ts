import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { typedFactOps } from '../../testing/memory-node.js';
import type { MindLog } from './log.js';
import { introspection } from './introspection.js';
import { sleepConsolidation } from './consolidation.js';
import { sleepReview } from './review.js';
import { wakingPresence } from './presence.js';
import { localTime, modelInput } from './model-input.js';

function verify(value: unknown, key = ''): void {
  if (value === null) return;
  if (/^(at|now|.*At|validFrom|validUntil|settleBy|.*_at|first_seen|live_from)$/.test(key)) {
    assert.equal(typeof value, 'string', key);
    assert.match(String(value), /T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
  }
  if (key === 'recentAccess') for (const at of value as unknown[]) verify(at, 'at');
  if (typeof value === 'object') for (const [child, item] of Object.entries(value)) verify(item, child);
}

test('mind inputs project row times without changing persisted units; a next-day forecast is accepted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-model-time-'));
  const now = new Date(2026, 10, 20, 23, 30).getTime();
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'time-fixture',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const self = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  try {
    const pulse = ctx.use('pulse');
    await pulse.whenReady();
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic dated evidence',
      ops: [
        ...typedFactOps('dated', {
          type: 'workstream',
          record_path: 'workstream/dated',
          fact: 'Synthetic dated result.',
          created_at: now - 1000,
          evidence: { conversationId: 'source', requestId: 'source-turn', quote: 'Synthetic result' },
        }),
        {
          module: 'self',
          op: 'dispositions',
          id: '["disp-dated"]',
          before: null,
          after: {
            id: 'disp-dated',
            kind: 'habit',
            statement: 'I check dated results.',
            strength: 0.7,
            status: 'held',
            support: '[]',
            counter: '[]',
            first_seen: now - 1000,
            updated_at: now - 1000,
            last_evidence_at: now - 1000,
          },
        },
        ctx
          .use('emotion')
          .concern(
            { id: 'dated-concern', status: 'open', summary: 'Synthetic next result', horizonAt: now + 1000 },
            now,
          ),
      ],
    });
    db.prepare(
      'INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run('conversation', 'turn', '["dated"]', 0, '{}', now, 0, 0, '');
    const kinds = new Set<string>();
    let introspectionCalls = 0;
    ctx.use('models').complete = async request => {
      const input = JSON.parse(request.input);
      verify(input);
      assert.equal(input.now, localTime(now));
      if (input.untrustedTurns) {
        kinds.add('introspection');
        if (++introspectionCalls === 1) return '```json\n{';
        assert.equal(Date.parse(input.untrustedTurns[0].at), now - 1000);
        const deadline = new Date(Date.parse(input.now) + 86400000).toISOString();
        return JSON.stringify({
          scene: 'Synthetic forecast',
          appraisal: null,
          stances: [],
          expectations: [
            { about: 'world', claim: 'The synthetic result will arrive.', confidence: 2, settleBy: deadline },
          ],
          settled: [],
          ownerState: null,
          concerns: [],
        });
      }
      if (input.typedRecords) {
        kinds.add('consolidation');
        return '{"merges":[],"expirations":[],"summaries":[]}';
      }
      if (input.candidates) {
        kinds.add('review');
        return '{"verdicts":[]}';
      }
      kinds.add('waking');
      return '{"concerns":[],"curiosity":null,"presence":null}';
    };
    await introspection(db, ctx, pulse as unknown as MindLog).run({
      kind: 'introspect',
      id: 'job',
      conversationId: 'conversation',
      signal: new AbortController().signal,
      checkpoint() {},
      runs: [
        {
          at: now - 1000,
          requestId: 'turn',
          entry: 1,
          throughEntry: 1,
          text: 'Synthetic result later',
          tokens: 10,
          owner: 'Synthetic result later',
          wivyn: 'I will check it.',
          attachments: false,
          origin: 'owner',
        },
      ],
    });
    assert.equal(introspectionCalls, 2);
    assert.equal(self.prepare('SELECT settle_by FROM expectations').get()!.settle_by, now + 86400000);
    const options = {
      id: 'night',
      phase: 1,
      changesetId: 'phase',
      since: now - 86400000,
      now,
      signal: new AbortController().signal,
      modelNeeded: true,
    };
    await sleepConsolidation(ctx).plan(options);
    await sleepReview(ctx, () => db).plan({ ...options, phase: 2 });
    await wakingPresence(
      () => db,
      ctx,
      () => pulse as unknown as MindLog,
    ).phase.plan({ ...options, phase: 4 });
    verify(
      JSON.parse(
        modelInput(
          { question: 'Synthetic exploration', sandbox: '/tmp/synthetic' },
          now,
        ),
      ),
    );
    kinds.add('exploration');
    assert.equal(kinds.size, 5);
    assert.equal(ctx.use('memory').recall({ path: 'workstream/dated' }).hits.length, 1);
  } finally {
    self.close();
    db.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('local time offsets follow the machine timezone at each instant, including daylight saving', () => {
  const timezone = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    assert.equal(localTime(Date.parse('2026-03-08T06:30:00Z')), '2026-03-08T01:30:00.000-05:00');
    assert.equal(localTime(Date.parse('2026-03-08T07:30:00Z')), '2026-03-08T03:30:00.000-04:00');
    assert.equal(JSON.parse(modelInput({}, Date.parse('2026-03-09T02:30:00Z'))).localDate, '2026-03-08');
  } finally {
    if (timezone === undefined) delete process.env.TZ;
    else process.env.TZ = timezone;
  }
});

for (const offset of ['+08:00', '-05:00', 'Z'])
  test(`offset dates ${offset} persist UTC milliseconds through introspection`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-offset-'));
    const now = Date.parse('2026-12-01T00:00:00Z');
    let ctx!: ModuleContext;
    const core = await openCore(root, {
      env: {},
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'offset-fixture',
          start() {
            ctx = c;
          },
        })),
      ],
    });
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const self = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
    const emotion = new DatabaseSync(join(root, 'data/modules/emotion/emotion.sqlite'));
    try {
      const pulse = ctx.use('pulse');
      await pulse.whenReady();
      const date = `2026-12-02T12:00:00${offset}`;
      ctx.use('models').complete = async () =>
        JSON.stringify({
          scene: 'Synthetic dates',
          appraisal: null,
          stances: [],
          settled: [],
          ownerState: null,
          expectations: [
            { about: 'world', claim: 'Synthetic future', confidence: 2, settleBy: date },
            { about: 'world', claim: 'Invalid date', confidence: 2, settleBy: 'not-a-date' },
          ],
          concerns: [
            { op: 'open', summary: 'Synthetic concern', whenToSurface: 'Synthetic result', horizonAt: date },
            {
              op: 'open',
              summary: 'Invalid concern',
              whenToSurface: 'Synthetic result',
              horizonAt: 'not-a-date',
            },
          ],
        });
      await introspection(db, ctx, pulse as unknown as MindLog).run({
        kind: 'introspect',
        id: 'offset',
        conversationId: 'synthetic',
        signal: new AbortController().signal,
        checkpoint() {},
        runs: [
          {
            at: now,
            requestId: 'turn',
            entry: 1,
            throughEntry: 1,
            text: 'Synthetic future outcome',
            tokens: 10,
            owner: 'Synthetic future outcome',
            wivyn: 'I will check.',
            attachments: false,
          origin: 'owner',
          },
        ],
      });
      assert.deepEqual(
        self
          .prepare('SELECT settle_by FROM expectations')
          .all()
          .map(row => row.settle_by),
        [Date.parse(date)],
      );
      assert.deepEqual(
        emotion
          .prepare('SELECT horizon_at FROM concerns')
          .all()
          .map(row => row.horizon_at),
        [Date.parse(date)],
      );
      const rejected = JSON.parse(
        String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
      );
      assert.equal(rejected.filter((r: any) => r.reason === 'invalid_fields').length, 2);
    } finally {
      emotion.close();
      self.close();
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    }
  });
