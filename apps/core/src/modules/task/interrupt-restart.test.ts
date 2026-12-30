import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { SubmissionSchema } from '@wivyn/protocol';
import { LiveDoc } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '../../runtime/module.js';
import { until } from '../../testing/core.js';
import { blockedChild } from './turn-fixture.js';

test('paused restart marks a live child and lost-ACK steer, then retries settlement after resume', async t => {
  const f = await blockedChild(t);
  const other = randomUUID();
  await f.core().conversations.create({ conversationId: other });
  const steer = await f.follow();
  const handle = await f.ctx().use('conversations').resolve(f.child);
  await handle.submit(
    { type: 'input', content: steer.content, requestId: steer.requestId, whenBusy: 'steer' },
    context,
  );
  await f.close();
  f.db.exec(`UPDATE subagents SET interrupt_pending=1;
    CREATE TABLE transitions(n INTEGER);
    CREATE TRIGGER interrupted AFTER UPDATE OF status ON subagents WHEN NEW.status='interrupted'
    BEGIN INSERT INTO transitions VALUES(1); END;`);
  const live = () => f.ctx().harness().snapshot(LiveDoc, handle.id, context);
  let attempts = 0;
  await f.reopen(false, ctx => ({
    name: 'withdraw-fault',
    start() {
      const api = ctx.use('conversations');
      const lookup = api.submission.bind(api);
      t.mock.method(api, 'submission', async (id: string, request: string) => {
        if (request === steer.requestId && !attempts++) throw new Error('withdrawal unavailable');
        return lookup(id, request);
      });
    },
  }));
  await until(() => attempts >= 2);
  assert.equal(await f.ctx().use('conversations').waitForPreResume(), true);
  assert.equal((await f.ctx().harness().inspect(context)).scheduling, 'paused');
  assert.ok((await live())?.run);
  assert.equal(f.agent().interruptPending, true);
  await f.close();

  let delayed = true;
  let kills = 0;
  await f.reopen(true, ctx => ({
    name: 'delay-kill',
    start() {
      t.mock.method(ctx.use('processes'), 'killForChild', async () => {
        kills++;
        if (delayed) throw new Error('still draining');
      });
    },
  }));
  await until(() => kills > 0);
  assert.equal(await f.ctx().use('conversations').ensureRecovered(), true);
  const requestId = randomUUID();
  await f.core().conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: other,
      requestId,
      message: 'unrelated conversation',
    }),
  );
  await until(
    async () => (await f.ctx().use('conversations').requestResult(other, requestId)).status === 'answered',
  );
  await f.send('follow-worker');
  assert.match(f.results.at(-1)!, /still draining/);
  assert.equal(f.agent().interruptPending, true);
  assert.equal(f.agent().status, 'running');
  delayed = false;
  await until(() => f.agent().status === 'interrupted');
  assert.equal(f.agent().interruptPending, false);
  assert.ok(!(await live())?.run);
  assert.equal(f.db.prepare('SELECT * FROM transitions').all().length, 1);
  assert.equal(f.db.prepare("SELECT * FROM subagent_submissions WHERE status!='aborted'").all().length, 0);
  assert.equal(f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all().length, 0);
  f.release();
  await f.send('follow-worker');
  await until(() => f.agent().status === 'completed');
});

test('retired work remains marked for cleanup until Pi scheduling resumes', async t => {
  const f = await blockedChild(t);
  const child = await f.ctx().use('conversations').resolve(f.child);
  await f.close();
  f.db.exec("UPDATE subagents SET status='shutdown', retired=1, cleanup_pending=1");
  const pending = () => f.db.prepare('SELECT cleanup_pending FROM subagents').get()?.cleanup_pending;
  await f.reopen(false);
  assert.equal(await f.ctx().use('conversations').waitForPreResume(), true);
  assert.equal(pending(), 1);
  assert.ok((await f.ctx().harness().snapshot(LiveDoc, child.id, context))?.run);
  await f.close();
  await f.reopen();
  await until(() => pending() === 0);
  assert.ok(!(await f.ctx().harness().snapshot(LiveDoc, child.id, context))?.run);
  assert.equal(f.reports.length, 0);
});

test('Neon High #3: interrupt drains active LiveDoc.run even when row.childRequestId is already settled', async t => {
  const f = await blockedChild(t);
  const agentId = f.agent().id;
  const firstChildReqId = f.agent().childRequestId;

  // Let Turn 1 settle in Pi (`status === 'done'`), then verify `abortAndDrainActiveTurnUnlocked`
  // still invokes `handle.abort()` whenever `LiveDoc.run` is active even though `row.childRequestId`
  // is already settled.
  f.finish(false);
  await until(() => f.agent().status === 'completed');
  const firstSub = await f.ctx().use('conversations').submission(f.child, firstChildReqId);
  assert.equal((await firstSub?.status(context))?.status, 'done');

  await f.close();
  f.db.exec(`UPDATE subagents SET status='running', interrupt_pending=0, ended_at=NULL WHERE id='${agentId}'`);

  await f.reopen(true);
  const liveChild = await f.ctx().use('conversations').resolve(f.child);
  const { abortAndDrainActiveTurnUnlocked } = await import('./background-execution.js');
  let abortCalls = 0;
  const origAbort = liveChild.abort.bind(liveChild);
  t.mock.method(liveChild, 'abort', async (...args: Parameters<typeof origAbort>) => {
    abortCalls += 1;
    return origAbort(...args);
  });

  await abortAndDrainActiveTurnUnlocked(
    {
      conversations: f.ctx().use('conversations'),
      hasActiveRun: async () => true,
      activeSubmissions: new Map(),
      activeWatchers: new Set(),
      isStopped: () => false,
      stopSignal: () => new AbortController().signal,
      interruptDrainTimeoutMs: 3_000,
      watchSubmission: () => {},
    },
    { ...f.agent(), childRequestId: firstChildReqId },
    liveChild,
  );
  assert.equal(abortCalls, 1, 'handle.abort() must still be invoked when LiveDoc.run is active even if childRequestId is settled');
  assert.ok(!(await f.ctx().harness().snapshot(LiveDoc, liveChild.id, context))?.run);
});
