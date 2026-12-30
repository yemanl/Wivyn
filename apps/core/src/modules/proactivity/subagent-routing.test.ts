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
import { blockedChild } from '../task/turn-fixture.js';
import { allConstraints } from './policy.js';
import { startConfigurableTelegram } from './telegram-fixture.js';

for (const mode of ['idle', 'joined', 'failed', 'queued restart'] as const) {
  test(`muted routine follow-up remains muted after policy relaxation and restart (${mode})`, async t => {
    const f = await blockedChild(t);
    const token = '123456:TEST_TOKEN';
    const telegram = await startConfigurableTelegram(token, () => false);
    t.after(() => telegram.close());
    await f.core().channels.configure({
      enabled: true,
      botToken: token,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['A'],
    });
    await f.core().proactivity.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'both' });
    const api = () => f.ctx().use('proactivity');
    const first = f.agent().reportRequestId;
    if (mode === 'idle') {
      f.finish(false);
      await until(() => f.reports.length === 1);
    }
    const auto = await f.core().automations.create({
      name: 'restricted',
      mode: 'agent',
      conversationId: f.owner,
      prompt: 'follow-worker',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      delivery: 'muted',
    });
    await f.core().automations.runNow({ id: auto.id });
    const row = f.db.prepare("SELECT * FROM subagent_submissions WHERE kind='follow_up'").get();
    assert.ok(row?.route_key);
    await f.core().automations.update({ id: auto.id, delivery: 'immediate' });
    if (mode === 'queued restart') {
      assert.equal(row.status, 'queued');
      assert.equal(row.pi_submitted, 0);
      await f.close();
      f.release();
      await f.reopen();
      await until(() => f.agent().turnCount === 2 && f.agent().reportedAt !== null);
    } else if (mode !== 'idle') {
      const child = await f.ctx().use('conversations').resolve(f.child);
      await child.submit(
        {
          type: 'input',
          requestId: String(row.submission_id),
          content: String(row.message),
          whenBusy: 'steer',
        },
        context,
      );
      f.finish(mode === 'failed');
    }
    if (mode !== 'queued restart') await until(() => f.reports.length === (mode === 'idle' ? 2 : 1));
    const requestId = f.agent().reportRequestId;
    const sourceId = f.agent().id;
    const probe = (id: string) =>
      api().submit({
        dedupKey: randomUUID(),
        sourceKind: 'task',
        sourceId,
        conversationId: f.owner,
        requestId: id,
        title: 'report',
        body: 'private',
        urgency: 'normal',
      });
    assert.equal(probe(requestId).decision, 'suppressed_muted');
    await f.close();
    await f.reopen();
    assert.equal(probe(requestId).decision, 'suppressed_muted');
    await api().flushDeliveries();
    assert.equal(telegram.sent.length, 0);
    assert.equal((await f.core().proactivity.digestItems({})).items.length, 0);
    assert.equal((await api().generateBriefing({ deliver: true })).taskChangeCount, 0);
    if (mode === 'idle') {
      await f.follow();
      await until(() => f.agent().turnCount === 3 && f.agent().reportedAt !== null);
      assert.equal(probe(f.agent().reportRequestId).decision, 'suppressed_muted');
      assert.equal(probe(first).decision, 'delivered');
    }
  });
}

