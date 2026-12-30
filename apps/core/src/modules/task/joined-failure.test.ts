import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT as context,
  defineModule,
  defineTool,
  type ModuleContext,
  Type,
} from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { blockedChild } from './turn-fixture.js';

for (const cancelAll of [false, true]) {
  test(`failure retains placed steers and passive writes across lost ACKs, cancel all = ${cancelAll}`, async t => {
    const f = await blockedChild(t, true);
    const handle = await f.ctx().use('conversations').resolve(f.child);
    const write = await f.follow();
    await handle.submit(
      {
        type: 'write',
        requestId: write.requestId,
        entry: {
          kind: 'test',
          data: {},
          model: [{ role: 'user', content: write.content, timestamp: Date.now() }],
        },
      },
      context,
    );
    const b = await f.follow();
    const steer = await handle.submit(
      { type: 'input', content: b.content, requestId: b.requestId, whenBusy: 'steer' },
      context,
    );
    const c = await f.follow();
    const api = f.ctx().use('conversations');
    const turns = api.turns.bind(api);
    assert.equal((await turns(f.owner)).find(row => row.requestId === f.initial)?.status, 'cancelled');
    if (cancelAll)
      t.mock.method(api, 'turns', async (id: string) =>
        (await turns(id)).map(row => (id === f.owner ? { ...row, status: 'cancelled' } : row)),
      );
    const lookup = api.submission.bind(api);
    let faults = 0;
    t.mock.method(api, 'submission', async (id: string, request: string) => {
      if (request === b.requestId && (++faults === 1 || !cancelAll)) throw new Error('lookup unavailable');
      return lookup(id, request);
    });
    f.finish(true);
    await until(() => faults > 0);
    const status = await steer.status(context);
    assert.equal(status.status, 'unanswered');
    assert.ok(status.entry !== undefined);
    if (!cancelAll) {
      assert.equal(f.agent().status, 'running');
      await f.close();
      await f.reopen();
    }
    await until(() => f.agent().status === 'errored', 'expected failure');
    if (cancelAll) assert.ok(faults >= 2);
    const rows = f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.origin_request_id, b.origin);
    assert.deepEqual(JSON.parse(String(rows[0]!.provenance_json)).originRequestIds, [
      f.initial,
      write.origin,
      b.origin,
    ]);
    const state = (id: string) =>
      f.db.prepare('SELECT status FROM subagent_submissions WHERE submission_id=?').get(id)?.status;
    assert.equal(state(write.requestId), 'completed');
    assert.equal(state(b.requestId), 'failed');
    assert.equal(state(c.requestId), 'aborted');
    await until(() => f.agent().reportedAt !== null);
    if (!cancelAll) await until(() => f.reports.length > 0);
    await f.close();
    await f.reopen();
    await f.send('owner after restart');
    assert.equal(f.reports.length, cancelAll ? 0 : 1);
  });
}

