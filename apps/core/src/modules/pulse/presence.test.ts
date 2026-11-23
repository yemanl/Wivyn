import { estimateTokens } from '../../runtime/mind-tokens.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import type { ModuleFactory } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { promptConstants } from './prompts.js';
import { PRESENCE_INPUT_TOKEN_LIMIT } from './presence.js';

async function fixture(extra: ModuleFactory[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-presence-'));
  let now = new Date(2026, 10, 20, 12).getTime(),
    ctx!: ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-presence',
        start() {
          ctx = c;
        },
      })),
      ...extra,
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  return {
    root,
    core,
    db,
    ctx,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    async close() {
      db.close();
      await core.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('waking is optional, a supported line is seen once, and the complete fourth phase rolls back', async () => {
  const f = await fixture();
  let calls = 0;
  try {
    const pulse = f.ctx.use('pulse'),
      emotion = f.ctx.use('emotion');
    f.ctx.use('models').complete = async request => {
      assert.equal(request.system, promptConstants.waking);
      calls++;
      assert.ok(estimateTokens(request.system + request.input) + 1000 <= PRESENCE_INPUT_TOKEN_LIMIT);
      return JSON.stringify({
        concerns: [
          { id: 'settle', status: 'resolved' },
          { id: 'sleep', status: 'dormant' },
        ],
        curiosity: 'curious',
        presence: {
          text: 'A synthetic unresolved result is ready to revisit.',
          source: { kind: 'concern', id: 'due' },
        },
      });
    };
    f.advance(86400000);
    await pulse.drainDue();
    assert.equal(calls, 0);
    assert.equal(pulse.presence().text, null);
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Waking sources',
      ops: [
        ...['settle', 'sleep', 'due'].map(id =>
          emotion.concern({ id, status: 'open', summary: `Synthetic ${id}`, horizonAt: f.now - 1 }, f.now),
        ),
        {
          module: 'pulse',
          op: 'curiosities',
          id: '["curious"]',
          before: null,
          after: {
            id: 'curious',
            question: 'Synthetic open question',
            origin_conversation: null,
            origin_request: null,
            intensity: 0.7,
            status: 'open',
            exploration: null,
            created_at: f.now,
            updated_at: f.now,
          },
        },
      ],
    });
    f.advance(86400000);
    await pulse.drainDue();
    assert.equal(calls, 1);
    const night = pulse.sleeps().at(-1)!;
    assert.equal(night.state, 'completed');
    assert.equal((night.changesets as unknown[]).length, 4);
    assert.equal(emotion.concerns().find(row => row.id === 'sleep')!.status, 'dormant');
    assert.ok(
      f.core.events.some(
        event =>
          event.module === 'pulse' &&
          event.event === 'presence' &&
          (event.payload as { text: string | null }).text,
      ),
    );
    assert.ok(pulse.presence().text);
    const composed = pulse.presence().composedAt!;
    await pulse.revertSleep(String(night.id));
    assert.equal(pulse.presence().text, null);
    assert.equal(emotion.concerns().find(row => row.id === 'settle')!.status, 'open');
    // A later night can make a new decision; viewing is a separate journaled action.
    f.advance(86400000);
    await pulse.drainDue();
    assert.ok(pulse.presence().text);
    await pulse.markPresenceShown(composed);
    assert.ok(pulse.presence().text, 'a stale acknowledgement cannot hide a newer line');
    await pulse.markPresenceShown(pulse.presence().composedAt!);
    assert.equal(pulse.presence().text, null);
    await pulse.markPresenceShown(pulse.presence().composedAt!);
    assert.equal(pulse.presence().text, null);
    assert.equal(
      f.db.prepare("SELECT count(*) AS n FROM changesets WHERE summary='Viewed waking presence'").get()!.n,
      1,
    );
    assert.equal(
      f.core.events.filter(event => event.module === 'pulse' && event.event === 'presence').length,
      4,
    );
    await f.core.close();
    let reopened!: ModuleContext;
    const restart = await openCore(f.root, {
      env: {},
      now: () => f.now,
      extra: [
        defineModule(c => ({
          name: 'fixture-presence-restart',
          start() {
            reopened = c;
          },
        })),
      ],
    });
    try {
      assert.equal(reopened.use('pulse').presence().text, null);
    } finally {
      await restart.close();
    }
  } finally {
    await f.close();
  }
});

for (const malformed of [false, true])
  test(`phase four ${malformed ? 'rejects malformed output' : 'rejects an unworthy presence'} without blocking sleep`, async () => {
    const f = await fixture();
    try {
      await f.ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Low intensity concern',
          ops: [
            f.ctx
              .use('emotion')
              .concern(
                { id: 'quiet', status: 'open', summary: 'Synthetic low intensity concern', intensity: 0.1 },
                f.now,
              ),
          ],
        });
      let attempts = 0;
      f.ctx.use('models').complete = async () => {
        attempts++;
        if (attempts === 1) throw new Error('synthetic disconnected');
        return malformed
          ? 'not JSON'
          : JSON.stringify({
              concerns: [],
              curiosity: null,
              presence: { text: 'Nothing new to report.', source: { kind: 'concern', id: 'quiet' } },
            });
      };
      f.advance(86400000);
      await f.ctx.use('pulse').drainDue();
      assert.equal(f.ctx.use('pulse').sleeps()[0]!.phase, 3);
      f.advance(30000);
      await f.ctx.use('pulse').drainDue();
      assert.equal(f.ctx.use('pulse').sleeps()[0]!.state, 'completed');
      assert.equal(f.ctx.use('pulse').presence().text, null);
      const phase = f.db.prepare('SELECT rejected FROM changesets WHERE sleep_phase=4').get()!;
      assert.equal(
        JSON.parse(String(phase.rejected))[0].reason,
        malformed ? 'invalid_waking_output' : 'presence_requires_worthy_source',
      );
    } finally {
      await f.close();
    }
  });

test('a reflection forgotten while phase four awaits its model cannot become a presence', async () => {
  const f = await fixture([
    defineModule(c => ({
      name: 'fixture-waking-reflection',
      contributes: {
        'pulse.sleep': [
          {
            phase: 1,
            async plan() {
              return {
                ops: [
                  memoryOp(
                    'nodes',
                    nodeRow('pending-insight', {
                      kind: 'belief',
                      source: 'reflected',
                      content: 'A synthetic new insight',
                      created_at: c.now(),
                    }),
                  ),
                ],
              };
            },
          },
        ],
      },
    })),
  ]);
  let enter!: () => void, release!: () => void;
  const began = new Promise<void>(resolve => {
    enter = resolve;
  });
  try {
    f.ctx.use('models').complete = async () => {
      enter();
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return JSON.stringify({
        concerns: [],
        curiosity: null,
        presence: { text: 'A synthetic new insight.', source: { kind: 'insight', id: 'pending-insight' } },
      });
    };
    f.advance(86400000);
    const drain = f.ctx.use('pulse').drainDue();
    await began;
    await f.ctx.use('pulse').forget({ nodeId: 'pending-insight' });
    release();
    await drain;
    assert.equal(f.ctx.use('pulse').presence().text, null);
    assert.equal(f.ctx.use('pulse').sleeps()[0]!.state, 'completed');
  } finally {
    release?.();
    await f.close();
  }
});