for (const reversed of [false, true]) {
  test(`a new delegation inherits both targets of a coalesced report, reversed = ${reversed}`, async t => {
    const f = await blockedChild(t);
    f.finish(false);
    await until(() => f.reports.length === 1);
    const api = () => f.ctx().use('proactivity');
    const auto = await f.core().automations.create({
      name: 'targeted',
      mode: 'agent',
      prompt: 'check',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      deliveryChannel: 'telegram',
      delivery: 'immediate',
    });
    const token = '123456:TEST_TOKEN';
    const telegram = await startConfigurableTelegram(token, () => false);
    t.after(() => telegram.close());
    await f.core().channels.configure({
      enabled: true,
      botToken: token,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['A', 'B'],
    });
    await f.core().proactivity.updatePreferences({ quietHours: { enabled: false } });
    const ids = [randomUUID(), randomUUID()];
    const requestId = randomUUID();
    for (const [i, id] of ids.entries()) {
      const runId = randomUUID();
      api().captureRoutine('run:' + runId, { ...auto, deliveryTarget: i ? 'B' : 'A' });
      api().captureTasks([id], { runId });
      f.db
        .prepare(`INSERT INTO subagents
        (id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name, delegated_task,
        delegated_request_id, outreach_origin, child_request_id, description, prompt, status,
        report_request_id, reported_at, created_at, ended_at)
        VALUES (?,?,?,?,'/root',?,'work',?,?,?,'work','work','completed',?,1,1,1)`)
        .run(
          id,
          f.owner,
          f.owner,
          '/root/source' + i,
          'source' + i,
          randomUUID(),
          'routine:' + auto.id,
          randomUUID(),
          randomUUID(),
        );
    }
    if (reversed) ids.reverse();
    const contributors = ids.map(agentId => ({
      agentId,
      turnNumber: 1,
      kind: 'FINAL_ANSWER',
      status: 'finished',
    }));
    f.db
      .prepare(`INSERT INTO subagent_mailbox_batches
      (batch_id, tree_id, recipient_agent_id, delivery_kind, submission_id, message_ids_json,
      rendered_payload, report_meta_json, status, created_at, delivered_at)
      VALUES (?,?,?,'parent_wake',?,'[]','work',?,'delivered',1,1)`)
      .run(randomUUID(), f.owner, f.owner, requestId, JSON.stringify({ contributors }));
    await f
      .ctx()
      .use('conversations')
      .admitInternalReport({
        conversationId: f.owner,
        requestId,
        message: 'start-descendant',
        report: {
          taskId: ids[0]!,
          status: 'finished',
          kind: 'subagent',
          description: 'combined',
          contributors: ids.map(taskId => ({ taskId, status: 'finished' })),
        },
      });
    const descendant = () =>
      f
        .ctx()
        .use('task')
        .listTasks(f.owner)
        .find(r => r.taskName === 'descendant');
    await until(() => descendant()?.status === 'completed');
    const child = descendant()!;
    await until(() => descendant()?.reportedAt != null);
    await f.close();
    await f.reopen();
    const probe = () =>
      api().submit({
        sourceKind: 'task',
        sourceId: child.id,
        conversationId: f.owner,
        requestId: child.reportRequestId,
        title: 'check',
        body: 'result',
        urgency: 'normal',
        dedupKey: randomUUID(),
      });
    assert.equal(probe().decision, 'suppressed_no_channel');
    const store = f.database();
    t.after(() => store.close());
    const key = 'task:' + child.id + ':' + child.childRequestId;
    const route = JSON.parse(
      String(store.prepare('SELECT route FROM outreach_routes WHERE source=?').get(key)?.route),
    );
    assert.deepEqual(
      [...allConstraints(route.constraints)]
        .flatMap(r => (r.deliveryTarget ? [r.deliveryTarget] : []))
        .sort(),
      ['A', 'B'],
    );
    assert.equal(telegram.sent.length, 0);
    await f.core().automations.delete({ id: auto.id });
    assert.equal(probe().decision, 'suppressed_muted');
    store.prepare('DELETE FROM outreach_routes WHERE source=?').run(key);
    assert.equal(probe().decision, 'suppressed_muted');
  });
}

test('a reused agent cannot combine two automation identities or assume a missing legacy follow-up was owner work', async t => {
  const f = await blockedChild(t);
  f.finish(false);
  await until(() => f.reports.length === 1);
  const first = f.agent().reportRequestId;
  for (const name of ['first', 'second']) {
    const auto = await f.core().automations.create({
      name,
      mode: 'agent',
      conversationId: f.owner,
      prompt: 'follow-worker',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      delivery: 'immediate',
    });
    await f.core().automations.runNow({ id: auto.id });
    await until(() => f.reports.length === (name === 'first' ? 2 : 3));
  }
  const probe = (requestId: string) =>
    f.ctx().use('proactivity').submit({
      sourceKind: 'task',
      sourceId: f.agent().id,
      conversationId: f.owner,
      requestId,
      title: 'private',
      body: 'result',
      urgency: 'normal',
      dedupKey: randomUUID(),
    });
  assert.equal(probe(f.agent().reportRequestId).decision, 'suppressed_muted');
  const second = f.db.prepare('SELECT report_request_id FROM subagent_reports WHERE turn_number=2').get()!;
  f.db.exec('UPDATE subagent_submissions SET route_key=NULL WHERE turn_number=2');
  assert.equal(probe(String(second.report_request_id)).decision, 'suppressed_muted');
  assert.notEqual(probe(first).decision, 'suppressed_muted');
});

