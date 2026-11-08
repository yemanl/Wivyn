import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type Todo } from '@wivyn/accord';
import { gatewayEnv, openHeartwood, type TestHeartwood } from '../../fixtures/heartwood.js';
import { todoSummary } from './index.js';

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const todoCall = (id: string, todos: Todo[]) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: 'todo_write', arguments: JSON.stringify({ todos }) } }] })
  + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';
const answer = (text: string) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop') + 'data: [DONE]\n\n';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 400; i++) { const value = await read(); if (done(value)) return value; await pause(25); }
  throw new Error(`timed out: ${JSON.stringify(await read()).slice(0, 2000)}`);
}
const answered = (heartwood: TestHeartwood, conversationId: string, turns: number) =>
  until(() => heartwood.conversations.snapshot({ conversationId }), snapshot => snapshot.turns.length === turns && snapshot.turns.every(turn => turn.status === 'answered'));

const planned: Todo[] = [
  { content: 'Read the word counter', status: 'in_progress' },
  { content: 'Fix the count of CJK text', status: 'pending' },
  { content: 'Run the tests', status: 'pending' },
];
const progressed: Todo[] = [
  { content: 'Read the word counter', status: 'completed' },
  { content: 'Fix the count of CJK text', status: 'completed' },
  { content: 'Run the tests', status: 'in_progress' },
  { content: 'Update the changelog', status: 'pending' },
];

test('todo_write keeps the list in the conversation: written, replaced, and read back after a restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-todo-'));
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  // 1: plan. 2: answer. 3: progress. 4: answer.
  const replies = [todoCall('call_plan', planned), answer('Planned.'), todoCall('call_progress', progressed), answer('Fixed.')];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    bodies.push(JSON.parse(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(replies[bodies.length - 1] ?? answer('Done.'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const open = () => openHeartwood(root, { env: gatewayEnv(address.port) });
  let heartwood = await open();
  try {
    const conversationId = await heartwood.root();
    assert.deepEqual(await heartwood.todo.read({ conversationId }), { conversationId, todos: [] }, 'empty before the first write');
    await assert.rejects(heartwood.todo.read({ conversationId: randomUUID() }), (error: unknown) => errorCode(error) === 'unknown_conversation');

    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Fix the word count for Chinese.' }));
    await answered(heartwood, conversationId, 1);
    assert.deepEqual((await heartwood.todo.read({ conversationId })).todos, planned);
    assert.match(JSON.stringify(bodies[0]!.messages[0]), /write the steps with todo_write before you start/, 'the guide is in the prompt');
    assert.match(JSON.stringify(bodies[1]!.messages.filter(message => message.role === 'tool')), /Task list updated: 0\/3 done/);

    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Go on.' }));
    await answered(heartwood, conversationId, 2);
    assert.deepEqual((await heartwood.todo.read({ conversationId })).todos, progressed, 'the whole list is replaced');
    assert.deepEqual(heartwood.events.filter(event => event.vine === 'todo'), [
      { vine: 'todo', event: 'changed', payload: { conversationId } }, { vine: 'todo', event: 'changed', payload: { conversationId } },
    ]);

    await heartwood.close();
    heartwood = await open();
    assert.deepEqual((await heartwood.todo.read({ conversationId })).todos, progressed, 'the list survives a restart');
    assert.equal(bodies.length, 4);
  } finally {
    await heartwood.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('the summary Wivyn reads back counts what is done and marks each step', () => {
  assert.equal(todoSummary([]), 'The task list is empty.');
  assert.equal(todoSummary(progressed), [
    'Task list updated: 2/4 done.', '[x] Read the word counter', '[x] Fix the count of CJK text', '[>] Run the tests', '[ ] Update the changelog',
  ].join('\n'));
});
