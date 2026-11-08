import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { chunk, gateway, openHeartwood, settled, streamed, type TestHeartwood } from '../../fixtures/heartwood.js';
import { forkTitle } from './index.js';

const exec = promisify(execFile);
type Body = { messages: { role: string; content: unknown }[] };
type Call = { name: string; arguments: object };

const calls = (...list: Call[]) => chunk({ role: 'assistant', tool_calls: list.map((call, index) => ({ index, id: `call_${randomUUID().slice(0, 8)}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) })
  + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';
const said = (body: Body) => JSON.stringify(body.messages.filter(message => message.role === 'user').at(-1)?.content ?? '');

/** A model that does what each message names, then says it is done. */
async function model(steps: Record<string, Call[]>) {
  let requests = 0;
  const server = await gateway((body: Body, response) => {
    requests++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const step = Object.entries(steps).find(([message]) => said(body).includes(message))?.[1];
    response.end(body.messages.at(-1)?.role === 'tool' || !step ? streamed('Done.') : calls(...step));
  });
  return { ...server, requests: () => requests };
}

async function send(heartwood: TestHeartwood, conversationId: string, message: string) {
  const requestId = randomUUID();
  await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message }));
  await settled(heartwood, conversationId);
  return requestId;
}
const texts = async (heartwood: TestHeartwood, conversationId: string) =>
  (await heartwood.conversations.snapshot({ conversationId })).items.flatMap(item => item.type === 'message' ? [`${item.role}: ${item.text}`] : []);

test('going back two turns in a Git project puts the files back, leaves ignored ones, and forks the conversation as it was', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-'));
  const project = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-rewind-project-')));
  await exec('git', ['init', '-q', project]);
  await writeFile(join(project, '.gitignore'), 'ignored.txt\n');
  await writeFile(join(project, 'a.txt'), 'one');
  await exec('git', ['-C', project, 'add', '.']);
  await writeFile(join(project, 'u.txt'), 'untracked before');
  await writeFile(join(project, 'ignored.txt'), 'private before');
  const plan = [{ content: 'Change a', status: 'completed' }, { content: 'Change it again', status: 'pending' }];
  const server = await model({
    first: [{ name: 'bash', arguments: { command: "printf two > a.txt; printf created > new.txt; printf 'private after' > ignored.txt" } }, { name: 'todo_write', arguments: { todos: plan } }],
    second: [{ name: 'bash', arguments: { command: 'printf three > a.txt; rm u.txt; printf again > new.txt' } }],
  });
  let heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    const first = await send(heartwood, conversationId, 'first');
    const second = await send(heartwood, conversationId, 'second');

    const back = await heartwood.rewind.preview({ conversationId, requestId: first });
    assert.equal(back.turns, 2);
    assert.deepEqual(back.files.map(file => [file.path.slice(project.length + 1), file.action]).sort(), [['a.txt', 'restore'], ['new.txt', 'delete'], ['u.txt', 'restore']]);
    assert.deepEqual(back.missed, []);
    assert.equal(back.incomplete, true, 'an ignored file is never read, so going back cannot promise it');
    const last = await heartwood.rewind.preview({ conversationId, requestId: second });
    assert.equal(last.turns, 1);
    assert.deepEqual(last.files.map(file => [file.path.slice(project.length + 1), file.action]).sort(), [['a.txt', 'restore'], ['new.txt', 'restore'], ['u.txt', 'restore']]);
    await assert.rejects(heartwood.rewind.preview({ conversationId, requestId: randomUUID() }), /unknown_request/);

    // Back to before the second turn: the conversation only, so the files stay as they are.
    const middle = await heartwood.rewind.rewind({ conversationId, requestId: second, files: false, conversation: true });
    assert.deepEqual([middle.restored, middle.failed], [[], []]);
    assert.ok(middle.conversationId);
    assert.equal(await readFile(join(project, 'a.txt'), 'utf8'), 'three');
    assert.deepEqual(await texts(heartwood, middle.conversationId), ['owner: first', 'wivyn: Done.']);
    assert.deepEqual((await heartwood.conversations.snapshot({ conversationId: middle.conversationId })).turns.map(turn => [turn.requestId, turn.status]), [[first, 'answered']]);
    assert.deepEqual((await heartwood.todo.read({ conversationId: middle.conversationId })).todos, plan, 'the task list is copied as it was at the fork');
    const carried = await heartwood.rewind.preview({ conversationId: middle.conversationId, requestId: first });
    assert.deepEqual(carried.files.map(file => [file.path.slice(project.length + 1), file.action]).sort(), [['a.txt', 'restore'], ['new.txt', 'delete']],
      'a fork undoes the turns it carried over, and only those: u.txt went in a turn it does not have');

    // Back to before the first turn: files and conversation.
    const start = await heartwood.rewind.rewind({ conversationId, requestId: first, files: true, conversation: true });
    assert.deepEqual(start.restored.map(path => path.slice(project.length + 1)).sort(), ['a.txt', 'new.txt', 'u.txt']);
    assert.deepEqual(start.failed, []);
    assert.equal(await readFile(join(project, 'a.txt'), 'utf8'), 'one');
    assert.equal(await readFile(join(project, 'u.txt'), 'utf8'), 'untracked before');
    await assert.rejects(readFile(join(project, 'new.txt')), /ENOENT/);
    assert.equal(await readFile(join(project, 'ignored.txt'), 'utf8'), 'private after', 'an ignored file is left alone');
    assert.deepEqual(await texts(heartwood, start.conversationId!), []);
    assert.deepEqual((await heartwood.todo.read({ conversationId: start.conversationId! })).todos, []);
    assert.deepEqual((await heartwood.rewind.preview({ conversationId, requestId: first })).files, [], 'nothing is left to put back');

    // The original stays; the forks are the owner's, titled as such, in the same project.
    assert.deepEqual(await texts(heartwood, conversationId), ['owner: first', 'wivyn: Done.', 'owner: second', 'wivyn: Done.']);
    const listed = (await heartwood.conversations.list({})).conversations;
    assert.deepEqual(listed.map(item => item.title).sort(), ['Conversation', 'Conversation（回退）', 'Conversation（回退）']);
    assert.equal(listed.find(item => item.conversationId === middle.conversationId)?.project?.cwd, project);

    // The fork carries on, and after a restart its carried-over turn is not asked again.
    await send(heartwood, middle.conversationId, 'hello');
    assert.deepEqual(await texts(heartwood, middle.conversationId), ['owner: first', 'wivyn: Done.', 'owner: hello', 'wivyn: Done.']);
    await heartwood.close();
    const asked = server.requests();
    heartwood = await openHeartwood(root, { env: server.env() });
    assert.deepEqual((await settled(heartwood, middle.conversationId)).turns.map(turn => turn.status), ['answered', 'answered']);
    assert.equal(server.requests(), asked);
    const again = await heartwood.rewind.preview({ conversationId: middle.conversationId, requestId: first });
    assert.deepEqual([again.turns, again.files], [2, []], 'the files are already as they were');
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test('outside Git, files written by Wivyn go back and what a shell wrote is said to be unseen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-'));
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-rewind-folder-')));
  await mkdir(join(folder, 'notes'));
  await writeFile(join(folder, 'notes/today.md'), 'before');
  const server = await model({
    write: [{ name: 'write', arguments: { path: 'notes/today.md', content: 'after' } }, { name: 'write', arguments: { path: 'notes/new.md', content: 'new' } }],
    shell: [{ name: 'bash', arguments: { command: 'printf shell > shell.txt' } }],
  });
  const heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: folder });
    const written = await send(heartwood, conversationId, 'write');
    const plan = await heartwood.rewind.preview({ conversationId, requestId: written });
    assert.deepEqual(plan.files.map(file => [file.path.slice(folder.length + 1), file.action]).sort(), [['notes/new.md', 'delete'], ['notes/today.md', 'restore']]);
    assert.equal(plan.incomplete, false);

    await send(heartwood, conversationId, 'shell');
    const both = await heartwood.rewind.preview({ conversationId, requestId: written });
    assert.equal(both.incomplete, true, 'a shell outside Git may have changed anything');
    const result = await heartwood.rewind.rewind({ conversationId, requestId: written, files: true, conversation: false });
    assert.equal(result.conversationId, null);
    assert.equal(await readFile(join(folder, 'notes/today.md'), 'utf8'), 'before');
    await assert.rejects(readFile(join(folder, 'notes/new.md')), /ENOENT/);
    assert.equal(await readFile(join(folder, 'shell.txt'), 'utf8'), 'shell', 'what no one saw stays');
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
    await rm(folder, { recursive: true, force: true });
  }
});

test('a fork is marked once, however often it goes back', () => {
  assert.equal(forkTitle('Fix the counter'), 'Fix the counter（回退）');
  assert.equal(forkTitle('Fix the counter（回退）'), 'Fix the counter（回退）');
  assert.equal(forkTitle('x'.repeat(100)).length, 100);
});
