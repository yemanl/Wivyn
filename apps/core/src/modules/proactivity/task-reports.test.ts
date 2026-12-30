import { taskReportKey } from '../../runtime/task-report.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { until } from '../../testing/core.js';
import { blockedChild } from '../task/turn-fixture.js';

async function fixture(t: TestContext) {
  const f = await blockedChild(t);
  const db = f.database();
  t.after(() => db.close());
  await f.core().proactivity.updatePreferences({ quietHours: { enabled: false }, maxPerHour: 100 });
  const ledger = () =>
    db.prepare("SELECT * FROM proactive_ledger WHERE source_kind='task' ORDER BY rowid").all();
  const notify = (requestId: string) =>
    f
      .ctx()
      .use('proactivity')
      .submit({
        sourceKind: 'task',
        sourceId: f.agent().id,
        conversationId: f.owner,
        requestId,
        dedupKey: taskReportKey(f.owner, requestId),
        title: 'task',
        body: 'done',
        urgency: 'normal',
      });
  return { ...f, ledger, notify, store: db };
}

test('two completions and a failure each notify once, including legacy pending dispatch restart', async t => {
  const f = await fixture(t);
  const notifications = f.ctx().use('notifications');
  const post = notifications.post.bind(notifications);
  t.mock.method(notifications, 'post', (notice: Parameters<typeof post>[0]) => {
    if (notice.requestId === f.agent().reportRequestId) throw new Error('crash before desktop dispatch');
    post(notice);
  });
  f.finish(false);
  await until(() => f.ledger()[0]?.decision === 'pending');
  const first = f.agent().reportRequestId;
  const id = f.agent().id;
  await f.close();
  // Recreate a pre-upgrade ledger and dispatch, including its historical route.
  f.store.exec(`DELETE FROM task_report_turns;
    UPDATE proactive_ledger SET dedup_key='task:' || source_id WHERE source_kind='task';
    UPDATE proactive_dispatches SET dedup_key='task:' || source_id WHERE source_kind='task';`);
  f.store
    .prepare('UPDATE outreach_routes SET source=? WHERE source=?')
    .run('submission:task:' + id, 'submission:' + taskReportKey(f.owner, first));
  await f.reopen();
  await f.ctx().use('proactivity').flushDeliveries();
  assert.equal(f.ledger()[0]?.decision, 'delivered');
  await f.follow();
  await until(() => f.ledger().length === 2);
  const second = f.agent().reportRequestId;
  f.failNext();
  await f.follow();
  await until(() => f.ledger().length === 3);
  const third = f.agent().reportRequestId;
  const requests = [first, second, third];
  assert.equal(new Set(requests).size, 3);
  assert.deepEqual(
    f.ledger().map(r => [r.dedup_key, r.source_id, r.decision]),
    requests.map(request => [taskReportKey(f.owner, request), id, 'delivered']),
  );
  const notices = f
    .core()
    .events.filter(e => e.module === 'notifications' && e.event === 'posted')
    .map(e => e.payload as { requestId: string; kind: string })
    .filter(e => requests.includes(e.requestId));
  assert.deepEqual(
    notices.map(n => n.kind),
    ['completed', 'completed', 'failed'],
  );
  await f.close();
  await f.reopen();
  for (const request of requests) assert.equal(f.notify(request).decision, 'suppressed_dedup');
  assert.equal((await f.ctx().use('proactivity').generateBriefing({ deliver: true })).taskChangeCount, 0);
});

test('briefing claim on turn one does not suppress a coalesced digest containing a new turn', async t => {
  const f = await fixture(t);
  const api = f.ctx().use('proactivity');
  const submit = api.submit.bind(api);
  const gate = t.mock.method(api, 'submit', (candidate: Parameters<typeof submit>[0]) => {
    if (candidate.sourceKind !== 'task') return submit(candidate);
    throw new Error('crash before report decision');
  });
  f.finish(false);
  await until(() => gate.mock.calls.some(c => c.arguments[0].sourceKind === 'task'));
  const first = f.agent().reportRequestId;
  assert.equal((await api.generateBriefing({ deliver: true })).taskChangeCount, 1);
  await f.follow();
  await until(() => gate.mock.calls.filter(c => c.arguments[0].sourceKind === 'task').length === 2);
  gate.mock.restore();
  assert.equal(f.notify(first).decision, 'suppressed_dedup');
  const combined = randomUUID();
  f.db.prepare("UPDATE subagent_mailbox SET submission_id=? WHERE kind='FINAL_ANSWER'").run(combined);
  const turns = f.ctx().use('task').taskContributorsForReport(f.owner, combined);
  assert.deepEqual(
    turns.map(t => t.turnNumber),
    [1, 2],
  );
  api.setOverride({ scopeKind: 'topic', scopeId: 'tasks', mode: 'digest' });
  assert.equal(f.notify(combined).decision, 'buffered_digest');
  assert.equal(
    f.store.prepare('SELECT * FROM task_report_turns WHERE dedup_key=?').all(taskReportKey(f.owner, combined))
      .length,
    2,
  );
  await f.close();
  await f.reopen();
  assert.equal(f.notify(combined).decision, 'suppressed_dedup');
  assert.equal(f.notify(f.agent().reportRequestId).decision, 'suppressed_dedup');
  const briefing = await f.ctx().use('proactivity').generateBriefing({ deliver: true });
  assert.equal(briefing.taskChangeCount, 0);
  assert.equal(briefing.digestItemCount, 1);
});

