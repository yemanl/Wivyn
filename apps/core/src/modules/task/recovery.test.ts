import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('H2: queued followup_task submissions survive crash/restart in FIFO order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h2-queue-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdTurn1 = true;
  let turn1Started = false;
  let releaseTurn1!: () => void;
  const turn1Gate = new Promise<void>(resolve => {
    releaseTurn1 = resolve;
  });
  const executedOrder: string[] = [];

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('Q_TURN_1')) {
      turn1Started = true;
      if (holdTurn1) {
        response.write(chunk({ role: 'assistant', content: 'working...' }, null));
        await turn1Gate;
        return;
      }
      executedOrder.push('T1');
      response.end(streamed('ANSWER_T1'));
      return;
    }
    if (prompt.includes('Q_TURN_2')) {
      executedOrder.push('T2');
      response.end(streamed('ANSWER_T2'));
      return;
    }
    if (prompt.includes('Q_TURN_3')) {
      executedOrder.push('T3');
      response.end(streamed('ANSWER_T3'));
      return;
    }
    if (prompt.includes('SPAWN_AND_QUEUE_TWO')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-q2', name: 'spawn_agent', arguments: { task_name: 'fifo_worker', message: 'Q_TURN_1' } }),
        );
        return;
      }
      // Admit turns in separate steps. Parallel Pi tool calls have no guaranteed arrival order.
      if (tools.length === 1 || tools.length === 2) {
        const agentPath = (JSON.parse(tools[0]!.content) as { agent_path: string }).agent_path;
        await until(() => turn1Started);
        const turn = tools.length + 1;
        response.end(toolCalls({
          id: 'ft-' + turn, name: 'followup_task',
          arguments: { target: agentPath, message: 'Q_TURN_' + turn },
        }));
        return;
      }
      response.end(streamed('Queued two follow-ups.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h2-1' }; })],
  });
  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_AND_QUEUE_TWO' }),
  );
  await settled(core, convId);

  const agentId = ctx1.use('task').listTasks(convId)[0]!.id;
  // Simulate Core crash while turn 1 is in-flight and turns 2 & 3 are durably queued in SQLite!
  await core.close();
  releaseTurn1();
  holdTurn1 = false;

  // Reopen Core: turn 1 finishes, then queued turn 2, then queued turn 3 MUST execute in strict FIFO order!
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h2-2' }; })],
  });
  t.after(() => core.close());

  await until(() => {
    const rec = ctx2.use('task').getTask(convId, agentId);
    return Boolean(rec && rec.turnCount === 3 && rec.status === 'completed');
  }, 'queued follow-ups did not all finish after crash recovery');

  assert.deepEqual(executedOrder, ['T1', 'T2', 'T3']);
  assert.equal(ctx2.use('task').getTask(convId, agentId)?.lastAgentMessage, 'ANSWER_T3');
});
