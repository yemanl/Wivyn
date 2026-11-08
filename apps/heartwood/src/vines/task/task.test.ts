import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema, TaskDetailsSchema, type TranscriptItem } from '@wivyn/accord';
import { gatewayEnv, openHeartwood, type TestHeartwood } from '../../fixtures/heartwood.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
type ToolItem = Extract<TranscriptItem, { type: 'tool' }>;

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const answer = (text: string) => chunk({ role: 'assistant', content: text }) + chunk({}, 'stop') + 'data: [DONE]\n\n';
const taskCalls = (...calls: { id: string; kind: string; description: string; prompt: string }[]) =>
  chunk({ role: 'assistant', tool_calls: calls.map(({ id, ...args }, index) => ({ index, id, type: 'function', function: { name: 'task', arguments: JSON.stringify(args) } })) })
  + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';
const text = (content: unknown) => typeof content === 'string' ? content : JSON.stringify(content);
const toolsOf = (body: Body) => (body.tools ?? []).map(tool => tool.function.name).sort();
const isChild = (body: Body) => text(body.messages[0]?.content).includes('You are a subagent');
const prompt = (body: Body) => text(body.messages.filter(message => message.role === 'user').at(-1)?.content);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 400; i++) { const value = await read(); if (done(value)) return value; await pause(25); }
  throw new Error(`timed out: ${JSON.stringify(await read()).slice(0, 2000)}`);
}

/** A gateway whose replies the test writes per request; it records every request body. */
async function gateway(reply: (body: Body, response: ServerResponse) => void) {
  const bodies: Body[] = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const part of request) raw += part;
    const body = JSON.parse(raw) as Body;
    bodies.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    reply(body, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    bodies, env: gatewayEnv(address.port),
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

const submit = (heartwood: TestHeartwood, conversationId: string, message: string) =>
  heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
const turnOf = async (heartwood: TestHeartwood, conversationId: string) => (await heartwood.conversations.snapshot({ conversationId })).turns.at(-1)?.status;
const taskItems = async (heartwood: TestHeartwood, conversationId: string) =>
  (await heartwood.conversations.snapshot({ conversationId })).items.filter((item): item is ToolItem => item.type === 'tool' && item.name === 'task');
const childOf = (item: ToolItem | undefined) => item && TaskDetailsSchema.safeParse(item.details).data?.conversationId;

const explore = { id: 'call_explore', kind: 'explore', description: 'Find the word counter', prompt: 'Where are words counted?' };
const general = { id: 'call_general', kind: 'general', description: 'Fix the blank lines', prompt: 'Stop counting blank lines.' };

test('two subagents run in parallel, each with its own tools, and their answers return to the turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-'));
  const held: (() => void)[] = [];
  const server = await gateway((body, response) => {
    if (!isChild(body)) {
      response.end(body.messages.some(message => message.role === 'tool') ? answer('Both subagents are done.') : taskCalls(explore, general));
      return;
    }
    // Each subagent waits until both have asked, which only happens when they run at the same time.
    held.push(() => response.end(answer(prompt(body).includes('Where') ? 'Words are counted in src/words.ts:2.' : 'Blank lines no longer count.')));
    if (held.length === 2) for (const release of held) release();
  });
  const heartwood = await openHeartwood(root, { env: server.env });
  try {
    const conversationId = await heartwood.root();
    await submit(heartwood, conversationId, 'Fix the word count.');
    await until(() => turnOf(heartwood, conversationId), status => status === 'answered');

    const children = server.bodies.filter(isChild);
    assert.equal(children.length, 2);
    const exploreTools = toolsOf(children.find(body => prompt(body).includes('Where'))!);
    const generalTools = toolsOf(children.find(body => prompt(body).includes('blank'))!);
    assert.ok(!exploreTools.some(name => ['write', 'edit', 'bash', 'task', 'ask_owner'].includes(name)), `explore gets no tool that changes things or waits: ${exploreTools}`);
    assert.ok(exploreTools.includes('read') && exploreTools.includes('grep'));
    assert.ok(generalTools.includes('write') && generalTools.includes('bash'), `general gets the tools that change things: ${generalTools}`);
    assert.ok(!generalTools.includes('task') && !generalTools.includes('ask_owner'), `but not task or ask_owner: ${generalTools}`);
    assert.match(text(children[0]!.messages[0]!.content), /<remembering>/, 'a subagent has the same prompt sections');
    assert.doesNotMatch(text(children[0]!.messages[0]!.content), /<task>/, 'and is not told about subagents');
    assert.match(text(server.bodies[0]!.messages[0]!.content), /<task>/);

    const results = JSON.stringify(server.bodies.at(-1)!.messages.filter(message => message.role === 'tool'));
    assert.match(results, /Words are counted in src\/words.ts:2\./);
    assert.match(results, /Blank lines no longer count\./);

    const items = await taskItems(heartwood, conversationId);
    assert.deepEqual(items.map(item => [item.callId, item.status]), [['call_explore', 'done'], ['call_general', 'done']]);
    const child = childOf(items[0])!;
    const transcript = await heartwood.conversations.snapshot({ conversationId: child });
    assert.deepEqual(transcript.turns.map(turn => turn.status), ['answered']);
    assert.deepEqual(transcript.items.filter(item => item.type === 'message').map(item => item.type === 'message' && item.text), ['Where are words counted?', 'Words are counted in src/words.ts:2.']);
    const listed = (await heartwood.conversations.list({})).conversations.map(item => item.conversationId);
    assert.deepEqual(listed, [conversationId], 'subagents are not listed');
    await assert.rejects(submit(heartwood, child, 'Hello?'), /unknown_conversation/, 'the owner cannot write to a subagent');
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a subagent cut off by a restart carries on, and stopping the turn stops the subagent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-'));
  let hold = true;
  const server = await gateway((body, response) => {
    if (!isChild(body)) {
      const results = body.messages.filter(message => message.role === 'tool').length;
      const asked = body.messages.filter(message => message.role === 'user').length;
      response.end(results >= asked ? answer('Done.') : taskCalls({ ...explore, id: `call_${asked}` }));
      return;
    }
    // Held subagent requests never get an answer; the connection is cut when Heartwood closes or the turn stops.
    if (!hold) response.end(answer('Words are counted in src/words.ts:2.'));
  });
  const open = () => openHeartwood(root, { env: server.env });
  let heartwood = await open();
  try {
    const conversationId = await heartwood.root();
    await submit(heartwood, conversationId, 'Where are words counted?');
    await until(async () => server.bodies.filter(isChild).length, count => count === 1);
    await heartwood.close();

    hold = false;
    heartwood = await open();
    await until(() => turnOf(heartwood, conversationId), status => status === 'answered');
    const [first] = await taskItems(heartwood, conversationId);
    assert.equal(first?.status, 'done');
    assert.match(first!.output, /src\/words.ts:2/);
    assert.deepEqual((await heartwood.conversations.snapshot({ conversationId: childOf(first)! })).turns.map(turn => turn.status), ['answered'], 'the same subagent answered once');

    hold = true;
    const requestId = randomUUID();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Look again.' }));
    const second = await until(async () => (await taskItems(heartwood, conversationId))[1], item => childOf(item) !== undefined);
    await until(async () => server.bodies.filter(isChild).length, count => count === 3);
    await heartwood.conversations.cancel({ conversationId, requestId });
    await until(() => turnOf(heartwood, conversationId), status => status === 'cancelled');
    await until(() => turnOf(heartwood, childOf(second)!), status => status === 'cancelled');
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
