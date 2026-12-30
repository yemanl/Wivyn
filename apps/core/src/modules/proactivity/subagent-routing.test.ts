import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '../../runtime/module.js';
import { until } from '../../testing/core.js';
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