test('Neon High #1: interrupted placed steer retains muted routine constraints on subsequent owner reuse', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-neon-h1-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseHoldTool!: () => void;
  const holdToolGate = new Promise<void>(resolve => {
    releaseHoldTool = resolve;
  });
  let notifyToolEntered!: () => void;
  const toolEntered = new Promise<void>(resolve => {
    notifyToolEntered = resolve;
  });
  let notifySteerPlaced!: () => void;
  const steerPlacedRunning = new Promise<void>(resolve => {
    notifySteerPlaced = resolve;
  });
  let releaseSteerStream!: () => void;
  const steerStreamGate = new Promise<void>(resolve => {
    releaseSteerStream = resolve;
  });

  const server = await gateway(async (body, response) => {
    const req = body as { messages: Array<{ role: string; content: unknown }> };
    const systemText = req.messages
      .filter(m => m.role === 'system')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');
    const lastUserIdx = req.messages.map(m => m.role).lastIndexOf('user');
    const lastUser = JSON.stringify(req.messages[lastUserIdx]?.content ?? '');
    const toolMsgs = req.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    const allText = JSON.stringify(req.messages);

    if (systemText.includes('/root/worker')) {
      if (lastUser.includes('OWNER_REUSE_TURN2')) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(streamed('Turn 2 answer after seeing interrupted steer history'));
        return;
      }
      if (allText.includes('RESTRICTED_STEER_PROMPT')) {
        notifySteerPlaced();
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.flushHeaders();
        await Promise.race([
          steerStreamGate,
          new Promise<void>(resolve => response.on('close', resolve)),
        ]);
        if (!response.writableEnded) response.end();
        return;
      }
      if (toolMsgs.length === 0) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(toolCalls({ id: 'hold_1', name: 'hold_turn_h1', arguments: {} }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Turn 1 unexpected finish'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (toolMsgs.length === 0 && lastUser.includes('START_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'worker', message: 'INITIAL_OWNER_WORK', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('ROUTINE_STEER_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/worker', message: 'RESTRICTED_STEER_PROMPT' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('INTERRUPT_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'interrupt_agent',
          arguments: { target: '/root/worker' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('OWNER_REUSE')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/worker', message: 'OWNER_REUSE_TURN2' },
        }),
      );
      return;
    }
    response.end(streamed('ok'));
  });
  t.after(() => {
    releaseHoldTool();
    releaseSteerStream();
    server.close();
  });

  const holdToolModule = defineModule(() => ({
    name: 'test-hold-h1',
    tools: [
      defineTool({
        name: 'hold_turn_h1',
        description: 'Pause child during active tool round',
        parameters: Type.Object({}),
        async execute() {
          notifyToolEntered();
          await holdToolGate;
          return { output: [{ type: 'text', text: 'released' }] };
        },
      }),
    ],
  }));

  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'cap-neon-h1' };
  });
  let core = await openCore(root, { env: server.env(), extra: [holdToolModule, capture] });
  t.after(() => core.close());
  await core.proactivity.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'desktop' });
  const owner = await core.root();

  const submitOwner = async (message: string) => {
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId: randomUUID(), message }),
    );
    await settled(core, owner);
  };

  await submitOwner('START_WORKER');
  await toolEntered;

  const auto = await core.automations.create({
    name: 'muted-steer',
    mode: 'agent',
    conversationId: owner,
    prompt: 'ROUTINE_STEER_WORKER',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    delivery: 'muted',
  });
  await core.automations.runNow({ id: auto.id });

  const tasksDb = new DatabaseSync(join(root, 'data/modules/task/tasks.sqlite'));
  t.after(() => tasksDb.close());
  const steerRow = tasksDb.prepare("SELECT * FROM subagent_submissions WHERE kind='follow_up'").get();
  assert.ok(steerRow, 'follow-up submission must exist');
  assert.equal(steerRow.pi_submitted, 1, 'busy follow-up during active tool round must be admitted as Pi steer');
  assert.equal(steerRow.started_at, null, 'joined steer initially has null started_at');

  // Release tool so Pi places the muted steer into `/root/worker` transcript and starts generating on it.
  releaseHoldTool();
  await steerPlacedRunning;

  // Relax automation to immediate before interrupt to prove the captured muted constraint is preserved.
  await core.automations.update({ id: auto.id, delivery: 'immediate' });

  // Interrupt `/root/worker` while the placed steer is mid-flight.
  const interruptPromise = submitOwner('INTERRUPT_WORKER');
  releaseSteerStream();
  await interruptPromise;

  await until(() => ctx.use('task').listTasks(owner)[0]?.status === 'interrupted', 'worker did not interrupt');
  const afterInterrupt = tasksDb.prepare("SELECT * FROM subagent_submissions WHERE kind='follow_up'").get();
  assert.equal(afterInterrupt?.status, 'aborted');
  assert.ok(afterInterrupt?.started_at !== null, 'placed interrupted steer must persist started_at');

  // Owner reuses `/root/worker` for Turn 2; Turn 2 report must still inherit the muted steer constraint.
  await submitOwner('OWNER_REUSE');
  await until(
    () => {
      const task = ctx.use('task').listTasks(owner)[0];
      return task?.turnCount === 2 && task.status === 'completed' && task.reportedAt !== null;
    },
    'owner reuse turn 2 did not complete and report',
  );
  await settled(core, owner);

  const worker = ctx.use('task').listTasks(owner)[0]!;
  const probe = () =>
    ctx.use('proactivity').submit({
      dedupKey: randomUUID(),
      sourceKind: 'task',
      sourceId: worker.id,
      conversationId: owner,
      requestId: worker.reportRequestId,
      title: 'reused report',
      body: 'contains interrupted steer history',
      urgency: 'normal',
    });

  assert.equal(probe().decision, 'suppressed_muted');
  assert.equal((await ctx.use('proactivity').generateBriefing({ deliver: true })).taskChangeCount, 0);

  // Reopen Core and confirm constraint survives restart.
  await core.close();
  core = await openCore(root, { env: server.env(), extra: [holdToolModule, capture] });
  await ctx.use('conversations').recovered();
  assert.equal(probe().decision, 'suppressed_muted');
  assert.equal((await ctx.use('proactivity').generateBriefing({ deliver: true })).taskChangeCount, 0);
});

