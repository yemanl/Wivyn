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
const userText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => (part && typeof part === 'object' && 'text' in part ? String(part.text) : '')).join('\n')
      : '';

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
    const calls: { user: string; system: string; serialized: string }[] = [];
    const model = await gateway((body, response) => {
      const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
      const system = String(body.messages.find(message => message.role === 'system')?.content ?? '');
      calls.push({ user: userText(lastUser?.content), system, serialized: JSON.stringify(body.messages) });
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
      const say = async (marker: string) => {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId: randomUUID(),
          message: marker,
        });
        await settled(core, id);
        const captured = calls.slice().reverse().find(call => call.system.includes('我是 Wivyn') && call.user.includes(marker))?.serialized;
        assert.ok(captured, `expected captured prompt for ${marker}; got users=${JSON.stringify(calls.map(c => c.user.slice(0, 80)))}`);
        return captured;
      };
      assert.deepEqual(ctx.use('self').ground(now), {
        base: promptConstants.base,
        narrative: '',
        relationship: '',
      });
      const before = await say('Synthetic work 1.');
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
      const sameDay = await say('Synthetic work 2.');
      assert.doesNotMatch(sameDay, /NARRATIVE_VERSION/);
      assert.match(before, /2026-11-14/);
      await core.close();
      core = await open();
      assert.equal(ctx.use('self').ground(now).narrative, '');
      now = next;
      const rolled = await say('Synthetic work 3.');
      assert.match(rolled, /NARRATIVE_VERSION_ONE/);
      assert.match(rolled, /2026-11-15/);
      await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Next future version',
          ops: version(2, localDay(next).nextStart, 'NARRATIVE_VERSION_TWO'),
        });
      const beforeSecondRoll = await say('Synthetic work 4.');
      assert.doesNotMatch(beforeSecondRoll, /NARRATIVE_VERSION_TWO/);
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
      const childCall = calls.slice().reverse().find(call => call.system.includes('我是 Wivyn') && call.user.includes('Child work.'))?.serialized;
      assert.ok(childCall, 'expected captured prompt for child');
      assert.doesNotMatch(childCall, /NARRATIVE_VERSION/);
      assert.ok(childCall.includes('我是 Wivyn'));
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
    const systems: { user: string; system: string }[] = [];
    const model = await gateway((body, response) => {
      const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
      systems.push({
        user: userText(lastUser?.content),
        system: String(body.messages.find(message => message.role === 'system')?.content ?? ''),
      });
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
      const say = async (marker: string) => {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId: randomUUID(),
          message: marker,
        });
        await settled(core, id);
        const captured = systems.slice().reverse().find(entry => entry.system.includes('我是 Wivyn') && entry.user.includes(marker))?.system;
        assert.ok(captured, `expected captured system prompt for ${marker}; got users=${JSON.stringify(systems.map(s => s.user.slice(0, 80)))}`);
        return captured;
      };
      const firstSystem = await say('Synthetic midnight work 1.');
      self.ground = ground;
      assert.ok(firstSystem.includes('Date: 2026-11-14'));
      assert.equal(firstSystem.includes('Date: 2026-11-15'), false);
      assert.equal(firstSystem.includes('SYNTHETIC_MIDNIGHT_GROUND'), false);
      const secondSystem = await say('Synthetic midnight work 2.');
      assert.ok(secondSystem.includes('Date: 2026-11-15'));
      assert.ok(secondSystem.includes('SYNTHETIC_MIDNIGHT_GROUND'));
      const thirdSystem = await say('Synthetic midnight work 3.');
      assert.equal(thirdSystem, secondSystem);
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
  const systems: { user: string; system: string }[] = [];
  const model = await gateway((body, response) => {
    const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
    systems.push({
      user: userText(lastUser?.content),
      system: String(body.messages.find(message => message.role === 'system')?.content ?? ''),
    });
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
    const say = async (conversationId: string, marker: string) => {
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: marker,
      });
      await settled(core, conversationId);
      const captured = systems.slice().reverse().find(entry => entry.system.includes('我是 Wivyn') && entry.user.includes(marker))?.system;
      assert.ok(captured, `expected captured system prompt for ${marker}; got users=${JSON.stringify(systems.map(s => s.user.slice(0, 80)))}`);
      return captured;
    };
    // Existing conversation created before sleep keeps its cached system prompt intact.
    const existingSoul = await say(existing, 'Hello existing 1.');
    assert.equal(existingSoul.includes(longNarrative), false);
    assert.equal(existingSoul.includes('Prefer direct technical explanations without fluff.'), false);
    // New conversation created after sleep picks up narrative, relationship, and held dispositions immediately.
    now += 1000;
    const fresh = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const freshSoul = await say(fresh, 'Hello fresh.');
    assert.ok(freshSoul.includes('- (taste) Prefer direct technical explanations without fluff.'));
    assert.equal(freshSoul.includes('Candidate disposition should stay hidden.'), false);
    assert.ok(freshSoul.includes(longNarrative));
    assert.ok(freshSoul.includes(longRelationship));
    // After local midnight rollover, existing conversation also picks them up.
    now = next;
    const rolledSoul = await say(existing, 'Hello existing 2.');
    assert.ok(rolledSoul.includes('- (taste) Prefer direct technical explanations without fluff.'));
    assert.ok(rolledSoul.includes(longNarrative));
    assert.ok(rolledSoul.includes(longRelationship));
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
