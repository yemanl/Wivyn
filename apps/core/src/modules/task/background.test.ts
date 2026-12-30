import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

function lastUserText(body: Body): string {
  const found = [...body.messages].reverse().find(m => m.role === 'user');
  if (!found) return '';
  return typeof found.content === 'string' ? found.content : JSON.stringify(found.content);
}

test('async spawn_agent delivers exactly-once backgroundTask completion notification across crash/reopen', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-bg-notify-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => {
    releaseChild = resolve;
  });
  let childEntered = false;
  let reportAcks = 0;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (prompt.includes('ASYNC_FINDING_42')) {
      reportAcks++;
      response.end(streamed('Acknowledged async report.'));
      return;
    }
    if (prompt.includes('CHILD_ASYNC_WORK')) {
      childEntered = true;
      await childGate;
      response.end(streamed('ASYNC_FINDING_42'));
      return;
    }
    if (prompt.includes('PARENT_SPAWN_ASYNC')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-1',
            name: 'spawn_agent',
            arguments: { task_name: 'async_worker', message: 'CHILD_ASYNC_WORK' },
          }),
        );
        return;
      }
      response.end(streamed('Spawned async subagent.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const capture = defineModule(c => {
    ctx = c;
    return { name: 'capture-bg-1' };
  });

  let core = await openCore(root, { env: server.env(), extra: [capture] });
  try {
    const convId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'PARENT_SPAWN_ASYNC',
      }),
    );
    await settled(core, convId);
    await until(() => childEntered, 'child did not start');

    const beforeFinish = ctx.use('task').listTasks(convId);
    assert.equal(beforeFinish.length, 1);
    assert.equal(beforeFinish[0]!.status, 'running');
    const agentId = beforeFinish[0]!.id;

    const parentRequest = beforeFinish[0]!.parentRequestId!;
    const evidenceBefore = await ctx.use('conversations').completionEvidence(convId, parentRequest);
    assert.ok(evidenceBefore);
    const later = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    later.prepare('INSERT INTO subagent_merge_events (agent_id, turn_number, owner_conversation_id, parent_request_id, applied_at, changed_files_json, merged_files_json, conflict_files_json) VALUES (?,?,?,?,?,?,?,?)')
      .run(agentId, 1, convId, parentRequest, Date.now(), '["late.ts"]', '[]', '["conflict.ts"]');
    later.close();
    const refreshed = await ctx.use('conversations').completionEvidence(convId, parentRequest);
    assert.ok(refreshed?.filesEdited.some(edit => edit.path === 'late.ts'));
    assert.deepEqual(refreshed?.subagentConflicts[0]?.conflictFiles, ['conflict.ts']);
    releaseChild();
    await until(
      () => {
        const rec = ctx.use('task').getTask(convId, agentId);
        return Boolean(rec && rec.status === 'completed' && rec.reportedAt !== null);
      },
      'child did not complete and report',
    );
    const snap1 = await settled(core, convId);
    const reportTurns1 = snap1.turns.filter(turn => turn.provenance?.kind === 'backgroundTask');
    assert.equal(reportTurns1.length, 1);
    assert.equal(reportTurns1[0]!.provenance?.kind, 'backgroundTask');
    assert.equal(reportTurns1[0]!.provenance?.taskId, agentId);
    assert.equal(reportTurns1[0]!.provenance?.status, 'finished');
    assert.equal(reportAcks, 1);

    // Simulate crash right after admission before delivered_at / reported_at were persisted in tasks.sqlite.
    await core.close();
    const db = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    db.prepare("UPDATE subagent_mailbox SET delivered_at = NULL WHERE sender_agent_id = ? AND kind = 'FINAL_ANSWER'").run(agentId);
    db.prepare('UPDATE subagent_reports SET reported_at = NULL WHERE agent_id = ?').run(agentId);
    db.prepare('UPDATE subagents SET reported_at = NULL WHERE id = ?').run(agentId);
    db.close();

    // Reopen Core: reconciliation must idempotently mark reported_at without duplicating the report turn!
    let ctx2!: ModuleContext;
    core = await openCore(root, {
      env: server.env(),
      extra: [defineModule(c => { ctx2 = c; return { name: 'capture-bg-2' }; })],
    });
    await until(() => ctx2.use('task').getTask(convId, agentId)?.reportedAt !== null, 'reconcile did not mark reportedAt');
    const snap2 = await settled(core, convId);
    const reportTurns2 = snap2.turns.filter(turn => turn.provenance?.kind === 'backgroundTask');
    assert.equal(reportTurns2.length, 1, 'reopen must produce zero duplicate reports');
    assert.equal(reportAcks, 1, 'parent must not be re-invoked for already-admitted report');
  } finally {
    await core.close();
  }
});

