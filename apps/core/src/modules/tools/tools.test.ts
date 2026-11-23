import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { outcomes } from '../../testing/outcomes.js';
import { chunk, gateway, openCore } from '../../testing/core.js';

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
  const core = await openCore(root, { env });
  try {
    const conversationId = await core.root();
    const draftFiles = await core.tools.files({ cwd: project, query: 'AGENTS' });
    assert.equal(draftFiles.root, await realpath(project));
    assert.deepEqual(draftFiles.files, ['AGENTS.md']);
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const admission = core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write after waiting.' }));
    const immediateChange = core.conversations.update({ action: 'project', conversationId, cwd: other });
    const rejected = assert.rejects(immediateChange, /conversation_busy/);
    await admission;
    await rejected;
    await held;
    assert.match(prompts[0]!, /PROJECT_A_INSTRUCTIONS/);
    assert.doesNotMatch(prompts[0]!, /PROJECT_B_INSTRUCTIONS/);
    await assert.rejects(core.conversations.update({ action: 'project', conversationId, cwd: other }), /conversation_busy/);
    await assert.rejects(core.conversations.update({ action: 'project', conversationId, cwd: null }), /conversation_busy/);
    assert.equal((await core.conversations.list({})).conversations[0]?.project?.cwd, await realpath(project));
    release();
    let snapshot = await core.conversations.snapshot({ conversationId });
    for (let i = 0; i < 300 && snapshot.turns[0]?.status === 'pending'; i++) { await pause(20); snapshot = await core.conversations.snapshot({ conversationId }); }
    assert.equal(snapshot.turns[0]?.status, 'answered');
    assert.equal(await readFile(join(project, 'held.txt'), 'utf8'), 'original');
    await assert.rejects(readFile(join(other, 'held.txt')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(home, 'held.txt')), { code: 'ENOENT' });
    await core.conversations.update({ action: 'project', conversationId, cwd: other });
    assert.equal((await core.conversations.list({})).conversations[0]?.project?.cwd, await realpath(other));
    await core.conversations.update({ action: 'project', conversationId, cwd: null });
    assert.equal((await core.conversations.list({})).conversations[0]?.project, null);
  } finally {
    release();
    await core.close(); await server.close();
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
  let core = await openCore(root, { env });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await core.close();
    core = await openCore(root);
    assert.deepEqual((await core.conversations.list({})).conversations[0]?.project, { cwd: await realpath(project), branch: null });
    await core.close();
    core = await openCore(root, { env });
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Write the file.' }));
    let outcome: ReturnType<typeof outcomes>[number]['outcome'] | undefined;
    for (let i = 0; i < 200 && outcome?.status !== 'answered'; i++) { outcome = outcomes(await core.conversations.snapshot({ conversationId }))[0]?.outcome; await pause(25); }
    assert.deepEqual(outcome, { status: 'answered', answer: 'Wrote it.' });
    assert.equal(await readFile(target, 'utf8'), 'done');
    assert.deepEqual(['read', 'write', 'edit', 'bash'].filter(name => bodies[0]!.tools?.some(t => t.function.name === name)), ['read', 'write', 'edit', 'bash']);
    const system = JSON.stringify(bodies[0]!.messages.filter(m => m.role === 'system'));
    assert.match(system, /我是 Wivyn/);
    assert.match(system, /Project-specific durable instructions/);
    assert.ok(system.includes(await realpath(project)));
    await core.conversations.update({ action: 'project', conversationId, cwd: null });
    assert.equal((await core.conversations.list({})).conversations[0]?.project, null);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
