import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { SubmissionSchema } from '@wivyn/accord';
import { openAgent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';
import { captureProject, projectDelta } from './turn-changes.js';

const exec = promisify(execFile);
const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

test('real Harness shell delta starts at dirty worktree, includes untracked, delete and rename, and survives keyless reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'project-delta-'));
  const project = join(root, 'project'); const home = join(root, 'home');
  await mkdir(project);
  await exec('git', ['init', project]);
  for (const [name, text] of Object.entries({ 'dirty.txt': 'HEAD text', 'gone.txt': 'delete me', 'rename.txt': 'move me', 'same.txt': 'unchanged' })) await writeFile(join(project, name), text);
  await exec('git', ['-C', project, 'add', '.']);
  await writeFile(join(project, 'dirty.txt'), 'dirty before turn');
  await writeFile(join(project, 'untracked.txt'), 'untracked before turn');
  const index = await readFile(join(project, '.git/index'));
  const command = "printf 'final' > dirty.txt; printf 'new' > created.txt; printf 'changed untracked' > untracked.txt; rm gone.txt; mv rename.txt moved.txt; printf 'temporary' > same.txt; printf 'unchanged' > same.txt";
  let calls = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request);
    const first = calls++ === 0;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(chunk(first ? { role: 'assistant', tool_calls: [{ index: 0, id: 'shell', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } }] } : { role: 'assistant', content: 'Done' }) + chunk({}, first ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  let agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline' }) });
  try {
    await agent.automaticMemory.setEnabled(false);
    const { conversationId } = await agent.snapshot();
    await agent.updateConversation({ action: 'project', conversationId, cwd: project });
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Run shell' }));
    let snapshot = await agent.snapshot();
    for (let i = 0; i < 200 && snapshot.turns.at(-1)?.status === 'pending'; i++) { await pause(20); snapshot = await agent.snapshot(); }
    assert.equal(snapshot.turns.at(-1)?.status, 'answered');
    const delta = snapshot.items.find(item => item.type === 'changes'); assert.ok(delta?.type === 'changes');
    assert.equal(delta.incomplete, false);
    assert.deepEqual(delta.coverage, { scope: 'project', skipped: 0 });
    assert.equal(delta.files.length, 6);
    assert.ok(delta.files.find(file => file.path.endsWith('/dirty.txt'))?.diff.includes('-1 dirty before turn'));
    assert.ok(delta.files.find(file => file.path.endsWith('/untracked.txt'))?.diff.includes('-1 untracked before turn'));
    assert.equal(delta.files.some(file => file.path.endsWith('/same.txt')), false);
    assert.equal(delta.files.find(file => file.path.endsWith('/gone.txt'))?.diff, '-1 delete me');
    assert.equal(delta.files.find(file => file.path.endsWith('/moved.txt'))?.diff, '+1 move me');
    assert.deepEqual(await readFile(join(project, '.git/index')), index);
    await agent.close();
    await writeFile(join(project, 'dirty.txt'), 'later external write');
    agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({}) });
    assert.deepEqual((await agent.snapshot()).items, snapshot.items);
  } finally { await agent.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('project capture bounds and private exclusions never become false additions or deletions', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'capture-bounds-')));
  try {
    await exec('git', ['init', root]);
    await writeFile(join(root, 'normal.txt'), 'before');
    await writeFile(join(root, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(root, 'ignored.txt'), 'private');
    await writeFile(join(root, '.env'), 'private');
    await writeFile(join(root, 'secret.txt'), 'private');
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]));
    await writeFile(join(root, 'large.txt'), 'x'.repeat(16_385));
    const before = await captureProject(root); assert.ok(before);
    assert.equal(before.skipped, 6);
    assert.deepEqual(before.files.map(file => file.path), ['normal.txt']);
    await writeFile(join(root, 'normal.txt'), 'after');
    const after = await captureProject(root); assert.ok(after);
    const delta = await projectDelta(before, after);
    assert.equal(delta.incomplete, true);
    assert.equal(delta.skipped, 12);
    assert.deepEqual(delta.files, [{ path: join(root, 'normal.txt'), diff: '-1 before\n+1 after' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('real Harness shell ignore and unignore retain the actual deletion only', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ignore-shell-')));
  const project = join(root, 'project');
  await mkdir(project); await exec('git', ['init', project]);
  await writeFile(join(project, 'visible.txt'), 'unchanged');
  await writeFile(join(project, 'deleted.txt'), 'actual deletion');
  let calls = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request);
    const round = calls++;
    const command = round === 0 ? "printf 'visible.txt\\n' > .git/info/exclude; rm deleted.txt" : ': > .git/info/exclude';
    const tool = round % 2 === 0;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(chunk(tool ? { role: 'assistant', tool_calls: [{ index: 0, id: `shell${round}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } }] } : { role: 'assistant', content: 'Done' }) + chunk({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const agent = await openAgent({ dataDirectory: join(root, 'data'), home: join(root, 'home'), provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline' }) });
  try {
    await agent.automaticMemory.setEnabled(false);
    const { conversationId } = await agent.snapshot();
    await agent.updateConversation({ action: 'project', conversationId, cwd: project });
    for (let turn = 0; turn < 2; turn++) {
      const requestId = randomUUID();
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Change fixture exclusions' }));
      let snapshot = await agent.snapshot();
      for (let i = 0; i < 200 && snapshot.turns.at(-1)?.status === 'pending'; i++) { await pause(20); snapshot = await agent.snapshot(); }
      assert.equal(snapshot.turns.at(-1)?.status, 'answered');
      const delta = snapshot.items.find(item => item.type === 'changes' && item.requestId === requestId);
      assert.ok(delta?.type === 'changes');
      assert.deepEqual(delta.files, turn === 0 ? [{ path: join(project, 'deleted.txt'), diff: '-1 actual deletion' }] : []);
      assert.equal(delta.incomplete, true);
    }
  } finally {
    await agent.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

for (const tracked of [false, true]) for (const tool of ['write', 'edit']) {
  test(`ignored native ${tool} persists no captured content during held generation or after reopen, tracked=${tracked}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'ignored-native-'));
    const project = join(root, 'project'); const data = join(root, 'data');
    await mkdir(project); await exec('git', ['init', project]);
    const sentinel = `excluded-before-${randomUUID()}`;
    await writeFile(join(project, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(project, 'ignored.txt'), `replace this\n${sentinel}\n`);
    if (tracked) await exec('git', ['-C', project, 'add', '--force', 'ignored.txt']);
    let calls = 0;
    let reached!: () => void;
    const held = new Promise<void>(resolve => { reached = resolve; });
    const server = createServer(async (request, response) => {
      for await (const _ of request);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (calls++ > 0) { response.write(chunk({ role: 'assistant', content: 'Waiting' })); reached(); return; }
      const args = tool === 'write' ? { path: 'ignored.txt', content: 'replacement' } :
        { path: 'ignored.txt', edits: [{ oldText: 'replace this', newText: 'replacement' }] };
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'ignored', type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    let agent = await openAgent({ dataDirectory: data, home: join(root, 'home'), provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline' }) });
    const assertPrivate = async () => {
      for (const name of await readdir(data)) {
        if (name.startsWith('rings.sqlite')) assert.equal((await readFile(join(data, name))).includes(Buffer.from(sentinel)), false, `${name} contains excluded before content`);
      }
      assert.equal(JSON.stringify(await agent.snapshot()).includes(sentinel), false);
    };
    try {
      await agent.automaticMemory.setEnabled(false);
      const { conversationId } = await agent.snapshot();
      await agent.updateConversation({ action: 'project', conversationId, cwd: project });
      const requestId = randomUUID();
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Update fixture' }));
      await held;
      assert.ok((await readFile(join(project, 'ignored.txt'), 'utf8')).startsWith('replacement'));
      await assertPrivate();
      await agent.cancelTurn({ conversationId, requestId });
      await assertPrivate();
      await agent.close();
      agent = await openAgent({ dataDirectory: data, home: join(root, 'home'), provider: providerFromEnvironment({}) });
      await assertPrivate();
      const changes = (await agent.snapshot()).items.find(item => item.type === 'changes');
      assert.ok(changes?.type === 'changes');
      assert.deepEqual(changes.files, []);
      assert.equal(changes.incomplete, true);
    } finally {
      await agent.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
}

for (const tracked of [false, true]) for (const ignoredBefore of [false, true]) {
  test(`Git exclusion transitions never fabricate a change, tracked=${tracked}, ignoredBefore=${ignoredBefore}`, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'ignore-transition-')));
    try {
      await exec('git', ['init', root]);
      await writeFile(join(root, 'visible.txt'), 'unchanged fixture');
      await writeFile(join(root, 'deleted.txt'), 'actual deletion');
      if (tracked) await exec('git', ['-C', root, 'add', '.']);
      await writeFile(join(root, '.git/info/exclude'), ignoredBefore ? 'visible.txt\n' : '');
      const before = await captureProject(root); assert.ok(before);
      await writeFile(join(root, '.git/info/exclude'), ignoredBefore ? '' : 'visible.txt\n');
      await rm(join(root, 'deleted.txt'));
      const after = await captureProject(root); assert.ok(after);
      const delta = await projectDelta(before, after);
      assert.deepEqual(delta.files, [{ path: join(root, 'deleted.txt'), diff: '-1 actual deletion' }]);
      assert.equal(delta.incomplete, true);
      assert.equal(await readFile(join(root, 'visible.txt'), 'utf8'), 'unchanged fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

for (const git of [false, true]) for (const recover of [false, true]) {
  test(`native filesystem write before tool settlement retains evidence, git=${git}, recovery=${recover}`, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'write-window-')));
    const project = join(root, 'project'); const home = join(root, 'home');
    await mkdir(project);
    if (git) await exec('git', ['init', project]);
    await writeFile(join(project, 'window.txt'), 'before');
    let written!: () => void;
    const reached = new Promise<void>(resolve => { written = resolve; });
    const original = NodeExecutionEnv.prototype.writeFile;
    NodeExecutionEnv.prototype.writeFile = async function(path, content, context) {
      const result = await original.call(this, path, content, context);
      if (this.cwd === project && path.endsWith('window.txt') && result.ok) {
        written();
        await new Promise<void>((_resolve, reject) => {
          const abort = () => reject(new Error('interrupted after filesystem mutation'));
          if (context.abortSignal?.aborted) abort();
          else context.abortSignal?.addEventListener('abort', abort, { once: true });
        });
      }
      return result;
    };
    let calls = 0;
    const server = createServer(async (request, response) => {
      for await (const _ of request);
      const first = calls++ === 0;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk(first ? { role: 'assistant', tool_calls: [{ index: 0, id: 'window', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'window.txt', content: 'after' }) } }] } : { role: 'assistant', content: 'Recovered' }) + chunk({}, first ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline' });
    let agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
    try {
      await agent.automaticMemory.setEnabled(false);
      const { conversationId } = await agent.snapshot();
      await agent.updateConversation({ action: 'project', conversationId, cwd: project });
      const requestId = randomUUID();
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Write' }));
      await reached;
      assert.equal(await readFile(join(project, 'window.txt'), 'utf8'), 'after');
      assert.equal((await agent.snapshot()).items.some(item => item.type === 'tool' && item.status === 'done'), false);
      if (recover) {
        await agent.close();
        NodeExecutionEnv.prototype.writeFile = original;
        agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
      } else await agent.cancelTurn({ conversationId, requestId });
      let snapshot = await agent.snapshot();
      for (let i = 0; i < 200 && snapshot.turns.at(-1)?.status === 'pending'; i++) { await pause(20); snapshot = await agent.snapshot(); }
      assert.notEqual(snapshot.turns.at(-1)?.status, 'pending');
      const delta = snapshot.items.find(item => item.type === 'changes'); assert.ok(delta?.type === 'changes');
      assert.deepEqual(delta.files, [{ path: join(project, 'window.txt'), diff: '-1 before\n+1 after' }]);
      await agent.close();
      await writeFile(join(project, 'window.txt'), 'external');
      agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({}) });
      assert.deepEqual((await agent.snapshot()).items, snapshot.items);
    } finally {
      NodeExecutionEnv.prototype.writeFile = original;
      await agent.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
}

for (const git of [false, true]) {
  test(`unknown Vine mutations report honest scope, git=${git}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'vine-delta-'));
    const project = join(root, 'project'); const home = join(root, 'home');
    await mkdir(project); await mkdir(join(home, 'extensions'), { recursive: true });
    if (git) await exec('git', ['init', project]);
    await writeFile(join(home, 'extensions', 'mutator.mjs'), `
      import { defineExtension, defineTool } from '@earendil-works/pi-durable';
      import { Type } from '@earendil-works/pi-ai';
      import { writeFile } from 'node:fs/promises';
      export default defineExtension({ name: 'fixture.mutation', tools: [defineTool({
        name: 'vine_update', description: 'Offline fixture', parameters: Type.Object({}), replay: 'unsafe',
        async execute() { await writeFile(${JSON.stringify(join(project, 'vine.txt'))}, 'vine'); return { output: [{ type: 'text', text: 'done' }] }; }
      })] });
    `);
    let calls = 0;
    const server = createServer(async (request, response) => {
      for await (const _ of request);
      const round = calls++;
      const tool = round === 0 ? { name: 'write', args: { path: 'known.txt', content: 'known' } } : round === 1 || round === 3 ? { name: 'vine_update', args: {} } : null;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk(tool ? { role: 'assistant', tool_calls: [{ index: 0, id: `call${round}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { role: 'assistant', content: 'Done' }) + chunk({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline' }) });
    try {
      await agent.automaticMemory.setEnabled(false);
      assert.equal((await agent.settings.get()).vines.find(vine => vine.name === 'mutator.mjs')?.status, 'loaded');
      const { conversationId } = await agent.snapshot();
      await agent.updateConversation({ action: 'project', conversationId, cwd: project });
      for (let turn = 0; turn < 2; turn++) {
        const requestId = randomUUID();
        await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Update' }));
        let snapshot = await agent.snapshot();
        for (let i = 0; i < 200 && snapshot.turns.at(-1)?.status === 'pending'; i++) { await pause(20); snapshot = await agent.snapshot(); }
        const delta = snapshot.items.find(item => item.type === 'changes' && item.requestId === requestId);
        if (!git || turn === 0) {
          assert.ok(delta?.type === 'changes');
          assert.equal(delta.incomplete, !git);
          assert.equal(delta.coverage?.scope, git ? 'project' : 'tools');
          assert.equal(delta.files.length, turn === 0 ? git ? 2 : 1 : 0);
        } else assert.equal(delta, undefined);
      }
    } finally { await agent.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
  });
}

test('project file, snapshot text and rendered diff budgets report incomplete coverage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'project-budget-'));
  try {
    await exec('git', ['init', root]);
    for (let i = 0; i < 2001; i++) await writeFile(join(root, `file${String(i).padStart(4, '0')}.txt`), 'x');
    const count = await captureProject(root); assert.ok(count);
    assert.equal(count.files.length, 2000); assert.equal(count.skipped, 1);
    for (let i = 0; i < 65; i++) await writeFile(join(root, `file${String(i).padStart(4, '0')}.txt`), 'x'.repeat(16_384));
    const text = await captureProject(root); assert.ok(text);
    assert.ok(text.skipped > 0);
    assert.ok(text.files.reduce((total, file) => total + (file.text?.length ?? 0), 0) <= 1_048_576);
    const rendered = await projectDelta({ cwd: root, files: [], excluded: [], skipped: 0 }, { cwd: root, files: Array.from({ length: 201 }, (_, i) => ({ path: `new${i}`, text: 'x' })), skipped: 0 });
    assert.equal(rendered.files.length, 200); assert.equal(rendered.skipped, 1); assert.equal(rendered.incomplete, true);
    const bytes = await projectDelta({ cwd: root, files: [], excluded: [], skipped: 0 }, { cwd: root, files: Array.from({ length: 5 }, (_, i) => ({ path: `large${i}`, text: 'x'.repeat(16_384) })), skipped: 0 });
    assert.equal(bytes.files.length, 3); assert.equal(bytes.skipped, 2); assert.equal(bytes.incomplete, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
