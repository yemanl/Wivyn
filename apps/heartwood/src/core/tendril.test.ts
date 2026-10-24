import { outcomes } from '../fixtures/outcomes.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { openAgent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';

test('a held provider cannot redirect an admitted turn by changing or clearing its project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-project-turn-'));
  const project = join(root, 'project-a');
  const other = join(root, 'project-b');
  const home = join(root, 'home');
  await mkdir(project); await mkdir(other);
  await writeFile(join(project, 'AGENTS.md'), 'PROJECT_A_INSTRUCTIONS');
  await writeFile(join(other, 'AGENTS.md'), 'PROJECT_B_INSTRUCTIONS');
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const held = new Promise<void>(resolve => { started = resolve; });
  const prompts: string[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const part of request) body += part;
    prompts.push(JSON.stringify(JSON.parse(body).messages));
    if (prompts.length === 1) {
      started();
      await waiting;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'write_a', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'printf original > held.txt' }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk({ role: 'assistant', content: 'Wrote original.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  const agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
  try {
    await agent.automaticMemory.setEnabled(false);
    const { conversationId } = await agent.snapshot();
    await agent.updateConversation({ action: 'project', conversationId, cwd: project });
    const admission = agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write after waiting.' }));
    const immediateChange = agent.updateConversation({ action: 'project', conversationId, cwd: other });
    const rejected = assert.rejects(immediateChange, /conversation_busy/);
    await admission;
    await rejected;
    await held;
    assert.match(prompts[0]!, /PROJECT_A_INSTRUCTIONS/);
    assert.doesNotMatch(prompts[0]!, /PROJECT_B_INSTRUCTIONS/);
    await assert.rejects(agent.updateConversation({ action: 'project', conversationId, cwd: other }), /conversation_busy/);
    await assert.rejects(agent.updateConversation({ action: 'project', conversationId, cwd: null }), /conversation_busy/);
    assert.equal((await agent.listConversations()).conversations[0]?.project?.cwd, await realpath(project));
    release();
    let snapshot = await agent.snapshot();
    for (let i = 0; i < 300 && snapshot.turns[0]?.status === 'pending'; i++) { await pause(20); snapshot = await agent.snapshot(); }
    assert.equal(snapshot.turns[0]?.status, 'answered');
    assert.equal(await readFile(join(project, 'held.txt'), 'utf8'), 'original');
    await assert.rejects(readFile(join(other, 'held.txt')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(home, 'held.txt')), { code: 'ENOENT' });
    await agent.updateConversation({ action: 'project', conversationId, cwd: other });
    assert.equal((await agent.listConversations()).conversations[0]?.project?.cwd, await realpath(other));
    await agent.updateConversation({ action: 'project', conversationId, cwd: null });
    assert.equal((await agent.listConversations()).conversations[0]?.project, null);
  } finally {
    release();
    await agent.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

test('saved project cwd survives keyless reopen and drives bash and project instructions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-computer-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'AGENTS.md'), 'Project-specific durable instructions.');
  const target = join(project, 'out.txt');
  const bodies: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    bodies.push(JSON.parse(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // First request: the model calls bash. Second: it answers after seeing the result.
    if (bodies.length === 1) response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'printf done > out.txt' }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    else response.end(chunk({ role: 'assistant', content: 'Wrote it.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  await mkdir(home);
  await writeFile(join(home, 'USER.md'), 'The owner writes TypeScript.');
  let agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
  try {
    const { conversationId } = await agent.snapshot();
    await agent.updateConversation({ action: 'project', conversationId, cwd: project });
    await agent.close();
    agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({}) });
    assert.deepEqual((await agent.listConversations()).conversations[0]?.project, { cwd: await realpath(project), branch: null });
    await agent.close();
    agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write the file.' }));
    let outcome;
    for (let i = 0; i < 200 && outcome?.status !== 'answered'; i++) { outcome = outcomes(await agent.snapshot())[0]?.outcome; await pause(25); }
    assert.deepEqual(outcome, { status: 'answered', answer: 'Wrote it.' });
    assert.equal(await readFile(target, 'utf8'), 'done');
    assert.deepEqual(['read', 'write', 'edit', 'bash'].filter(name => bodies[0]!.tools?.some(t => t.function.name === name)), ['read', 'write', 'edit', 'bash']);
    const system = JSON.stringify(bodies[0]!.messages.filter(m => m.role === 'system'));
    assert.match(system, /I am Wivyn/);
    assert.match(system, /The owner writes TypeScript/);
    assert.match(system, /Project-specific durable instructions/);
    assert.ok(system.includes(await realpath(project)));
    await agent.updateConversation({ action: 'project', conversationId, cwd: null });
    assert.equal((await agent.listConversations()).conversations[0]?.project, null);
  } finally {
    await agent.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
