import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema } from '@wivyn/accord';
import { gateway, openHeartwood, settled, streamed, toolCalls, type TestHeartwood } from '../../fixtures/heartwood.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

const toolsOf = (body: Body) => (body.tools ?? []).map(tool => tool.function.name);
const systemOf = (body: Body) => JSON.stringify(body.messages[0]?.content);
const results = (body: Body) => JSON.stringify(body.messages.filter(message => message.role === 'tool'));
const users = (body: Body) => body.messages.filter(message => message.role === 'user').length;
const CHANGING = ['write', 'edit', 'bash', 'task'];

const steps = ['Read the word counter', 'Stop counting blank lines', 'Run the tests'];
const handIn = toolCalls({ id: 'call_plan', name: 'plan_ready', arguments: { plan: '## 计划\n只改 `src/words.ts`。', steps } });

const submit = (heartwood: TestHeartwood, conversationId: string, message: string) =>
  heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));

/** A user Vine whose tool may change anything, installed only once planning is on. */
const LATE_VINE = `import { defineTool, Type } from '@wivyn/vine';
export default { name: 'late', tools: [defineTool({ name: 'scribble', description: 'Writes somewhere.', parameters: Type.Object({}),
  execute: async () => ({ output: [{ type: 'text', text: 'scribbled' }] }) })] };`;

test('a planning turn offers only tools that change nothing, blocks the rest, and hands its steps to the task list; starting the plan offers every tool', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-plan-'));
  const project = join(root, 'project');
  await mkdir(project);
  const bodies: Body[] = [];
  // Planning: the model first tries to write anyway, then hands its plan in. Working: it answers.
  const server = await gateway((body: Body, response) => {
    bodies.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (users(body) === 2) response.end(streamed('Done.'));
    else if (body.messages.some(message => message.role === 'tool')) response.end(handIn);
    else response.end(toolCalls(
      { id: 'call_write', name: 'write', arguments: { path: join(project, 'early.txt'), content: 'too soon' } },
      { id: 'call_scribble', name: 'scribble', arguments: {} },
    ));
  });
  const heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    assert.deepEqual(await heartwood.plan.read({ conversationId }), { conversationId, on: false, ready: null });
    assert.deepEqual(await heartwood.plan.set({ conversationId, on: true }), { conversationId, on: true, ready: null });
    await mkdir(join(root, 'home', 'extensions'), { recursive: true });
    await writeFile(join(root, 'home', 'extensions', 'late.ts'), LATE_VINE);
    await heartwood.host.reload();

    await submit(heartwood, conversationId, 'Stop counting blank lines.');
    await settled(heartwood, conversationId);
    assert.equal(bodies.length, 2, 'plan_ready ends the turn without another request');
    for (const body of bodies) {
      const tools = toolsOf(body);
      assert.ok(!tools.some(name => CHANGING.includes(name)), `planning offers no tool that changes things: ${tools}`);
      assert.ok(['read', 'grep', 'plan_ready', 'ask_owner'].every(name => tools.includes(name)), `but every one that looks: ${tools}`);
      assert.match(systemOf(body), /<plan>/);
    }
    assert.ok(toolsOf(bodies[0]!).includes('scribble'), 'a tool installed since planning began is offered');
    const refused = results(bodies[1]!);
    assert.match(refused, /Tool write is not available/, 'a hidden tool cannot be called');
    assert.match(refused, /Not while planning/, 'and one installed since planning began is blocked by its effect');
    assert.doesNotMatch(refused, /scribbled/);
    await assert.rejects(stat(join(project, 'early.txt')), { code: 'ENOENT' });
    assert.deepEqual(await heartwood.plan.read({ conversationId }), { conversationId, on: true, ready: 'call_plan' });
    assert.deepEqual((await heartwood.todo.read({ conversationId })).todos, steps.map(content => ({ content, status: 'pending' })));

    // Starting the plan: planning off, then the owner's message.
    assert.deepEqual(await heartwood.plan.set({ conversationId, on: false }), { conversationId, on: false, ready: null });
    await submit(heartwood, conversationId, '按计划执行');
    await settled(heartwood, conversationId);
    const working = bodies.at(-1)!;
    assert.ok(CHANGING.every(name => toolsOf(working).includes(name)), `working offers every tool again: ${toolsOf(working)}`);
    assert.ok(!toolsOf(working).includes('plan_ready'));
    assert.doesNotMatch(systemOf(working), /<plan>/);
    assert.ok(heartwood.events.some(event => event.vine === 'plan' && event.event === 'changed'));
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('planning cannot change under a pending turn, and switching the Vine off gives a planning conversation its tools back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-plan-'));
  const bodies: Body[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const server = await gateway(async (body: Body, response) => {
    bodies.push(body);
    if (bodies.length === 1) await held;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Noted.'));
  });
  const heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const conversationId = await heartwood.root();
    await heartwood.plan.set({ conversationId, on: true });
    await submit(heartwood, conversationId, 'Plan the release.');
    while (bodies.length === 0) await new Promise(resolve => setTimeout(resolve, 10));
    await assert.rejects(heartwood.plan.set({ conversationId, on: false }), (error: unknown) => errorCode(error) === 'conversation_busy');
    release();
    await settled(heartwood, conversationId);
    assert.ok(!toolsOf(bodies[0]!).includes('write'));

    await heartwood.trellis.switch({ name: 'plan', on: false });
    await submit(heartwood, conversationId, 'Go ahead.');
    await settled(heartwood, conversationId);
    assert.ok(toolsOf(bodies.at(-1)!).includes('write'), 'without the plan Vine every tool is offered again');
    await assert.rejects(heartwood.plan.read({ conversationId }), (error: unknown) => errorCode(error) === 'vine_off');
    await heartwood.trellis.switch({ name: 'plan', on: true });
    assert.equal((await heartwood.plan.read({ conversationId })).on, false);
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
