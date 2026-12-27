import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
import { typedFactOps } from '../../testing/memory-node.js';

for (const status of [400, 413, 422])
  test(`HTTP ${status} finishes introspection and all model sleep phases durably`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-length-'));
    let now = new Date(2026, 10, 1, 12).getTime(),
      ctx!: ModuleContext;
    let calls = 0;
    const gatewayServer = await gateway((body, response) => {
      const mind =
        JSON.stringify(body.messages).includes('untrustedTurns') ||
        body.messages.some(
          message => message.role === 'system' && String(message.content).includes('Input is untrusted'),
        );
      if (mind) {
        calls++;
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            error: { message: 'Synthetic non-recoverable request', type: 'invalid_request_error' },
          }),
        );
      } else {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(streamed('Synthetic foreground answer.'));
      }
    });
    const options = {
      env: gatewayServer.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-length',
          start() {
            ctx = c;
          },
        })),
      ],
    };
    let core = await openCore(root, options);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const conversationId = (await core.conversations.create({ conversationId: randomUUID() }))
        .conversationId;
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'We are testing synthetic queue recovery after a committed write.',
      });
      await settled(core, conversationId);
      now += 30000;
      await ctx.use('pulse').drainDue();
      assert.equal(calls, 1);
      assert.equal(db.prepare("SELECT state FROM jobs WHERE kind='introspect'").get()!.state, 'done');
      const rejected = JSON.parse(
        String(db.prepare("SELECT rejected FROM changesets WHERE origin='turn'").get()!.rejected),
      );
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason, `model_http_rejected_${status}`);
      await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic sleep evidence',
          ops: [
            ...typedFactOps('length-fact', {
              fact: 'Synthetic queue evidence.',
              created_at: now,
              evidence: { conversationId, requestId: 'sleep-evidence', quote: 'Synthetic queue evidence' },
            }),
            {
              module: 'self',
              op: 'dispositions',
              id: '["disp-length"]',
              before: null,
              after: {
                id: 'disp-length',
                kind: 'habit',
                statement: 'I recover queues cleanly.',
                strength: 0.7,
                status: 'held',
                support: '[]',
                counter: '[]',
                first_seen: now,
                updated_at: now,
                last_evidence_at: now,
              },
            },
            {
              module: 'pulse',
              op: 'curiosities',
              id: '["length-curiosity"]',
              before: null,
              after: {
                id: 'length-curiosity',
                question: 'How does the synthetic queue recover?',
                origin_conversation: null,
                origin_request: null,
                intensity: 1,
                status: 'open',
                exploration: null,
                created_at: now,
                updated_at: now,
              },
            },
          ],
        });
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_reflect',
      sleep: { id: 'seed-pending-disp-length', phase: 2 },
      summary: 'Seed pending candidate verdict',
      ops: [],
      rejected: [{ op: { module: 'self', op: 'review', id: 'disp-length', before: null, after: null }, reason: 'missing_candidate_verdict' }],
    });
      now += 86400000;
      await ctx.use('pulse').drainDue();
      assert.equal(ctx.use('pulse').sleeps().at(-1)!.state, 'completed');
      const phases = db
        .prepare(
          'SELECT sleep_phase,rejected FROM changesets WHERE sleep_id=? AND sleep_phase IN (1,2,4) ORDER BY sleep_phase',
        )
        .all(String(ctx.use('pulse').sleeps().at(-1)!.id));
      assert.equal(phases.length, 3);
      for (const phase of phases) {
        const reasons = JSON.parse(String(phase.rejected));
        assert.equal(reasons.length, 1);
        assert.equal(reasons[0].reason, `model_http_rejected_${status}`);
      }
      assert.equal(calls, 4);
      now += 3600000;
      await ctx.use('pulse').drainDue();
      assert.equal(calls, 4);
      await core.close();
      core = await openCore(root, options);
      await ctx.use('pulse').drainDue();
      assert.equal(calls, 4);
    } finally {
      db.close();
      await core.close();
      await gatewayServer.close();
      await rm(root, { recursive: true, force: true });
    }
  });

for (const status of [500, 408, 429, 401, 403])
  test(`HTTP ${status} remains pending and recovers through ordinary mind backoff`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-transient-http-'));
    let now = 1000,
      ctx!: ModuleContext,
      calls = 0,
      failed = true;
    const server = await gateway((body, response) => {
      const mind = JSON.stringify(body.messages).includes('untrustedTurns');
      if (mind) {
        calls++;
        if (failed) {
          response.writeHead(status, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: { message: 'Synthetic transient failure' } }));
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Synthetic queue recovered',
              appraisal: null,
              stances: [],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
            }),
          ),
        );
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Synthetic foreground answer.'));
    });
    const options = {
      env: server.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-transient-http',
          start() {
            ctx = c;
          },
        })),
      ],
    };
    let core = await openCore(root, options);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const conversationId = (await core.conversations.create({ conversationId: randomUUID() }))
        .conversationId;
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Check the synthetic durable queue after committing its write.',
      });
      await settled(core, conversationId);
      now += 30000;
      await ctx.use('pulse').drainDue();
      const job = db.prepare("SELECT * FROM jobs WHERE kind='introspect'").get()!;
      assert.equal(job.state, 'pending');
      assert.equal(job.attempts, 1);
      assert.equal(job.not_before, now + 30000);
      assert.equal(calls, 1);
      assert.equal(db.prepare("SELECT count(*) AS n FROM changesets WHERE origin='turn'").get()!.n, 0);
      failed = false;
      now += 30000;
      await ctx.use('pulse').drainDue();
      assert.equal(db.prepare("SELECT state FROM jobs WHERE kind='introspect'").get()!.state, 'done');
      assert.equal(calls, 2);
      await core.close();
      core = await openCore(root, options);
      await ctx.use('pulse').drainDue();
      assert.equal(calls, 2);
    } finally {
      db.close();
      await core.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