test('Neon High #2: send_message from muted routine and from routine-owned sibling propagates outreach constraints', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-neon-h2-'));
  t.after(() => rm(root, { recursive: true, force: true }));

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

    if (systemText.includes('/root/routine_sib')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: randomUUID(),
            name: 'send_message',
            arguments: { target: '/root/owner_sib', message: 'SIBLING_SECRET_CONTENT' },
          }),
        );
        return;
      }
      response.end(streamed('routine_sib sent sibling message'));
      return;
    }
    if (systemText.includes('/root/owner_worker') || systemText.includes('/root/owner_sib')) {
      response.end(streamed('owner worker finished'));
      return;
    }

    if (toolMsgs.length === 0 && lastUser.includes('SPAWN_OWNER_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'owner_worker', message: 'Initial owner work', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('ROUTINE_SEND_TO_OWNER_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'send_message',
          arguments: { target: '/root/owner_worker', message: 'ROUTINE_SECRET_CONTENT' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('FOLLOWUP_OWNER_WORKER')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/owner_worker', message: 'Turn 2 after routine send_message' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('SPAWN_OWNER_SIB')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'owner_sib', message: 'Initial sibling owner work', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('ROUTINE_SPAWN_SIB')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'routine_sib', message: 'Message owner_sib with secret', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('FOLLOWUP_OWNER_SIB')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/owner_sib', message: 'Turn 2 after sibling send_message' },
        }),
      );
      return;
    }
    response.end(streamed('ok'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'cap-neon-h2' };
  });
  let core = await openCore(root, { env: server.env(), extra: [capture] });
  t.after(() => core.close());
  await core.proactivity.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'desktop', maxPerHour: 100 });
  const owner = await core.root();

  const submitOwner = async (message: string) => {
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId: randomUUID(), message }),
    );
    await settled(core, owner);
  };
  const taskByName = (name: string) => ctx.use('task').listTasks(owner).find(row => row.taskName === name);
  const probe = (sourceId: string, requestId: string) =>
    ctx.use('proactivity').submit({
      dedupKey: randomUUID(),
      sourceKind: 'task',
      sourceId,
      conversationId: owner,
      requestId,
      title: 'report',
      body: 'private',
      urgency: 'normal',
    });

  // Case A: Muted routine calls `send_message` targeting an idle owner-originated subagent.
  await submitOwner('SPAWN_OWNER_WORKER');
  await until(() => {
    const row = taskByName('owner_worker');
    return row?.status === 'completed' && row.reportedAt !== null;
  });
  await settled(core, owner);
  const ownerWorkerTurn1Report = taskByName('owner_worker')!.reportRequestId;
  const ownerWorkerId = taskByName('owner_worker')!.id;
  assert.equal(probe(ownerWorkerId, ownerWorkerTurn1Report).decision, 'delivered');

  const mutedDirect = await core.automations.create({
    name: 'muted-direct-msg',
    mode: 'agent',
    conversationId: owner,
    prompt: 'ROUTINE_SEND_TO_OWNER_WORKER',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    delivery: 'muted',
  });
  await core.automations.runNow({ id: mutedDirect.id });
  // Turn 1 finished before the undelivered message arrived -> Turn 1 remains deliverable.
  assert.equal(probe(ownerWorkerId, ownerWorkerTurn1Report).decision, 'delivered');
  await core.automations.update({ id: mutedDirect.id, delivery: 'immediate' });

  // Owner reuses `/root/owner_worker` (Turn 2 drains the routine's `send_message` into its transcript).
  await submitOwner('FOLLOWUP_OWNER_WORKER');
  await until(() => {
    const row = taskByName('owner_worker');
    return row?.turnCount === 2 && row.status === 'completed' && row.reportedAt !== null;
  });
  await settled(core, owner);
  const ownerWorkerTurn2Report = taskByName('owner_worker')!.reportRequestId;
  assert.equal(probe(ownerWorkerId, ownerWorkerTurn2Report).decision, 'suppressed_muted');

  // Case B: Muted routine spawns `/root/routine_sib`, which calls `send_message` targeting `/root/owner_sib`.
  await submitOwner('SPAWN_OWNER_SIB');
  await until(() => {
    const row = taskByName('owner_sib');
    return row?.status === 'completed' && row.reportedAt !== null;
  });
  await settled(core, owner);
  const ownerSibId = taskByName('owner_sib')!.id;
  const ownerSibTurn1Report = taskByName('owner_sib')!.reportRequestId;
  assert.equal(probe(ownerSibId, ownerSibTurn1Report).decision, 'delivered');

  const mutedSibAuto = await core.automations.create({
    name: 'muted-sibling-sender',
    mode: 'agent',
    conversationId: owner,
    prompt: 'ROUTINE_SPAWN_SIB',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    delivery: 'muted',
  });
  await core.automations.runNow({ id: mutedSibAuto.id });
  await until(() => {
    const row = taskByName('routine_sib');
    return row?.status === 'completed' && row.reportedAt !== null;
  });
  await settled(core, owner);
  await core.automations.update({ id: mutedSibAuto.id, delivery: 'immediate' });

  await submitOwner('FOLLOWUP_OWNER_SIB');
  await until(() => {
    const row = taskByName('owner_sib');
    return row?.turnCount === 2 && row.status === 'completed' && row.reportedAt !== null;
  });
  await settled(core, owner);
  const ownerSibTurn2Report = taskByName('owner_sib')!.reportRequestId;
  assert.equal(probe(ownerSibId, ownerSibTurn2Report).decision, 'suppressed_muted');

  // Reopen Core and confirm both muted constraints persist across restart.
  await core.close();
  core = await openCore(root, { env: server.env(), extra: [capture] });
  await ctx.use('conversations').recovered();
  assert.equal(probe(ownerWorkerId, ownerWorkerTurn2Report).decision, 'suppressed_muted');
  assert.equal(probe(ownerSibId, ownerSibTurn2Report).decision, 'suppressed_muted');

  // Recreate pre-route storage after both messages entered the children's durable histories.
  await core.close();
  const tasks = new DatabaseSync(join(root, 'data/modules/task/tasks.sqlite'));
  const routes = new DatabaseSync(join(root, 'data/modules/proactivity/proactivity.sqlite'));
  const messages = tasks.prepare("SELECT * FROM subagent_mailbox WHERE kind='MESSAGE' AND delivered_at IS NOT NULL").all();
  assert.equal(messages.length, 2);
  for (const msg of messages) {
    routes.prepare('DELETE FROM outreach_routes WHERE source=?').run('task:' + msg.route_key);
  }
  tasks.prepare('UPDATE subagent_mailbox SET origin_request_id=NULL WHERE recipient_agent_id=?').run(ownerSibId);
  tasks.exec('ALTER TABLE subagent_mailbox DROP COLUMN route_key');
  tasks.close();
  routes.close();
  core = await openCore(root, { env: server.env(), extra: [capture] });
  await ctx.use('conversations').recovered();
  const restored = new DatabaseSync(join(root, 'data/modules/proactivity/proactivity.sqlite'));
  const direct = messages.find(msg => msg.recipient_agent_id === ownerWorkerId)!;
  const snapshot = restored.prepare('SELECT route FROM outreach_routes WHERE source=?').get('task:' + direct.route_key);
  restored.close();
  assert.equal(JSON.parse(String(snapshot?.route)).automationId, mutedDirect.id);
  for (const name of ['owner_worker', 'owner_sib']) {
    await submitOwner('FOLLOWUP_' + name.toUpperCase());
    await until(() => {
      const row = taskByName(name);
      return row?.turnCount === 3 && row.status === 'completed' && row.reportedAt !== null;
    });
    await settled(core, owner);
    const row = taskByName(name)!;
    assert.equal(probe(row.id, row.reportRequestId).decision, 'suppressed_muted');
  }
});

