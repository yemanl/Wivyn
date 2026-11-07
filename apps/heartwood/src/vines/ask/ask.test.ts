import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type TranscriptItem } from '@wivyn/accord';
import { gatewayEnv, openHeartwood, type TestHeartwood } from '../../fixtures/heartwood.js';

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const askCall = (id: string) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: 'ask_owner', arguments: JSON.stringify({
  question: 'Delete the unused import?', options: [{ label: 'Delete' }, { label: 'Keep', description: 'Only fix the count' }], allowText: false,
}) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';
const rejects = (code: string) => (error: unknown) => errorCode(error) === code;

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 400; i++) { const value = await read(); if (done(value)) return value; await pause(25); }
  throw new Error(`timed out: ${JSON.stringify(await read()).slice(0, 2000)}`);
}
type ToolItem = Extract<TranscriptItem, { type: 'tool' }>;
/** The ask call as the transcript carries it: an ordinary tool item, shown as a card by Pergola's ask Vine. */
const askOf = async (heartwood: TestHeartwood, conversationId: string, callId: string) =>
  (await heartwood.conversations.snapshot({ conversationId })).items.find((item): item is ToolItem => item.type === 'tool' && item.callId === callId);
const waiting = (call: ToolItem | undefined) => call !== undefined && (call.status === 'pending' || call.status === 'running');

test('ask_owner waits across a restart, takes one answer, and returns it to Wivyn as the tool result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-ask-'));
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    bodies.push(JSON.parse(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // 1: ask. 2: answer after the tool result. 3: ask again, to be stopped.
    if (bodies.length === 2) response.end(chunk({ role: 'assistant', content: 'Deleted it.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    else response.end(askCall(`call_${bodies.length}`));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = gatewayEnv(address.port);
  const open = () => openHeartwood(root, { env });
  let heartwood = await open();
  try {
    const conversationId = await heartwood.root();
    const requestId = randomUUID();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Fix the word count.' }));
    const asked = await until(() => askOf(heartwood, conversationId, 'call_1'), waiting);
    assert.deepEqual([asked?.name, asked?.requestId, asked?.live, asked?.arguments], ['ask_owner', requestId, true,
      { question: 'Delete the unused import?', options: [{ label: 'Delete' }, { label: 'Keep', description: 'Only fix the count' }], allowText: false }]);
    await assert.rejects(heartwood.ask.answer({ conversationId, callId: 'call_1', answer: 'Something else' }), rejects('invalid_answer'));
    await assert.rejects(heartwood.ask.answer({ conversationId, callId: 'call_missing', answer: 'Delete' }), rejects('unknown_ask'));

    // The unanswered ask survives a restart: the call waits again instead of failing.
    await heartwood.close();
    heartwood = await open();
    assert.ok(waiting(await askOf(heartwood, conversationId, 'call_1')));
    const reply = await until(() => heartwood.ask.answer({ conversationId, callId: 'call_1', answer: 'Delete' }).catch(error => { if (rejects('unknown_ask')(error)) return null; throw error; }), value => value !== null);
    assert.deepEqual(reply, { callId: 'call_1', answer: 'Delete' });
    // Idempotent: the same answer again is fine, a different one conflicts.
    assert.deepEqual(await heartwood.ask.answer({ conversationId, callId: 'call_1', answer: 'Delete' }), reply);
    await assert.rejects(heartwood.ask.answer({ conversationId, callId: 'call_1', answer: 'Keep' }), rejects('answer_conflict'));

    const answered = await until(() => heartwood.conversations.snapshot({ conversationId }), snapshot => snapshot.turns[0]?.status === 'answered');
    assert.deepEqual(answered.items.map(item => item.type), ['message', 'tool', 'message']);
    const call = answered.items[1] as ToolItem;
    assert.deepEqual([call.status, call.details], ['done', { answer: 'Delete' }]);
    assert.match(JSON.stringify(bodies[1]!.messages.filter(message => message.role === 'tool')), /The owner answered: Delete/);
    assert.equal(bodies.length, 2);

    // Stopping the turn closes an open ask unanswered.
    const second = { conversationId, requestId: randomUUID() };
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, ...second, message: 'And the summary limit?' }));
    await until(() => askOf(heartwood, conversationId, 'call_3'), waiting);
    await heartwood.conversations.cancel(second);
    const stopped = await until(() => heartwood.conversations.snapshot({ conversationId }), snapshot => snapshot.turns[1]?.status === 'cancelled');
    assert.notDeepEqual((stopped.items.find(item => item.type === 'tool' && item.callId === 'call_3') as ToolItem | undefined)?.details, { answer: 'Delete' }, 'stopped unanswered');
    await assert.rejects(heartwood.ask.answer({ conversationId, callId: 'call_3', answer: 'Delete' }), rejects('unknown_ask'));
  } finally {
    await heartwood.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
