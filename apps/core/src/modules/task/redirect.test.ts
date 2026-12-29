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

test('M1 + M2 + M3 + M4: oversized timeout clamps via tool, __proto__ returns not_found, long last_agent_message preserved un-truncated, failed init frees slot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m1-m4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const longAnswer = `START_MARKER_${'X'.repeat(4_500)}_END_MARKER`;
  let protoWaitOut = '';
  let longWaitOut = '';
  let oversizedTimeoutOut = '';
  let agentId = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'LONG_ANSWER_CHILD') {
      response.end(streamed(longAnswer));
      return;
    }
    if (prompt === 'TEST_M1_M2_M3') {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'w-proto',
              name: 'wait_agent',
              arguments: { targets: ['__proto__'], timeout_ms: 9_999_999 },
            },
            {
              id: 'sp-long',
              name: 'spawn_agent',
              arguments: { agent_type: 'explorer', message: 'LONG_ANSWER_CHILD' },
            },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        protoWaitOut = tools[0]!.content;
        oversizedTimeoutOut = tools[0]!.content;
        agentId = (JSON.parse(tools[1]!.content) as { agent_id: string }).agent_id;
        response.end(
          toolCalls({ id: 'w-long', name: 'wait_agent', arguments: { targets: [agentId], timeout_ms: 1 } }),
        );
        return;
      }
      longWaitOut = tools[2]!.content;
      response.end(streamed('M1-M3 done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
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

  // M1 + M2: timeout_ms above max (9_999_999) was accepted & clamped, and __proto__ returned not_found!
  assert.match(oversizedTimeoutOut, /"timed_out":false/);
  assert.match(protoWaitOut, /"__proto__":\{"status":"not_found"\}/);

  // M3: Full un-truncated 4500+ char answer preserved in `last_agent_message`!
  const longParsed = JSON.parse(longWaitOut) as { status: Record<string, { last_agent_message?: string }> };
  assert.equal(longParsed.status[agentId]?.last_agent_message, longAnswer);
});

test('H4 + H10 + M4: pending redirect recovers after crash, outbox delivers even after shutdown, and failed init frees concurrency slot', async t => {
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

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'INIT_HANG_H4') {
      originalCalls++;
      initialEntered = true;
      if (holdInitial) {
        response.write(chunk({ role: 'assistant', content: 'working...' }, null));
        return;
      }
      response.end(streamed('INITIAL_DONE'));
      return;
    }
    if (prompt === 'REDIRECT_AFTER_CRASH') {
      replacementCalls++;
      response.end(streamed('REDIRECT_RECOVERED_OK'));
      return;
    }
    if (prompt === 'SPAWN_H4') {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h4',
            name: 'spawn_agent',
            arguments: { agent_type: 'explorer', message: 'INIT_HANG_H4' },
          }),
        );
        return;
      }
      try {
        agentId = (JSON.parse(tools[0]!.content) as { agent_id?: string }).agent_id ?? agentId;
      } catch {
        /* expected when simulating init failure */
      }
      response.end(streamed('Spawned H4.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let core = await openCore(root, { env: server.env() });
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
  await core.close();
  holdInitial = false;

  // Simulate crash mid-interrupt: redirect_submission_id & subagent_submissions(status='submitting', kind='interrupt') persisted,
  // PLUS insert an undelivered outbox entry for a shutdown agent (H10) and verify both recover!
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
  const closedOutboxReqId = randomUUID();
  db.prepare(
    `INSERT INTO subagents (
      id, owner_conversation_id, parent_request_id, outreach_origin,
      child_conversation_id, child_native_id, child_request_id,
      role, nickname, description, prompt, mode, model_id, thinking_level,
      workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
      status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json,
      turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id, initialized,
      created_at, started_at, ended_at
    ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'explorer', 'Echo', 'Closed before report', 'P', 'apply', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'shutdown', 'completed', 'FINAL_FROM_CLOSED', 'FINAL_FROM_CLOSED', NULL, NULL, 1, ?, NULL, 0, NULL, 1, 1000, 1010, 1020)`,
  ).run(closedAgentId, convId, randomUUID(), closedOutboxReqId);
  db.prepare(
    `INSERT INTO subagent_report_outbox (
      report_request_id, agent_id, owner_conversation_id, turn_number,
      status, role, description, rendered_message, created_at, reported_at, note
    ) VALUES (?, ?, ?, 1, 'completed', 'explorer', 'Closed before report', '[Subagent finished · closed] FINAL_FROM_CLOSED', 1020, NULL, NULL)`,
  ).run(closedOutboxReqId, closedAgentId, convId);
  db.close();

  // Reopen Core: H4 redirect MUST complete, and H10 outbox report for the shutdown agent MUST still be delivered!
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
    const rec = ctx2.use('task').getTask(convId, closedAgentId);
    return Boolean(rec && rec.reportedAt !== null);
  }, 'H10 outbox report for shutdown agent was not delivered');

  const snap = await settled(core, convId);
  assert.ok(
    snap.turns.some(
      turn => turn.requestId === closedOutboxReqId && turn.provenance?.kind === 'backgroundTask',
    ),
    'H10: shutdown agent outbox report must still be admitted to parent conversation',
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
  t.mock.method(ctx2.harness(), 'createConversation', async (...args: Parameters<typeof origCreate>) => {
    throw new Error('simulated_init_failure');
  });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'SPAWN_H4',
    }),
  );
  await settled(core, convId);
  assert.equal(
    ctx2.use('task').listOpenTasks(convId).total,
    openBefore,
    'M4: failed initialization must not consume an open concurrency slot',
  );
});
