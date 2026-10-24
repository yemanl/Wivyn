import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema, type TranscriptItem } from '@wivyn/accord';
import { AdmissionError, openAgent, type Agent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const askCall = (id: string) => chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: 'ask_owner', arguments: JSON.stringify({
  question: 'Delete the unused import?', options: [{ label: 'Delete' }, { label: 'Keep', description: 'Only fix the count' }], allowText: false,
}) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';
const rejects = (code: string) => (error: unknown) => error instanceof AdmissionError && error.code === code;

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 400; i++) { const value = await read(); if (done(value)) return value; await pause(25); }
  throw new Error(`timed out: ${JSON.stringify(await read()).slice(0, 2000)}`);
}
const askOf = async (agent: Agent, conversationId: string, callId: string) =>
  (await agent.snapshot(conversationId)).items.find((item): item is Extract<TranscriptItem, { type: 'ask' }> => item.type === 'ask' && item.callId === callId);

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
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  const open = () => openAgent({ dataDirectory: join(root, 'data'), home: join(root, 'home'), provider });
  let agent = await open();
  try {
    const { conversationId } = await agent.snapshot();
    const requestId = randomUUID();
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Fix the word count.' }));
    const asked = await until(() => askOf(agent, conversationId, 'call_1'), ask => ask?.status === 'open');
    assert.deepEqual({ ...asked, seq: 0 }, { seq: 0, type: 'ask', requestId, live: true, callId: 'call_1', question: 'Delete the unused import?', detail: null,
      options: [{ label: 'Delete', description: null }, { label: 'Keep', description: 'Only fix the count' }], allowText: false, status: 'open', answer: null });
    await assert.rejects(agent.answerAsk({ conversationId, callId: 'call_1', answer: 'Something else' }), rejects('invalid_answer'));
    await assert.rejects(agent.answerAsk({ conversationId, callId: 'call_missing', answer: 'Delete' }), rejects('unknown_ask'));

    // The unanswered ask survives a restart: the call waits again instead of failing.
    await agent.close();
    agent = await open();
    assert.equal((await askOf(agent, conversationId, 'call_1'))?.status, 'open');
    const reply = await until(() => agent.answerAsk({ conversationId, callId: 'call_1', answer: 'Delete' }).catch(error => { if (rejects('unknown_ask')(error)) return null; throw error; }), value => value !== null);
    assert.deepEqual(reply, { callId: 'call_1', answer: 'Delete' });
    // Idempotent: the same answer again is fine, a different one conflicts.
    assert.deepEqual(await agent.answerAsk({ conversationId, callId: 'call_1', answer: 'Delete' }), reply);
    await assert.rejects(agent.answerAsk({ conversationId, callId: 'call_1', answer: 'Keep' }), rejects('answer_conflict'));

    const answered = await until(() => agent.snapshot(conversationId), snapshot => snapshot.turns[0]?.status === 'answered');
    assert.deepEqual(answered.items.map(item => item.type), ['message', 'ask', 'message']);
    assert.deepEqual([answered.items[1]?.type === 'ask' && answered.items[1].status, answered.items[1]?.type === 'ask' && answered.items[1].answer], ['answered', 'Delete']);
    assert.match(JSON.stringify(bodies[1]!.messages.filter(message => message.role === 'tool')), /The owner answered: Delete/);
    assert.equal(bodies.length, 2);

    // Stopping the turn closes an open ask unanswered.
    const second = { conversationId, requestId: randomUUID() };
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, ...second, message: 'And the summary limit?' }));
    await until(() => askOf(agent, conversationId, 'call_3'), ask => ask?.status === 'open');
    await agent.cancelTurn(second);
    assert.equal((await until(() => askOf(agent, conversationId, 'call_3'), ask => ask?.status !== 'open'))?.status, 'cancelled');
    await assert.rejects(agent.answerAsk({ conversationId, callId: 'call_3', answer: 'Delete' }), rejects('unknown_ask'));
  } finally {
    await agent.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
