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

function toolMsgsSinceLastUser(body: Body): Array<{ content: string }> {
  const idx = body.messages.map(m => m.role).lastIndexOf('user');
  return body.messages
    .slice(idx + 1)
    .filter(m => m.role === 'tool')
    .map(m => ({ content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }));
}

function chunk(delta: Record<string, unknown>, finishReason: string | null) {
  return `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

test('M1 + M2 + M3 + M4: oversized timeout rejected, min timeout clamped up, __proto__ rejected, long last_agent_message preserved un-truncated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m1-m4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const longAnswer = `START_MARKER_${'X'.repeat(4_500)}_END_MARKER`;
  let protoErr = '';
  let oversizedTimeoutErr = '';
  let clampedWaitOut = '';
  let listAgentsOut = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      const waitToolMsg = [...body.messages].reverse().find(m => m.role === 'tool');
      if (waitToolMsg && !clampedWaitOut) {
        clampedWaitOut =
          typeof waitToolMsg.content === 'string'
            ? waitToolMsg.content
            : JSON.stringify(waitToolMsg.content);
      }
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'la-final', name: 'list_agents', arguments: {} }),
        );
        return;
      }
      listAgentsOut = tools[0]!.content;
      response.end(streamed('M1-M3 done.'));
      return;
    }
    if (prompt.includes('LONG_ANSWER_CHILD')) {
      response.end(streamed(longAnswer));
      return;
    }
    if (prompt.includes('TEST_M1_M2_M3')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'w-over',
              name: 'wait_agent',
              arguments: { timeout_ms: 9_999_999 },
            },
            {
              id: 'sm-proto',
              name: 'send_message',
              arguments: { target: '__proto__', message: 'hello' },
            },
            {
              id: 'sp-long',
              name: 'spawn_agent',
              arguments: { task_name: 'long_child', message: 'LONG_ANSWER_CHILD' },
            },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        oversizedTimeoutErr = tools[0]!.content;
        protoErr = tools[1]!.content;
        response.end(
          toolCalls({ id: 'w-long', name: 'wait_agent', arguments: { timeout_ms: 1 } }),
        );
        return;
      }
      if (tools.length === 4) {
        clampedWaitOut = tools[3]!.content;
        response.end(toolCalls({ id: 'la-1', name: 'list_agents', arguments: {} }));
        return;
      }
      listAgentsOut = tools[4]!.content;
      response.end(streamed('M1-M3 done.'));
      return;
    }
    if (tools.length > 0 && !listAgentsOut) {
      listAgentsOut = tools[0]!.content;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    taskOptions: { minWaitTimeoutMs: 50 },
    extra: [defineModule(c => { ctx = c; return { name: 'cap-m1-m4' }; })],
  });
  t.after(() => core.close());
  const convId = await core.root();

  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'TEST_M1_M2_M3',
    }),
  );
  await settled(core, convId);

  // M1: timeout_ms above max (3_600_000) returns explicit error; below min clamps up with note!
  assert.match(oversizedTimeoutErr, /exceeds maximum allowed wait/i);
  assert.match(clampedWaitOut, /clamped up to the minimum/i);
  assert.match(clampedWaitOut, /"timed_out":false/);

  // M2: __proto__ target path rejected cleanly without prototype lookup!
  assert.match(protoErr, /not found|Invalid/i);

  // M3: Full un-truncated 4500+ char answer preserved in ledger & list_agents!
  const row = ctx.use('task').listTasks(convId).find(r => r.taskName === 'long_child');
  assert.equal(row?.lastAgentMessage, longAnswer);
  if (listAgentsOut) {
    const parsed = JSON.parse(listAgentsOut) as {
      agents: Array<{ agent_path: string; agent_status: { last_agent_message?: string } }>;
    };
    const entry = parsed.agents.find(a => a.agent_path === '/root/long_child');
    assert.equal(entry?.agent_status.last_agent_message, longAnswer);
  }
});

test('H3 + H4 + H10 + M4: pending redirect recovers after crash, shutdown FINAL_ANSWER is durably suppressed, and failed init frees concurrency slot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h4-h10-m4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdInitial = true;
  let initialEntered = false;
  let originalCalls = 0;
  let replacementCalls = 0;
  const redirectSubId = randomUUID();
  let agentId = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('INIT_HANG_H4')) {
      originalCalls++;
      initialEntered = true;
      if (holdInitial) {
        response.write(chunk({ role: 'assistant', content: 'working...' }, null));
        return;
      }
      response.end(streamed('INITIAL_DONE'));
      return;
    }
    if (prompt.includes('REDIRECT_AFTER_CRASH')) {
      replacementCalls++;
      response.end(streamed('REDIRECT_RECOVERED_OK'));
      return;
    }
    if (prompt.includes('SPAWN_H4_FAIL')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h4-fail',
            name: 'spawn_agent',
            arguments: { task_name: 'init_fail_child', message: 'SHOULD_FAIL_INIT', fork_turns: 'none' },
          }),
        );
        return;
      }
      response.end(streamed('Init failure handled.'));
      return;
    }
    if (prompt.includes('SPAWN_H4')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h4',
            name: 'spawn_agent',
            arguments: { task_name: 'h4_child', message: 'INIT_HANG_H4' },
          }),
        );
        return;
      }
      response.end(streamed('Spawned H4.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h4-1' }; })],
  });
  const convId = await core.root();

  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'SPAWN_H4',
    }),
  );
  await settled(core, convId);
  await until(() => initialEntered, 'H4 initial turn did not enter');
  agentId = ctx1.use('task').listTasks(convId)[0]!.id;
  await core.close();
  holdInitial = false;

  // Simulate crash mid-interrupt: redirect_submission_id & subagent_submissions(status='submitting', kind='interrupt') persisted,
  // PLUS insert an undelivered FINAL_ANSWER mailbox row for a shutdown agent (H10) and verify both recover!
  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE subagents SET status = 'interrupted', redirect_submission_id = ? WHERE id = ?").run(
    redirectSubId,
    agentId,
  );
  db.prepare(
    `INSERT INTO subagent_submissions (
      agent_id, submission_id, parent_request_id, message, kind, status,
      turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
    ) VALUES (?, ?, NULL, 'REDIRECT_AFTER_CRASH', 'interrupt', 'submitting', NULL, 0, NULL, NULL, ?, NULL, NULL)`,
  ).run(agentId, redirectSubId, Date.now());

  const closedAgentId = randomUUID();
  const closedMsgId = randomUUID();
  const closedReportReqId = randomUUID();
  db.prepare(
    `INSERT INTO subagents (
      id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
      parent_planning, workspace_mode, delegated_task, delegated_request_id,
      parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
      description, prompt, model_id, reasoning_effort,
      status, last_idle_status, last_agent_message, result_summary, error,
      turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id, initialized, retired,
      created_at, started_at, ended_at
    ) VALUES (?, ?, ?, '/root/closed_echo', '/root', 'closed_echo', 0, 'shared', 'P', ?, NULL, 'owner', NULL, NULL, ?, 'Closed before report', 'P', NULL, NULL, 'shutdown', 'completed', 'FINAL_FROM_CLOSED', 'FINAL_FROM_CLOSED', NULL, 1, ?, NULL, 0, NULL, 1, 0, 1000, 1010, 1020)`,
  ).run(closedAgentId, convId, convId, randomUUID(), randomUUID(), closedReportReqId);
  db.prepare(
    `INSERT INTO subagent_mailbox (
      message_id, tree_id, recipient_agent_id, recipient_path,
      sender_agent_id, sender_path, kind, body,
      trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
      provenance_json, delivered_at, submission_id, created_at
    ) VALUES (?, ?, ?, '/root', ?, '/root/closed_echo', 'FINAL_ANSWER', 'FINAL_FROM_CLOSED', 0, 1, 1, NULL, ?, NULL, NULL, 1020)`,
  ).run(
    closedMsgId,
    convId,
    convId,
    closedAgentId,
    JSON.stringify({
      taskId: closedAgentId,
      status: 'finished',
      kind: 'subagent',
      description: 'Closed before report',
      senderPath: '/root/closed_echo',
      recipientPath: '/root',
      messageKind: 'FINAL_ANSWER',
      originRequestId: null,
      subagentTurnNumber: 1,
    }),
  );
  db.close();

  // Reopen Core: pending redirect MUST recover and wake parent, while the shutdown agent's
  // stale FINAL_ANSWER MUST be durably retired and MUST NOT wake the parent (H3).
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => {
        ctx2 = c;
        return { name: 'cap-h4-2' };
      }),
    ],
  });
  t.after(() => core.close());

  await until(() => {
    const rec = ctx2.use('task').getTask(convId, agentId);
    return Boolean(rec && rec.status === 'completed' && rec.lastAgentMessage === 'REDIRECT_RECOVERED_OK');
  }, 'H4 pending redirect did not recover and complete');

  await until(() => {
    const checkDb = new DatabaseSync(dbPath);
    const closedRow = checkDb
      .prepare('SELECT delivered_at, wake_parent, submission_id FROM subagent_mailbox WHERE message_id = ?')
      .get(closedMsgId) as { delivered_at: number | null; wake_parent: number; submission_id: string | null } | undefined;
    const redirectRow = checkDb
      .prepare("SELECT delivered_at FROM subagent_mailbox WHERE sender_agent_id = ? AND kind = 'FINAL_ANSWER' ORDER BY seq DESC LIMIT 1")
      .get(agentId) as { delivered_at: number | null } | undefined;
    checkDb.close();
    return Boolean(
      closedRow &&
        closedRow.delivered_at !== null &&
        closedRow.wake_parent === 0 &&
        closedRow.submission_id?.startsWith('suppressed:') &&
        redirectRow &&
        redirectRow.delivered_at !== null,
    );
  }, 'H3: shutdown agent report was not retired or redirect report was not delivered');

  const snap = await settled(core, convId);
  assert.ok(
    !snap.turns.some(
      turn => turn.provenance?.kind === 'backgroundTask' && turn.message.includes('FINAL_FROM_CLOSED'),
    ),
    'H3: shutdown agent mailbox report must NOT wake the parent conversation',
  );
  assert.ok(
    snap.turns.some(
      turn => turn.provenance?.kind === 'backgroundTask' && turn.message.includes('REDIRECT_RECOVERED_OK'),
    ),
    'H3: legitimate outstanding background work must still wake the parent conversation',
  );

  assert.equal(originalCalls, 1);
  assert.equal(replacementCalls, 1);
  const check = new DatabaseSync(dbPath);
  assert.deepEqual(
    check
      .prepare('SELECT status FROM subagent_submissions WHERE agent_id=? ORDER BY seq')
      .all(agentId)
      .map(row => row.status),
    ['aborted', 'completed'],
  );
  check.close();

  // M4: Verify failed initialization (before agent is established) automatically frees the concurrency slot.
  const openBefore = ctx2.use('task').listOpenTasks(convId).total;
  const origCreate = ctx2.harness().createConversation.bind(ctx2.harness());
  t.mock.method(ctx2.harness(), 'createConversation', async (..._args: Parameters<typeof origCreate>) => {
    throw new Error('simulated_init_failure');
  });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'SPAWN_H4_FAIL',
    }),
  );
  await settled(core, convId);
  assert.equal(
    ctx2.use('task').listOpenTasks(convId).total,
    openBefore,
    'M4: failed initialization must not consume an open concurrency slot',
  );
});
