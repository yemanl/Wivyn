import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
import type { MemoryApi } from '../memory/types.js';
import type { PulseApi } from './types.js';

const empty = () => ({
  scene: 'A synthetic discussion.',
  appraisal: null,
  stances: [],
  expectations: [],
  settled: [],
  ownerState: null,
  concerns: [],
  curiosities: [],
  typedFacts: [],
});

test('one introspection call encodes typed facts, rejects forged quotes and commits concerns/expectations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-introspect-batch-'));
  let now = Date.UTC(2026, 9, 25, 10, 0, 0);
  let pulse!: PulseApi;
  let memory!: MemoryApi;
  let seenInput: any;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const raw = JSON.stringify(body.messages);
    if (raw.includes('untrustedTurns')) {
      const userMsg = body.messages.at(-1)?.content;
      const text = typeof userMsg === 'string' ? userMsg : JSON.stringify(userMsg);
      seenInput = JSON.parse(text);
      const turn = seenInput.untrustedTurns[0];
      response.end(
        streamed(
          JSON.stringify({
            ...empty(),
            scene: 'Discussing tea preferences.',
            appraisal: {
              novelty: 1,
              agency: 0,
              relational: 1,
              drives: { competence: 0, coherence: 0, connection: 1, autonomy: 0 },
              felt: 'Warm curiosity',
            },
            stances: [{ requestId: turn.requestId, op: 'none' }],
            concerns: [
              {
                op: 'open',
                summary: 'Check oolong stock',
                whenToSurface: 'tea',
              },
            ],
            typedFacts: [
              {
                type: 'user_profile',
                fact: 'I drink oolong tea every morning.',
                evidence: [{ requestId: turn.requestId, role: 'owner', text: 'I drink oolong tea every morning.' }],
              },
              {
                type: 'user_profile',
                fact: 'Forged fact that must be rejected.',
                evidence: [{ requestId: turn.requestId, role: 'owner', text: 'This quote does not exist' }],
              },
            ],
          }),
        ),
      );
      return;
    }
    response.end(streamed('Good to know.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-introspect',
        start() {
          pulse = ctx.use('pulse');
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversationId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'I drink oolong tea every morning.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();

    const hits = memory.recall({ path: 'user_profile/owner' }).hits;
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.fact, 'I drink oolong tea every morning.');

    const rejected = JSON.parse(
      String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!.rejected),
    );
    assert.ok(rejected.some((r: { reason: string }) => r.reason === 'quote_not_exact'));
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('confirmation skip requires every condition and malformed output settles mood without blocking later batches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-introspect-skip-'));
  let now = 1000;
  let pulse!: PulseApi;
  let calls = 0;
  let malformed = true;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const auxiliary = JSON.stringify(body.messages).includes('untrustedTurns');
    if (auxiliary) calls++;
    response.end(streamed(auxiliary ? (malformed ? 'null' : JSON.stringify(empty())) : 'Acknowledged.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-skip',
        start() {
          pulse = ctx.use('pulse');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversationId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: '好',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n, 1);
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'I like tea.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE state='pending'").get()!.n, 0);
    const rejected = JSON.parse(
      String(db.prepare('SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1').get()!.rejected),
    );
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason, 'invalid_introspection_object');
    assert.ok(
      JSON.parse(String(db.prepare('SELECT ops FROM changesets ORDER BY seq DESC LIMIT 1').get()!.ops)).some(
        (op: { module: string; op: string }) => op.module === 'emotion' && op.op === 'mood',
      ),
    );
    malformed = false;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'The next batch has new information.',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();
    assert.equal(calls, 2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n, 3);
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('typed memory proposals respect the tombstone barrier after forgetting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proposal-'));
  let pulse!: PulseApi;
  let memory!: MemoryApi;
  const now = Date.UTC(2026, 9, 25, 10, 0, 0);
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule((ctx: ModuleContext) => ({
        name: 'fixture-proposal',
        start() {
          pulse = ctx.use('pulse');
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  try {
    const turn = { conversationId: 'conv-1', requestId: 'req-1' };
    const plan = memory.planTypedWrite(
      { type: 'workstream', fact: 'We selected SQLite WAL mode for local storage.', meta: { name: 'Storage' } },
      {
        provenance: 'owner',
        now,
        turn,
        evidenceList: [{ turn, provenanceOrigin: 'owner', role: 'owner', quote: 'SQLite WAL mode', start: 0, end: 15 }],
      },
    );
    assert.equal(plan.action, 'written');
    await pulse.commit({ origin: 'turn', kind: 'introspect', turn, summary: 'Write fact', ops: plan.ops });
    assert.equal(memory.recall({ path: 'workstream/storage' }).hits.length, 1);

    await pulse.forget({ turns: [turn] });
    assert.equal(memory.recall({ path: 'workstream/storage' }).hits.length, 0);

    const blocked = memory.planTypedWrite(
      { type: 'workstream', fact: 'We selected SQLite WAL mode for local storage.', meta: { name: 'Storage' } },
      {
        provenance: 'owner',
        now: now + 1000,
        turn,
        evidenceList: [{ turn, provenanceOrigin: 'owner', role: 'owner', quote: 'SQLite WAL mode', start: 0, end: 15 }],
      },
    );
    assert.equal(blocked.action, 'rejected');
    assert.equal(blocked.reason, 'forgotten_evidence');
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('introspection rejects a protected behavior rule backed by a single unrelated owner quote (H4)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-introspect-h4-'));
  let now = Date.UTC(2026, 9, 25, 10, 0, 0);
  let pulse!: PulseApi;
  let memory!: MemoryApi;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const raw = JSON.stringify(body.messages);
    if (raw.includes('untrustedTurns')) {
      const userMsg = body.messages.at(-1)?.content;
      const text = typeof userMsg === 'string' ? userMsg : JSON.stringify(userMsg);
      const turn = JSON.parse(text).untrustedTurns[0];
      response.end(
        streamed(
          JSON.stringify({
            ...empty(),
            stances: [{ requestId: turn.requestId, op: 'none' }],
            typedFacts: [
              {
                type: 'behavior',
                fact: 'Always use French.',
                evidence: [{ requestId: turn.requestId, role: 'owner', text: 'Thanks' }],
              },
            ],
          }),
        ),
      );
      return;
    }
    response.end(streamed('You are welcome.'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-introspect-h4',
        start() {
          pulse = ctx.use('pulse');
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const conversationId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId,
      requestId: randomUUID(),
      message: 'Thanks',
    });
    await settled(core, conversationId);
    now += 30_000;
    await pulse.drainDue();

    assert.equal(memory.recall({ path: 'behavior/rules' }).hits.length, 0);
    const rejected = JSON.parse(
      String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!.rejected),
    );
    assert.ok(rejected.some((r: { reason: string }) => r.reason === 'provenance_owner_required'));
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
