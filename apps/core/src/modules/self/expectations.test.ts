import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
const empty = {
  scene: 'Synthetic scene',
  appraisal: null,
  episodes: [],
  facts: [],
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  used: [],
};
test('expectations settle on quoted evidence, score in code, bypass confirmation skip and raise missed salience', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-expectations-'));
  let now = 1000,
    ctx!: ModuleContext,
    output: object = empty;
  const inputs: string[] = [];
  const model = await gateway((body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const text = JSON.stringify(body.messages);
    if (text.includes('untrustedTurns')) {
      inputs.push(text);
      res.end(streamed(JSON.stringify(output)));
    } else res.end(streamed('Acknowledged.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-expectations',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  const graph = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const id = await core.root();
    const say = async (message: string) => {
      const requestId = randomUUID();
      await core.conversations.submit({ schemaVersion: 1, conversationId: id, requestId, message });
      await settled(core, id);
      now += 30000;
      await ctx.use('pulse').drainDue();
      return requestId;
    };
    output = {
      ...empty,
      expectations: [
        {
          about: 'owner',
          claim: 'The next choice is tea.',
          confidence: 3,
          settleBy: new Date(61000).toISOString(),
        },
      ],
    };
    const creation = await say('I will choose a drink soon.');
    const expectation = db.prepare('SELECT * FROM expectations').get()!;
    assert.equal(expectation.probability, 0.9);
    assert.equal(expectation.request_id, creation);
    now = 61000;
    output = { ...empty, settled: [{ id: expectation.id, outcome: false, evidence: [] }] };
    await say('好');
    assert.equal(inputs.length, 2);
    assert.match(inputs.at(-1)!, /The next choice is tea/);
    assert.equal(db.prepare('SELECT outcome FROM expectations').get()!.outcome, null);
    assert.match(
      String(journal.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
      /invalid_fields/,
    );
    output = empty;
    const requestId = randomUUID();
    output = {
      ...empty,
      settled: [
        {
          id: expectation.id,
          outcome: false,
          evidence: [{ requestId, role: 'owner', text: 'I chose coffee.' }],
        },
      ],
      episodes: [
        {
          title: 'Choice',
          content: 'A synthetic missed expectation.',
          whenToRecall: 'drinks',
          triggers: [],
          evidence: [{ requestId, role: 'owner', text: 'I chose coffee.' }],
        },
      ],
    };
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId,
      message: 'I chose coffee.',
    });
    await settled(core, id);
    now += 30000;
    await ctx.use('pulse').drainDue();
    const row = db.prepare('SELECT * FROM expectations').get()!;
    assert.equal(row.outcome, 0);
    assert.equal(row.brier, 0.81);
    assert.equal(row.settled_request, requestId);
    assert.equal(row.settled_conversation, id);
    assert.equal(graph.prepare("SELECT salience FROM nodes WHERE title='Choice'").get()!.salience, 0.25);
    assert.equal(ctx.use('self').pendingExpectations(now).length, 0);
    assert.throws(
      () =>
        ctx
          .use('self')
          .settleExpectation(
            { id: String(row.id), outcome: true, evidence: [{ requestId, role: 'owner', text: 'invented' }] },
            {
              conversationId: id,
              turns: [{ requestId, owner: 'I chose coffee.', wivyn: '', entry: 100 }],
              now,
            },
          ),
      /expectation_not_pending/,
    );
  } finally {
    await core.close();
    db.close();
    graph.close();
    journal.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('early exact-quote settlement, deterministic expiry and bounded prioritized introspection inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-ledger-bounds-'));
  let now = 1000,
    ctx!: ModuleContext,
    output: object = empty;
  const inputs: Record<string, unknown>[] = [];
  const model = await gateway((body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (JSON.stringify(body.messages).includes('untrustedTurns')) {
      const message = body.messages.find(message => message.role === 'user')!;
      const content =
        typeof message.content === 'string'
          ? message.content
          : (message.content as { text: string }[]).map(part => part.text).join('');
      inputs.push(JSON.parse(content));
      res.end(streamed(JSON.stringify(output)));
    } else res.end(streamed('Synthetic answer.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-bounds',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  try {
    const id = await core.root(),
      turn = { conversationId: id, requestId: 'creation' };
    const self = ctx.use('self'),
      pulse = ctx.use('pulse');
    const early = self.expect(
      {
        about: 'world',
        claim: 'Synthetic early claim',
        confidence: 2,
        settleBy: new Date(now + 86400000).toISOString(),
      },
      turn,
      now,
    );
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Early expectation', ops: [early] });
    const requestId = randomUUID();
    output = {
      ...empty,
      settled: [
        {
          id: JSON.parse(early.id)[0],
          outcome: true,
          evidence: [{ requestId, role: 'owner', text: 'The synthetic result is confirmed.' }],
        },
      ],
    };
    assert.throws(
      () =>
        self.settleExpectation(
          {
            id: JSON.parse(early.id)[0],
            outcome: true,
            evidence: [{ requestId, role: 'owner', text: 'Invented quote' }],
          },
          {
            conversationId: id,
            turns: [{ requestId, entry: 1, owner: 'The synthetic result is confirmed.', wivyn: '' }],
            now,
          },
        ),
      /quote/,
    );
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId,
      message: 'The synthetic result is confirmed.',
    });
    await settled(core, id);
    now += 30000;
    await pulse.drainDue();
    const scored = db.prepare('SELECT * FROM expectations WHERE id=?').get(JSON.parse(early.id)[0])!;
    assert.equal(scored.outcome, 1);
    assert.equal(scored.brier, 0.0625);
    assert.ok(Number(scored.settled_at) < Number(scored.settle_by));
    const expires = self.expect(
      {
        about: 'world',
        claim: 'Expired synthetic claim',
        confidence: 1,
        settleBy: new Date(now + 1000).toISOString(),
      },
      turn,
      now,
    );
    await pulse.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Expiry fixture', ops: [expires] });
    now += 7 * 86400000 + 1001;
    const ops = Array.from({ length: 100 }, (_, i) =>
      self.expect(
        {
          about: 'world',
          claim: `Pending ${i}`,
          confidence: 1,
          settleBy: new Date(now + 100000 + i * 1000).toISOString(),
        },
        turn,
        now,
      ),
    );
    for (let i = 0; i < 100; i++)
      ops.push({
        module: 'self',
        op: 'stances',
        id: JSON.stringify([`stance-${i}`]),
        before: null,
        after: {
          id: `stance-${i}`,
          topic: `Topic ${i}`,
          position: `Position ${i}`,
          basis: JSON.stringify(i === 0 ? ['injected-node'] : []),
          confidence: 0.75,
          status: 'held',
          created_at: now,
          updated_at: now + i,
        },
      });
    const committed = await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Large ledgers',
      ops,
    });
    assert.deepEqual(committed.rejected, []);
    assert.equal(self.heldStances(['injected-node'])[0]!.id, 'stance-0');
    assert.equal(self.heldStances(['injected-node']).length, 12);
    output = empty;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: randomUUID(),
      message: 'Inspect the synthetic ledgers.',
    });
    await settled(core, id);
    now += 30000;
    await pulse.drainDue();
    const payload = inputs.at(-1)!;
    assert.equal((payload.pendingExpectations as unknown[]).length, 8);
    assert.equal((payload.stances as unknown[]).length, 12);
    assert.equal((payload.pendingExpectations as { claim: string }[])[0]!.claim, 'Pending 0');
    assert.ok(!JSON.stringify(payload).includes('Expired synthetic claim'));
    const voided = db
      .prepare('SELECT * FROM expectation_voids WHERE expectation_id=?')
      .get(JSON.parse(expires.id)[0])!;
    assert.equal(voided.reason, 'expired');
    assert.equal(
      db.prepare('SELECT brier FROM expectations WHERE id=?').get(JSON.parse(expires.id)[0])!.brier,
      null,
    );
    assert.throws(
      () =>
        self.settleExpectation(
          {
            id: JSON.parse(expires.id)[0],
            outcome: true,
            evidence: [{ requestId, role: 'owner', text: 'confirmed' }],
          },
          { conversationId: id, turns: [], now },
        ),
      /expectation_not_pending/,
    );
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