test('crash recovery aborts cleanup_pending shutdown child during preResume before scheduling resumes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-bg-cleanup-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let childCalls = 0;
  let childEntered = false;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('CHILD_HANG_UNTIL_SHUTDOWN')) {
      childCalls++;
      childEntered = true;
      // Keep SSE stream open until aborted or server closed.
      response.write(
        `data: ${JSON.stringify({ id: 'h', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'working...' }, finish_reason: null }] })}\n\n`,
      );
      return;
    }
    if (prompt.includes('PARENT_LAUNCH_HANG')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-hang',
            name: 'spawn_agent',
            arguments: { task_name: 'hang_child', message: 'CHILD_HANG_UNTIL_SHUTDOWN' },
          }),
        );
        return;
      }
      response.end(streamed('Spawned hanging child.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'capture-clean-1' }; })],
  });
  try {
    const convId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'PARENT_LAUNCH_HANG',
      }),
    );
    await settled(core, convId);
    await until(() => childEntered, 'hanging child did not start');

    const agentId = ctx1.use('task').listTasks(convId)[0]!.id;
    await core.close();

    // Simulate crash right after shutdown marked cleanup_pending = 1 before abort ran.
    const db = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    db.prepare(
      "UPDATE subagents SET status = 'shutdown', cleanup_pending = 1, ended_at = ?, reported_at = ? WHERE id = ?",
    ).run(Date.now(), Date.now(), agentId);
    db.close();

    const callsBeforeReopen = childCalls;
    let ctx2!: ModuleContext;
    core = await openCore(root, {
      env: server.env(),
      extra: [defineModule(c => { ctx2 = c; return { name: 'capture-clean-2' }; })],
    });
    await until(
      () => ctx2.use('task').getTask(convId, agentId)?.cleanupPending === false,
      'preResume cleanup did not clear cleanupPending',
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(childCalls, callsBeforeReopen, 'shutdown child must never resume calling model after preResume abort');
    assert.equal(ctx2.use('task').getTask(convId, agentId)?.status, 'shutdown');
  } finally {
    await core.close();
  }
});

test('multi-turn followup_task emits distinct completion reports and preserves taskIdForReport for every turn', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-bg-multiturn-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let spawnedAgentPath = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Acked report.'));
      return;
    }
    if (prompt.includes('CHILD_TURN_1')) {
      response.end(streamed('CHILD_ANSWER_ONE'));
      return;
    }
    if (prompt.includes('CHILD_TURN_2')) {
      response.end(streamed('CHILD_ANSWER_TWO'));
      return;
    }
    if (prompt.includes('START_MULTITURN')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-mt',
            name: 'spawn_agent',
            arguments: { task_name: 'multi_worker', message: 'CHILD_TURN_1' },
          }),
        );
        return;
      }
      spawnedAgentPath = (JSON.parse(String(toolMsgs[0]!.content)) as { agent_path: string }).agent_path;
      response.end(streamed('Spawned turn 1.'));
      return;
    }
    if (prompt.includes('SEND_FOLLOWUP')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-mt',
            name: 'followup_task',
            arguments: { target: spawnedAgentPath, message: 'CHILD_TURN_2' },
          }),
        );
        return;
      }
      response.end(streamed('Sent turn 2.'));
      return;
    }
    response.end(streamed('Acked report.'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'capture-mt' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'START_MULTITURN',
    }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId)[0];
    return Boolean(rec && rec.status === 'completed' && rec.reportedAt !== null);
  }, 'turn 1 did not complete and report');
  const turn1Rec = ctx.use('task').listTasks(convId)[0]!;
  const spawnedAgentId = turn1Rec.id;
  const turn1ReportId = turn1Rec.reportRequestId;
  await settled(core, convId);

  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'SEND_FOLLOWUP',
    }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId)[0];
    return Boolean(rec && rec.turnCount === 2 && rec.status === 'completed' && rec.reportedAt !== null);
  }, 'turn 2 did not complete and report');
  const turn2Rec = ctx.use('task').listTasks(convId)[0]!;
  const snap = await settled(core, convId);

  assert.equal(spawnedAgentPath, '/root/multi_worker');
  assert.notEqual(turn2Rec.reportRequestId, turn1ReportId);
  assert.equal(ctx.use('task').taskIdForReport(convId, turn1ReportId), spawnedAgentId);
  assert.equal(ctx.use('task').taskIdForReport(convId, turn2Rec.reportRequestId), spawnedAgentId);

  const reportTurns = snap.turns.filter(turn => turn.provenance?.kind === 'backgroundTask');
  assert.equal(reportTurns.length, 2, 'both turns must deliver distinct backgroundTask reports');
});
