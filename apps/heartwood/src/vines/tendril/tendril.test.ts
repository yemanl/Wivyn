import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { outcomes } from '../../fixtures/outcomes.js';
import { chunk, gateway, openHeartwood, settled } from '../../fixtures/heartwood.js';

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
  const server = await gateway(async (body, response) => {
    prompts.push(JSON.stringify(body.messages));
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
  const env = server.env();
  const heartwood = await openHeartwood(root, { env });
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    const admission = heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write after waiting.' }));
    const immediateChange = heartwood.conversations.update({ action: 'project', conversationId, cwd: other });
    const rejected = assert.rejects(immediateChange, /conversation_busy/);
    await admission;
    await rejected;
    await held;
    assert.match(prompts[0]!, /PROJECT_A_INSTRUCTIONS/);
    assert.doesNotMatch(prompts[0]!, /PROJECT_B_INSTRUCTIONS/);
    await assert.rejects(heartwood.conversations.update({ action: 'project', conversationId, cwd: other }), /conversation_busy/);
    await assert.rejects(heartwood.conversations.update({ action: 'project', conversationId, cwd: null }), /conversation_busy/);
    assert.equal((await heartwood.conversations.list({})).conversations[0]?.project?.cwd, await realpath(project));
    release();
    let snapshot = await heartwood.conversations.snapshot({ conversationId });
    for (let i = 0; i < 300 && snapshot.turns[0]?.status === 'pending'; i++) { await pause(20); snapshot = await heartwood.conversations.snapshot({ conversationId }); }
    assert.equal(snapshot.turns[0]?.status, 'answered');
    assert.equal(await readFile(join(project, 'held.txt'), 'utf8'), 'original');
    await assert.rejects(readFile(join(other, 'held.txt')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(home, 'held.txt')), { code: 'ENOENT' });
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: other });
    assert.equal((await heartwood.conversations.list({})).conversations[0]?.project?.cwd, await realpath(other));
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: null });
    assert.equal((await heartwood.conversations.list({})).conversations[0]?.project, null);
  } finally {
    release();
    await heartwood.close(); await server.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('saved project cwd survives keyless reopen and drives bash and project instructions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-computer-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'AGENTS.md'), 'Project-specific durable instructions.');
  const target = join(project, 'out.txt');
  const bodies: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }[] = [];
  const server = await gateway(async (body, response) => {
    bodies.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // First request: the model calls bash. Second: it answers after seeing the result.
    if (bodies.length === 1) response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'printf done > out.txt' }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    else response.end(chunk({ role: 'assistant', content: 'Wrote it.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  const env = server.env();
  await mkdir(home);
  await writeFile(join(home, 'USER.md'), 'The owner writes TypeScript.');
  let heartwood = await openHeartwood(root, { env });
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    await heartwood.close();
    heartwood = await openHeartwood(root);
    assert.deepEqual((await heartwood.conversations.list({})).conversations[0]?.project, { cwd: await realpath(project), branch: null });
    await heartwood.close();
    heartwood = await openHeartwood(root, { env });
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write the file.' }));
    let outcome;
    for (let i = 0; i < 200 && outcome?.status !== 'answered'; i++) { outcome = outcomes(await heartwood.conversations.snapshot({ conversationId }))[0]?.outcome; await pause(25); }
    assert.deepEqual(outcome, { status: 'answered', answer: 'Wrote it.' });
    assert.equal(await readFile(target, 'utf8'), 'done');
    assert.deepEqual(['read', 'write', 'edit', 'bash'].filter(name => bodies[0]!.tools?.some(t => t.function.name === name)), ['read', 'write', 'edit', 'bash']);
    const system = JSON.stringify(bodies[0]!.messages.filter(m => m.role === 'system'));
    assert.match(system, /I am Wivyn/);
    assert.match(system, /The owner writes TypeScript/);
    assert.match(system, /Project-specific durable instructions/);
    assert.ok(system.includes(await realpath(project)));
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: null });
    assert.equal((await heartwood.conversations.list({})).conversations[0]?.project, null);
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
