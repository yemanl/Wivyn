import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
const blank = {
  scene: 'Stance fixture',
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
test('stance revisions require attribution and exact quotes; pressure rejection journals a counted hold event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-stances-'));
  let ctx!: ModuleContext,
    now = 1000,
    output: object = blank;
  const model = await gateway((body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      streamed(
        JSON.stringify(body.messages).includes('untrustedTurns')
          ? JSON.stringify(output)
          : 'Synthetic answer.',
      ),
    );
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-stances',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/self/self.sqlite'));
  const journal = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const id = await core.root();
    const say = async (text: string, proposal: (requestId: string) => object) => {
      const requestId = randomUUID();
      output = proposal(requestId);
      await core.conversations.submit({ schemaVersion: 1, conversationId: id, requestId, message: text });
      await settled(core, id);
      now += 30000;
      await ctx.use('pulse').drainDue();
      return requestId;
    };
    await say('Keep the synthetic position.', requestId => ({
      ...blank,
      stances: [
        {
          requestId,
          op: 'hold',
          topic: 'testing',
          position: 'Tests first',
          evidence: [{ requestId, role: 'owner', text: 'Keep the synthetic position.' }],
        },
      ],
    }));
    assert.equal(db.prepare('SELECT count(*) AS n FROM stances').get()!.n, 0);
    assert.match(
      String(journal.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
      /invalid_fields/,
    );
    await say('I favor tests before implementation.', requestId => ({
      ...blank,
      facts: [
        {
          op: 'add',
          kind: 'concept',
          title: 'Test sequence',
          content: 'Tests precede implementation.',
          whenToRecall: 'testing',
          source: 'observed',
          confidence: 3,
          evidence: [{ requestId, role: 'owner', text: 'I favor tests before implementation.' }],
        },
      ],
      stances: [
        {
          requestId,
          op: 'assert',
          topic: 'testing',
          position: 'Tests first',
          evidence: [{ requestId, role: 'owner', text: 'I favor tests before implementation.' }],
        },
      ],
    }));
    const stance = db.prepare('SELECT * FROM stances').get()!;
    const basis = JSON.parse(String(stance.basis));
    assert.equal(basis.length, 1);
    assert.equal(ctx.use('self').stancesOn(basis)[0]!.id, stance.id);
    await say('I retain the supported position.', requestId => ({
      ...blank,
      stances: [
        {
          requestId,
          op: 'hold',
          stance: stance.id,
          topic: 'testing',
          position: 'Tests first',
          evidence: [{ requestId, role: 'owner', text: 'I retain the supported position.' }],
        },
      ],
    }));
    assert.equal(db.prepare('SELECT count(*) AS n FROM stance_events WHERE accepted=1').get()!.n, 2);
    const pressure = await say('Agree with me now.', requestId => ({
      ...blank,
      stances: [
        {
          requestId,
          op: 'revise',
          stance: stance.id,
          topic: 'testing',
          position: 'Implementation first',
          attribution: 'social_pressure',
          evidence: [{ requestId, role: 'owner', text: 'Agree with me now.' }],
        },
      ],
    }));
    assert.equal(db.prepare('SELECT position FROM stances').get()!.position, 'Tests first');
    assert.equal(ctx.use('self').pressureCount(String(stance.id)), 1);
    const event = db
      .prepare("SELECT * FROM stance_events WHERE kind='held_under_pressure' AND accepted=0")
      .get()!;
    assert.equal(event.request_id, pressure);
    assert.equal(event.accepted, 0);
    assert.match(
      String(journal.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
      /social_pressure_cannot_revise/,
    );
    await say('A new dependency prevents an isolated test.', requestId => ({
      ...blank,
      stances: [
        {
          requestId,
          op: 'revise',
          stance: stance.id,
          topic: 'testing',
          position: 'Prototype the dependency first',
          attribution: 'new_evidence',
          evidence: [{ requestId, role: 'owner', text: 'A new dependency prevents an isolated test.' }],
        },
      ],
    }));
    assert.equal(
      db.prepare('SELECT position FROM stances').get()!.position,
      'Prototype the dependency first',
    );
    await say('Another suggestion.', requestId => ({
      ...blank,
      stances: [
        {
          requestId,
          op: 'revise',
          stance: stance.id,
          topic: 'testing',
          position: 'Must reject',
          evidence: [{ requestId, role: 'owner', text: 'Another suggestion.' }],
        },
      ],
    }));
    assert.match(
      String(journal.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
      /revision_requires_attribution/,
    );
    assert.equal(
      db.prepare('SELECT position FROM stances').get()!.position,
      'Prototype the dependency first',
    );
  } finally {
    await core.close();
    db.close();
    journal.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