test('Neon Medium #1: migrates legacy terminal:<agentId> briefing_versions and briefing_pending_commits terminalTasks without suppressing reused turns', async t => {
  const f = await fixture(t);
  const api = () => f.ctx().use('proactivity');
  // Prevent Turn 1 from being recorded in `proactive_ledger` so it is claimed ONLY via `briefing_versions`.
  const origSubmit = api().submit.bind(api());
  const gate = t.mock.method(api(), 'submit', (candidate: Parameters<typeof origSubmit>[0]) => {
    if (candidate.sourceKind === 'task') throw new Error('skip ledger so briefing claims turn 1');
    return origSubmit(candidate);
  });

  f.finish(false);
  await until(() => gate.mock.calls.some(c => c.arguments[0].sourceKind === 'task'));
  const agentId = f.agent().id;

  // Claim Turn 1 via briefing (writes `terminal:<agentId>:1`).
  assert.equal((await api().generateBriefing({ deliver: true })).taskChangeCount, 1);
  const turn1VersionRow = f.store
    .prepare('SELECT version FROM briefing_versions WHERE key = ?')
    .get(`terminal:${agentId}:1`) as { version: string } | undefined;
  assert.ok(turn1VersionRow?.version, 'briefing_versions must contain turn-scoped key before downgrade');

  await f.close();

  // Downgrade `briefing_versions` to pre-Chunk 3 bare `terminal:<agentId>` format.
  f.store.prepare('DELETE FROM briefing_versions WHERE key = ?').run(`terminal:${agentId}:1`);
  f.store
    .prepare('INSERT INTO briefing_versions(key, version) VALUES (?, ?)')
    .run(`terminal:${agentId}`, turn1VersionRow.version);

  // Reopen Core: `migrateTaskReports` must upgrade `terminal:<agentId>` -> `terminal:<agentId>:1`.
  await f.reopen();
  const migratedRow = (
    f.store
      .prepare('SELECT key, version FROM briefing_versions WHERE key LIKE ?')
      .all(`terminal:${agentId}%`) as Array<{ key: string; version: string }>
  ).map(r => ({ key: r.key, version: r.version }));
  assert.deepEqual(migratedRow, [{ key: `terminal:${agentId}:1`, version: turn1VersionRow.version }]);

  // Historical Turn 1 must NOT be re-emitted as a new taskChange.
  assert.equal((await api().generateBriefing({ deliver: true })).taskChangeCount, 0);

  // Now reuse the same agent for Turn 2 (also skipping proactive_ledger to test briefing emission).
  const origSubmit2 = api().submit.bind(api());
  const gate2 = t.mock.method(api(), 'submit', (candidate: Parameters<typeof origSubmit2>[0]) => {
    if (candidate.sourceKind === 'task') throw new Error('skip ledger for turn 2');
    return origSubmit2(candidate);
  });
  await f.follow();
  await until(() => f.agent().turnCount === 2 && gate2.mock.calls.some(c => c.arguments[0].sourceKind === 'task'));
  gate2.mock.restore();

  // Seed a crash-pending pre-Chunk 3 briefing in `briefing_pending_commits` carrying bare `<agentId>`
  // in `terminalTasks` and `terminal:<agentId>` in `versions`, and verify upgrade migrates both.
  const turn2ReportId = f.agent().reportRequestId;
  await f.close();

  const pendingBriefingId = randomUUID();
  const pendingLedgerId = randomUUID();
  const nowMs = Date.now();
  f.store
    .prepare(
      `INSERT INTO proactive_ledger (
         id, dedup_key, source_kind, source_id, decision, reason, urgency, title, body_preview, created_at
       ) VALUES (?, ?, 'briefing', ?, 'delivered', 'briefing_ready', 'normal', 'Briefing', 'body', ?)`,
    )
    .run(pendingLedgerId, `briefing:${pendingBriefingId}`, pendingBriefingId, nowMs);
  f.store
    .prepare(
      `INSERT INTO briefing_pending_commits (briefing_id, ledger_id, payload_json, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      pendingBriefingId,
      pendingLedgerId,
      JSON.stringify({
        briefingId: pendingBriefingId,
        kind: 'morning',
        slotKey: null,
        windowStartAt: nowMs - 60_000,
        windowEndAt: nowMs,
        fingerprint: 'legacy-fp',
        recipientPlans: [],
        versions: [[`terminal:${agentId}`, 'legacy-turn2-version']],
        digestIds: [],
        terminalTasks: [agentId],
      }),
      nowMs,
    );

  // Reopen Core: `migrateTaskReports` upgrades the pending commit to `<agentId>:2` BEFORE `recover()`,
  // so Turn 2 is claimed under `<agentId>:2` (and Turn 2 report is deduped via `taskClaimed`).
  await f.reopen();
  await until(
    () =>
      f.store
        .prepare('SELECT 1 AS ok FROM briefing_versions WHERE key = ?')
        .get(`terminal:${agentId}:2`) !== undefined,
    'migrated pending briefing did not commit terminal:<agentId>:2',
  );
  assert.equal(
    f.store.prepare('SELECT 1 AS ok FROM briefing_versions WHERE key = ?').get(`terminal:${agentId}`),
    undefined,
    'bare legacy terminal:<agentId> key must not be written back on recovery',
  );
  assert.equal(f.notify(turn2ReportId).decision, 'suppressed_dedup');

  // Reusing the agent for Turn 3 MUST still emit a fresh briefing change (`terminal:<agentId>:3`).
  const origSubmit3 = api().submit.bind(api());
  const gate3 = t.mock.method(api(), 'submit', (candidate: Parameters<typeof origSubmit3>[0]) => {
    if (candidate.sourceKind === 'task') throw new Error('skip ledger for turn 3');
    return origSubmit3(candidate);
  });
  await f.follow();
  await until(() => f.agent().turnCount === 3 && gate3.mock.calls.some(c => c.arguments[0].sourceKind === 'task'));
  gate3.mock.restore();
  assert.equal((await api().generateBriefing({ deliver: true })).taskChangeCount, 1);
});