test('alternating sibling send_message exchanges keep route snapshots bounded and preserve muted restrictions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sibling-route-bound-'));
  t.after(() => rm(root, { recursive: true, force: true }));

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

    if (systemText.includes('/root/sib_a')) {
      if (toolMsgs.length === 0 && lastUser.includes('PING_B')) {
        response.end(
          toolCalls({
            id: randomUUID(),
            name: 'send_message',
            arguments: { target: '/root/sib_b', message: 'ping from a' },
          }),
        );
        return;
      }
      response.end(streamed('sib_a done'));
      return;
    }
    if (systemText.includes('/root/sib_b')) {
      if (toolMsgs.length === 0 && lastUser.includes('PING_A')) {
        response.end(
          toolCalls({
            id: randomUUID(),
            name: 'send_message',
            arguments: { target: '/root/sib_a', message: 'ping from b' },
          }),
        );
        return;
      }
      response.end(streamed('sib_b done'));
      return;
    }

    if (toolMsgs.length === 0 && lastUser.includes('SPAWN_SIB_A')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'sib_a', message: 'Initial restricted work', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('SPAWN_SIB_B')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'spawn_agent',
          arguments: { task_name: 'sib_b', message: 'Initial owner work', fork_turns: 'none' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('FOLLOW_A_PING_B')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/sib_a', message: 'PING_B' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 0 && lastUser.includes('FOLLOW_B_PING_A')) {
      response.end(
        toolCalls({
          id: randomUUID(),
          name: 'followup_task',
          arguments: { target: '/root/sib_b', message: 'PING_A' },
        }),
      );
      return;
    }
    response.end(streamed('ok'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'cap-sibling-bound' };
  });
  let core = await openCore(root, { env: server.env(), extra: [capture] });
  t.after(() => core.close());
  await core.proactivity.updatePreferences({
    quietHours: { enabled: false },
    defaultDelivery: 'desktop',
    maxPerHour: 100,
  });
  const owner = await core.root();

  const submitOwner = async (message: string) => {
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId: randomUUID(), message }),
    );
    await settled(core, owner);
  };
  const taskByName = (name: string) => ctx.use('task').listTasks(owner).find(row => row.taskName === name);
  const waitTurn = async (name: string, turnCount: number) => {
    await until(() => {
      const row = taskByName(name);
      return row?.turnCount === turnCount && row.status === 'completed' && row.reportedAt !== null;
    });
    await settled(core, owner);
  };
  const probe = (sourceId: string, requestId: string) =>
    ctx.use('proactivity').submit({
      dedupKey: randomUUID(),
      sourceKind: 'task',
      sourceId,
      conversationId: owner,
      requestId,
      title: 'report',
      body: 'private',
      urgency: 'normal',
    });

  const mutedAuto = await core.automations.create({
    name: 'muted-sib-a',
    mode: 'agent',
    conversationId: owner,
    prompt: 'SPAWN_SIB_A',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    delivery: 'muted',
  });
  await core.automations.runNow({ id: mutedAuto.id });
  await waitTurn('sib_a', 1);
  // Relax live policy so only the snapshotted muted constraint can suppress later reports.
  await core.automations.update({ id: mutedAuto.id, delivery: 'immediate' });

  await submitOwner('SPAWN_SIB_B');
  await waitTurn('sib_b', 1);
  const sibBInitial = taskByName('sib_b')!;
  assert.equal(probe(sibBInitial.id, sibBInitial.reportRequestId).decision, 'delivered');

  // Alternate 14 sibling messages (7 round-trips) so shared ancestry circulates repeatedly.
  const rounds = 7;
  for (let i = 1; i <= rounds; i++) {
    await submitOwner(`FOLLOW_A_PING_B_${i}`);
    await waitTurn('sib_a', i + 1);
    await submitOwner(`FOLLOW_B_PING_A_${i}`);
    await waitTurn('sib_b', i + 1);
  }

  const tasksDb = new DatabaseSync(join(root, 'data/modules/task/tasks.sqlite'));
  const routesDb = new DatabaseSync(join(root, 'data/modules/proactivity/proactivity.sqlite'));
  t.after(() => {
    tasksDb.close();
    routesDb.close();
  });

  const messageKeys = tasksDb
    .prepare("SELECT route_key, delivered_at FROM subagent_mailbox WHERE kind='MESSAGE' ORDER BY seq")
    .all() as Array<{ route_key: string; delivered_at: number | null }>;
  assert.equal(messageKeys.length, rounds * 2);
  assert.equal(messageKeys.filter(m => m.delivered_at !== null).length, rounds * 2 - 1);

  const sizes: number[] = [];
  for (const { route_key } of messageKeys) {
    const row = routesDb
      .prepare('SELECT route FROM outreach_routes WHERE source=?')
      .get('task:' + route_key) as { route: string } | undefined;
    assert.ok(row?.route, `missing route snapshot for ${route_key}`);
    sizes.push(Buffer.byteLength(row.route, 'utf8'));
    const parsed = JSON.parse(row.route) as { constraints?: Array<{ constraints?: unknown }> };
    assert.ok(Array.isArray(parsed.constraints) && parsed.constraints.length > 0);
    assert.ok(
      parsed.constraints.every(c => c.constraints === undefined),
      'inherited constraints must stay flat rather than nesting recursively',
    );
    assert.ok(parsed.constraints.length <= 10, `expected bounded constraint count, got ${parsed.constraints.length}`);
  }

  const maxSize = Math.max(...sizes);
  assert.ok(maxSize < 4_096, `expected bounded serialized route JSON (<4KB), got ${maxSize} bytes`);
  assert.equal(
    sizes.at(-1),
    sizes.at(-3),
    `route snapshot size should stabilize across repeated exchanges: ${JSON.stringify(sizes)}`,
  );

  const sibA = taskByName('sib_a')!;
  const sibB = taskByName('sib_b')!;
  assert.equal(probe(sibA.id, sibA.reportRequestId).decision, 'suppressed_muted');
  assert.equal(probe(sibB.id, sibB.reportRequestId).decision, 'suppressed_muted');

  await core.close();
  core = await openCore(root, { env: server.env(), extra: [capture] });
  await ctx.use('conversations').recovered();
  assert.equal(probe(sibA.id, sibA.reportRequestId).decision, 'suppressed_muted');
  assert.equal(probe(sibB.id, sibB.reportRequestId).decision, 'suppressed_muted');
});