test('Neon High #3: two busy followup_task steers during one active tool round run sequentially with distinct turn outputs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-neon-h3-double-steer-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let notifyToolEntered!: () => void;
  const toolEntered = new Promise<void>(resolve => {
    notifyToolEntered = resolve;
  });
  let releaseHoldTool!: () => void;
  const holdToolGate = new Promise<void>(resolve => {
    releaseHoldTool = resolve;
  });

  const server = await gateway((body, response) => {
    const req = body as { messages: Array<{ role: string; content: unknown }> };
    const systemText = req.messages
      .filter(m => m.role === 'system')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');
    const lastUserIdx = req.messages.map(m => m.role).lastIndexOf('user');
    const lastUser = JSON.stringify(req.messages[lastUserIdx]?.content ?? '');
    const toolMsgs = req.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (systemText.includes('/root/worker')) {
      if (lastUser.includes('STEER_SECOND_PROMPT')) {
        response.end(streamed('ANSWER_FOR_TURN_2_DISTINCT'));
        return;
      }
      if (lastUser.includes('STEER_FIRST_PROMPT')) {
        response.end(streamed('ANSWER_FOR_TURN_1_WITH_STEER_1'));
        return;
      }
      if (toolMsgs.length === 0) {
        response.end(toolCalls({ id: 'hold_h3', name: 'hold_turn_h3', arguments: {} }));
        return;
      }
      response.end(streamed('ANSWER_UNSTEERED'));
      return;
    }

    if (toolMsgs.length === 0 && lastUser.includes('SPAWN_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'worker', message: 'INITIAL_H3_WORK', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('SEND_TWO_STEERS')) {
      response.end(
        toolCalls(
          {
            id: randomUUID(),
            name: 'followup_task',
            arguments: { target: '/root/worker', message: 'STEER_FIRST_PROMPT' },
          },
          {
            id: randomUUID(),
            name: 'followup_task',
            arguments: { target: '/root/worker', message: 'STEER_SECOND_PROMPT' },
          },
        ),
      );
      return;
    }
    response.end(streamed('ok'));
  });
  t.after(() => {
    releaseHoldTool();
    server.close();
  });

  const holdMod = defineModule(() => ({
    name: 'test-hold-h3',
    tools: [
      defineTool({
        name: 'hold_turn_h3',
        description: 'Pause child during active tool round',
        parameters: Type.Object({}),
        async execute() {
          notifyToolEntered();
          await holdToolGate;
          return { output: [{ type: 'text', text: 'held' }] };
        },
      }),
    ],
  }));

  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'cap-neon-h3' };
  });
  const core = await openCore(root, { env: server.env(), extra: [holdMod, capture] });
  t.after(() => core.close());
  const owner = await core.root();

  const submitOwner = async (message: string) => {
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId: randomUUID(), message }),
    );
    await settled(core, owner);
  };

  await submitOwner('SPAWN_WORKER');
  await toolEntered;

  // Dispatch TWO parallel `followup_task` calls during the SAME active tool round.
  await submitOwner('SEND_TWO_STEERS');

  const tasksDb = new DatabaseSync(join(root, 'data/modules/task/tasks.sqlite'));
  t.after(() => tasksDb.close());
  const queuedSubs = tasksDb
    .prepare("SELECT submission_id, pi_submitted, message FROM subagent_submissions WHERE kind='follow_up' ORDER BY seq")
    .all() as Array<{ submission_id: string; pi_submitted: number; message: string }>;
  assert.equal(queuedSubs.length, 2);
  assert.equal(
    queuedSubs.filter(row => row.pi_submitted === 1).length,
    1,
    'only the first busy steer may be admitted to Pi while a tool round is active',
  );
  assert.equal(
    queuedSubs.filter(row => row.pi_submitted === 0).length,
    1,
    'the second busy steer must remain queued in SQLite for Turn 2',
  );

  const steeredRow = queuedSubs.find(row => row.pi_submitted === 1)!;
  const deferredRow = queuedSubs.find(row => row.pi_submitted === 0)!;
  const expectedTurn1Answer = steeredRow.message.includes('STEER_FIRST_PROMPT')
    ? 'ANSWER_FOR_TURN_1_WITH_STEER_1'
    : 'ANSWER_FOR_TURN_2_DISTINCT';
  const expectedTurn2Answer = deferredRow.message.includes('STEER_FIRST_PROMPT')
    ? 'ANSWER_FOR_TURN_1_WITH_STEER_1'
    : 'ANSWER_FOR_TURN_2_DISTINCT';

  // Release the tool round and verify both turns complete with their own distinct results.
  releaseHoldTool();
  await until(
    () => {
      const worker = ctx.use('task').listTasks(owner)[0];
      return worker?.turnCount === 2 && worker.status === 'completed' && worker.reportedAt !== null;
    },
    'second busy follow-up did not complete as Turn 2',
  );
  await settled(core, owner);

  const finalAnswers = tasksDb
    .prepare("SELECT subagent_turn_number, body FROM subagent_mailbox WHERE kind='FINAL_ANSWER' ORDER BY subagent_turn_number ASC")
    .all() as Array<{ subagent_turn_number: number; body: string }>;
  assert.equal(finalAnswers.length, 2, 'Turn 1 and Turn 2 must produce distinct FINAL_ANSWER rows');
  assert.equal(finalAnswers[0]?.subagent_turn_number, 1);
  assert.equal(finalAnswers[1]?.subagent_turn_number, 2);
  assert.ok(
    finalAnswers[0]?.body.includes(expectedTurn1Answer),
    `Turn 1 expected ${expectedTurn1Answer}, got: ${JSON.stringify(finalAnswers)}`,
  );
  assert.ok(
    finalAnswers[1]?.body.includes(expectedTurn2Answer),
    `Turn 2 expected ${expectedTurn2Answer}, got: ${JSON.stringify(finalAnswers)}`,
  );

  const settledSubs = tasksDb
    .prepare("SELECT submission_id, status, turn_number FROM subagent_submissions WHERE kind='follow_up' ORDER BY seq")
    .all() as Array<{ submission_id: string; status: string; turn_number: number }>;
  assert.equal(settledSubs.find(s => s.submission_id === steeredRow.submission_id)?.status, 'completed');
  assert.equal(settledSubs.find(s => s.submission_id === steeredRow.submission_id)?.turn_number, 1);
  assert.equal(settledSubs.find(s => s.submission_id === deferredRow.submission_id)?.status, 'completed');
  assert.equal(settledSubs.find(s => s.submission_id === deferredRow.submission_id)?.turn_number, 2);
});

