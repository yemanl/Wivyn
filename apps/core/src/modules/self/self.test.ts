import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { configure } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled, until } from '../../testing/core.js';
import { promptConstants } from '../context/prompts.js';
import { localDay } from '../../runtime/local-day.js';
import type { Op } from '../../runtime/mind.js';
const version = (id: number, live: number, text: string): Op[] => [
  {
    module: 'self',
    op: 'narrative',
    id: JSON.stringify([id]),
    before: null,
    after: { id, text, generation: id, live_from: live, updated_at: live - 1 },
  },
  {
    module: 'self',
    op: 'relationship',
    id: JSON.stringify([id]),
    before: null,
    after: {
      id,
      trust: 0,
      ease: 0,
      resonance: 0,
      summary: text + ' relationship',
      live_from: live,
      updated_at: live - 1,
    },
  },
];
for (const zone of ['Asia/Shanghai', 'America/New_York', 'Europe/Berlin']) {
  test(`ground versions activate at the local boundary in ${zone}, survive restart and never enter children`, async t => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });
    const root = await mkdtemp(join(tmpdir(), 'wivyn-self-'));
    let now = new Date(2026, 10, 14, 23, 59).getTime(),
      ctx!: ModuleContext;
    const calls: string[] = [];
    const model = await gateway((body, response) => {
      calls.push(JSON.stringify(body.messages));
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Synthetic answer.'));
    });
    const extra = [
      defineModule(c => ({
        name: 'fixture-self',
        start() {
          ctx = c;
        },
      })),
    ];
    const open = () => openCore(root, { env: model.env(), now: () => now, extra });
    let core = await open();
    try {
      const id = await core.root();
      const say = async () => {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId: randomUUID(),
          message: 'Synthetic work.',
        });
        await settled(core, id);
      };
      assert.deepEqual(ctx.use('self').ground(now), {
        base: promptConstants.base,
        narrative: '',
        relationship: '',
      });
      await say();
      const before = calls.at(-1)!;
      const next = new Date(2026, 10, 15).getTime();
      const committed = await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Manual future ground',
          ops: version(1, next, 'NARRATIVE_VERSION_ONE'),
        });
      assert.deepEqual(committed.rejected, []);
      await say();
      assert.doesNotMatch(calls.at(-1)!, /NARRATIVE_VERSION/);
      assert.match(before, /2026-11-14/);
      await core.close();
      core = await open();
      assert.equal(ctx.use('self').ground(now).narrative, '');
      now = next;
      await say();
      assert.match(calls.at(-1)!, /NARRATIVE_VERSION_ONE/);
      assert.match(calls.at(-1)!, /2026-11-15/);
      await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Next future version',
          ops: version(2, localDay(next).nextStart, 'NARRATIVE_VERSION_TWO'),
        });
      await say();
      assert.doesNotMatch(calls.at(-1)!, /NARRATIVE_VERSION_TWO/);
      const rejected = await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Reject same-day rewrite',
          ops: version(3, next, 'MUST_NOT_APPEAR'),
        });
      assert.equal(rejected.rejected.length, 2);
      const requestId = randomUUID();
      const child = await ctx.harness().commit(async tx => {
        const native = await tx.createConversation({ ownership: { kind: 'ownerless' } });
        await configure(tx, native.id, { model: ctx.use('models').modelFor(undefined)! });
        const childId = await ctx
          .use('conversations')
          .child(tx, native.id, { parent: id, title: 'Synthetic child', requestId, message: 'Child work.' });
        return { native: native.id, id: childId };
      }, BACKGROUND_CONTEXT);
      const native = await ctx.harness().conversation(child.native, BACKGROUND_CONTEXT);
      await native!.submit({ type: 'input', requestId, content: 'Child work.' }, BACKGROUND_CONTEXT);
      await until(async () =>
        (await ctx.use('conversations').turns(child.id)).every(turn => turn.status !== 'pending'),
      );
      assert.doesNotMatch(calls.at(-1)!, /NARRATIVE_VERSION/);
      assert.ok(calls.at(-1)!.includes('我是 Wivyn'));
      const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
      assert.deepEqual(
        { ...db.prepare('SELECT trust,ease,resonance,summary FROM relationship WHERE id=0').get() },
        { trust: 0, ease: 0, resonance: 0, summary: '' },
      );
      db.close();
      now = localDay(next).nextStart;
      assert.equal(ctx.use('self').ground(now).narrative, 'NARRATIVE_VERSION_TWO');
    } finally {
      await core.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test(`a local clock rollover in ${zone} between soul and environment causes one combined cache change`, async t => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    });
    const root = await mkdtemp(join(tmpdir(), 'wivyn-self-midnight-'));
    let now = new Date(2026, 10, 14, 23, 59, 59, 999).getTime(),
      ctx!: ModuleContext;
    const systems: string[] = [];
    const model = await gateway((body, response) => {
      systems.push(String(body.messages.find(message => message.role === 'system')?.content));
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Synthetic answer.'));
    });
    const core = await openCore(root, {
      env: model.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-midnight',
          start() {
            ctx = c;
          },
        })),
      ],
    });
    try {
      const next = new Date(2026, 10, 15).getTime(),
        id = await core.root();
      await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Future midnight ground',
          ops: version(1, next, 'SYNTHETIC_MIDNIGHT_GROUND'),
        });
      const self = ctx.use('self'),
        ground = self.ground;
      self.ground = at => {
        const result = ground(at);
        now = next;
        return result;
      };
      const say = async () => {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId: randomUUID(),
          message: 'Synthetic midnight work.',
        });
        await settled(core, id);
      };
      await say();
      self.ground = ground;
      assert.ok(systems[0]!.includes('Date: 2026-11-14'));
      assert.equal(systems[0]!.includes('Date: 2026-11-15'), false);
      assert.equal(systems[0]!.includes('SYNTHETIC_MIDNIGHT_GROUND'), false);
      await say();
      assert.ok(systems[1]!.includes('Date: 2026-11-15'));
      assert.ok(systems[1]!.includes('SYNTHETIC_MIDNIGHT_GROUND'));
      await say();
      assert.equal(systems[2], systems[1]);
    } finally {
      await core.close();
      await model.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('new conversations receive sleep ground and held dispositions immediately while existing conversations keep cache until midnight', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-self-dispositions-'));
  let now = new Date(2026, 10, 14, 12, 0).getTime(),
    ctx!: ModuleContext;
  const systems: string[] = [];
  const model = await gateway((body, response) => {
    systems.push(String(body.messages.find(message => message.role === 'system')?.content));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Synthetic answer.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-dispositions',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const existing = await core.root();
    const next = new Date(2026, 10, 15, 0, 0).getTime();
    now += 1000;
    const longNarrative = 'N'.repeat(1600);
    const longRelationship = 'R'.repeat(1600);
    const committed = await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Dispositions and long ground',
      ops: [
        {
          module: 'self',
          op: 'narrative',
          id: '[1]',
          before: null,
          after: { id: 1, text: longNarrative, generation: 1, live_from: next, updated_at: now },
        },
        {
          module: 'self',
          op: 'relationship',
          id: '[1]',
          before: null,
          after: {
            id: 1,
            trust: 0.2,
            ease: 0.2,
            resonance: 0.2,
            summary: longRelationship,
            live_from: next,
            updated_at: now,
          },
        },
        {
          module: 'self',
          op: 'dispositions',
          id: '["disp-1"]',
          before: null,
          after: {
            id: 'disp-1',
            kind: 'taste',
            statement: 'Prefer direct technical explanations without fluff.',
            strength: 0.8,
            status: 'held',
            support: 3,
            counter: 0,
            first_seen: now,
            updated_at: now,
            last_evidence_at: now,
          },
        },
        {
          module: 'self',
          op: 'dispositions',
          id: '["disp-2"]',
          before: null,
          after: {
            id: 'disp-2',
            kind: 'habit',
            statement: 'Candidate disposition should stay hidden.',
            strength: 0.9,
            status: 'candidate',
            support: 1,
            counter: 0,
            first_seen: now,
            updated_at: now,
            last_evidence_at: now,
          },
        },
      ],
    });
    assert.deepEqual(committed.rejected, []);
    const say = async (conversationId: string) => {
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Hello.',
      });
      await settled(core, conversationId);
    };
    // Existing conversation created before sleep keeps its cached system prompt intact.
    await say(existing);
    assert.equal(systems.at(-1)!.includes(longNarrative), false);
    assert.equal(systems.at(-1)!.includes('Prefer direct technical explanations without fluff.'), false);
    // New conversation created after sleep picks up narrative, relationship, and held dispositions immediately.
    now += 1000;
    const fresh = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await say(fresh);
    const freshSoul = systems.at(-1)!;
    assert.ok(freshSoul.includes('- (taste) Prefer direct technical explanations without fluff.'));
    assert.equal(freshSoul.includes('Candidate disposition should stay hidden.'), false);
    assert.ok(freshSoul.includes(longNarrative));
    assert.ok(freshSoul.includes(longRelationship));
    // After local midnight rollover, existing conversation also picks them up.
    now = next;
    await say(existing);
    const rolledSoul = systems.at(-1)!;
    assert.ok(rolledSoul.includes('- (taste) Prefer direct technical explanations without fluff.'));
    assert.ok(rolledSoul.includes(longNarrative));
    assert.ok(rolledSoul.includes(longRelationship));
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