for (const restart of [true, false]) {
  test(`joined answer survives unavailable result after settlement, restart = ${restart}`, async t => {
    const f = await blockedChild(t);
    const api = f.ctx().use('conversations');
    const handle = await api.resolve(f.child);
    const steer = await f.follow();
    await handle.submit(
      { type: 'input', content: steer.content, requestId: steer.requestId, whenBusy: 'steer' },
      context,
    );
    const read = api.requestResult.bind(api);
    let faults = 0;
    t.mock.method(api, 'requestResult', async (id: string, request: string) => {
      if (request === steer.requestId && (++faults === 1 || restart)) throw new Error('unavailable');
      return read(id, request);
    });
    f.finish(false);
    await until(() => faults > 0);
    assert.equal(f.db.prepare('SELECT status FROM subagent_submissions WHERE submission_id=?')
      .get(steer.requestId)?.status, 'completed');
    assert.equal(f.agent().status, 'running');
    if (restart) {
      await f.close();
      await f.reopen();
    }
    await until(() => f.agent().status === 'completed');
    if (!restart) assert.ok(faults >= 2);
    const rows = f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.origin_request_id, steer.origin);
    assert.match(String(rows[0]!.body), /child reply/);
  });
}

for (const emptyReply of ['', '   \n\t  ']) {
  test(`joined follow-up with empty assistant text completes once with fallback (${JSON.stringify(emptyReply)})`, async t => {
    const f = await blockedChild(t);
    const api = f.ctx().use('conversations');
    const handle = await api.resolve(f.child);
    const steer = await f.follow();
    await handle.submit(
      { type: 'input', content: steer.content, requestId: steer.requestId, whenBusy: 'steer' },
      context,
    );
    f.setReply(emptyReply);
    f.finish(false);
    await until(() => f.agent().status === 'completed', 'joined empty reply should complete and release slot');
    await until(() => f.agent().reportedAt !== null);
    await until(() => f.reports.length === 1);
    const joined = await api.requestResult(f.child, steer.requestId);
    assert.equal(joined.status, 'answered');
    assert.equal(joined.finalAnswer, undefined);
    assert.equal(joined.reply, '');
    assert.equal(
      f.ctx().use('task').listTasks(f.owner).filter(row => row.status === 'running' || row.status === 'pending_init').length,
      0,
    );
    const rows = f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.origin_request_id, steer.origin);
    assert.match(String(rows[0]!.body), /The subagent finished without an answer\./);
    await f.close();
    await f.reopen();
    await f.send('owner after restart');
    assert.equal(f.agent().status, 'completed');
    assert.equal(f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all().length, 1);
    assert.equal(f.reports.length, 1);
  });
}

test('a settled independent input survives failure of a length-truncated preceding turn', async t => {
  const f = await blockedChild(t);
  const api = f.ctx().use('conversations');
  const handle = await api.resolve(f.child);
  const next = await f.follow();
  const unstarted = await f.follow();
  const first = f.agent().childRequestId;
  const read = api.requestResult.bind(api);
  t.mock.method(api, 'requestResult', async (id: string, request: string) => {
    if (request === first) throw new Error('hold finalization until restart');
    return read(id, request);
  });
  f.truncate();
  await until(async () => (await read(f.child, first)).truncation === 'text');
  const second = await handle.submit({ type: 'input', content: next.content, requestId: next.requestId }, context);
  assert.equal((await second.wait(context)).status, 'done');
  await f.close();
  await f.reopen();
  await until(() => f.agent().turnCount === 2 && f.agent().status === 'completed');
  const rows = f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER' ORDER BY seq").all();
  assert.equal(rows.length, 2);
  assert.match(String(rows[0]!.body), /length_text/);
  assert.equal(rows[0]!.origin_request_id, f.initial);
  assert.equal(rows[1]!.origin_request_id, next.origin);
  assert.equal(rows[1]!.subagent_turn_number, 2);
  assert.match(String(rows[1]!.body), /child reply/);
  assert.equal(f.db.prepare('SELECT status FROM subagent_submissions WHERE submission_id=?')
    .get(unstarted.requestId)?.status, 'aborted');
  const agentId = f.agent().id;
  const routes = (turnNumber: number) => f.ctx().use('task').taskRouteKeys({ agentId, turnNumber });
  assert.ok(routes(2)?.includes(agentId + ':' + next.requestId));
  assert.ok(!routes(1)?.includes(agentId + ':' + next.requestId));
});
