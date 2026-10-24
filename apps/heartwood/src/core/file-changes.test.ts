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

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

test('actual Tendril mutations aggregate per turn and remain historical after keyless reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-changes-'));
  const project = join(root, 'project');
  const home = join(root, 'home');
  await mkdir(project);
  await writeFile(join(project, 'existing.txt'), 'preexisting dirty\n');
  await writeFile(join(project, 'unrelated.txt'), 'never attributed');
  let requests = 0;
  const plan = [
    { name: 'edit', args: { path: './existing.txt', edits: [{ oldText: 'preexisting dirty', newText: 'intermediate' }] } },
    { name: 'edit', args: { path: 'existing.txt', edits: [{ oldText: 'intermediate', newText: 'final' }] } },
    { name: 'write', args: { path: 'created.txt', content: 'created\n' } },
    null,
    { name: 'write', args: { path: 'existing.txt', content: 'second turn\n' } },
    { name: 'edit', args: { path: 'missing.txt', edits: [{ oldText: 'absent', newText: 'new' }] } },
    null,
    { name: 'edit', args: { path: 'existing.txt', edits: [{ oldText: 'second turn', newText: 'temporary' }] } },
    { name: 'write', args: { path: 'existing.txt', content: 'second turn\n' } },
    null,
    { name: 'write', args: { path: 'failed-turn.txt', content: 'saved before failure' } },
    'fail',
    { name: 'write', args: { path: 'stopped-turn.txt', content: 'saved before stop' } },
    'stall',
  ];
  const server = createServer(async (request, response) => {
    for await (const _ of request);
    const next = plan[requests++];
    if (next === 'fail') { response.writeHead(401); response.end('{}'); return; }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (next === 'stall') { response.write(chunk({ role: 'assistant', content: 'Waiting' })); return; }
    assert.ok(typeof next !== 'string');
    const delta = next ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] } : { role: 'assistant', content: 'Done.' };
    response.end(chunk(delta) + chunk({}, next ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  let agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider });
  try {
    await agent.automaticMemory.setEnabled(false);
    const { conversationId } = await agent.snapshot();
    await agent.updateConversation({ action: 'project', conversationId, cwd: project });
    const run = async (expected = 'answered') => {
      const requestId = randomUUID();
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Change files.' }));
      let snapshot = await agent.snapshot(conversationId);
      for (let i = 0; i < 200 && snapshot.turns.at(-1)?.status === 'pending'; i++) { await pause(25); snapshot = await agent.snapshot(conversationId); }
      assert.equal(snapshot.turns.at(-1)?.status, expected);
      return { requestId, snapshot };
    };
    const first = await run();
    const firstChange = first.snapshot.items.find(item => item.type === 'changes');
    assert.deepEqual(firstChange, { seq: 5, type: 'changes', requestId: first.requestId, live: false, coverage: { scope: 'tools', skipped: 0 }, incomplete: false, files: [
      { path: join(await realpath(project), 'existing.txt'), diff: '-1 preexisting dirty\n+1 final\n...' },
      { path: join(await realpath(project), 'created.txt'), diff: '+1 created\n+2 ' },
    ] });
    assert.equal(await readFile(join(project, 'existing.txt'), 'utf8'), 'final\n');
    const second = await run();
    const summaries = second.snapshot.items.filter(item => item.type === 'changes');
    assert.equal(summaries.length, 2);
    assert.deepEqual(summaries[0], firstChange);
    assert.deepEqual(summaries[1]?.files, [{ path: join(await realpath(project), 'existing.txt'), diff: '-1 final\n+1 second turn\n...' }]);
    assert.equal(summaries[1]?.incomplete, true);
    assert.equal(JSON.stringify(summaries).includes('unrelated.txt'), false);
    assert.equal(JSON.stringify(summaries).includes('missing.txt'), false);
    const third = await run();
    assert.deepEqual(third.snapshot.items.filter(item => item.type === 'changes'), summaries);
    assert.equal(JSON.stringify(third.snapshot.items).includes('wivynFileChanges'), false);
    const failed = await run('failed');
    const failedChange = failed.snapshot.items.find(item => item.type === 'changes' && item.requestId === failed.requestId);
    assert.ok(failedChange?.type === 'changes');
    assert.deepEqual(failedChange.files, [{ path: join(await realpath(project), 'failed-turn.txt'), diff: '+1 saved before failure' }]);
    const stoppedId = randomUUID();
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: stoppedId, message: 'Write then wait.' }));
    let stopped = await agent.snapshot(conversationId);
    for (let i = 0; i < 200 && !stopped.items.some(item => item.requestId === stoppedId && item.type === 'tool' && item.status === 'done'); i++) { await pause(25); stopped = await agent.snapshot(conversationId); }
    assert.equal(stopped.items.some(item => item.requestId === stoppedId && item.type === 'changes'), false);
    await agent.cancelTurn({ conversationId, requestId: stoppedId });
    stopped = await agent.snapshot(conversationId);
    assert.equal(stopped.turns.at(-1)?.status, 'cancelled');
    const stoppedChange = stopped.items.find(item => item.type === 'changes' && item.requestId === stoppedId);
    assert.ok(stoppedChange?.type === 'changes');
    assert.deepEqual(stoppedChange.files, [{ path: join(await realpath(project), 'stopped-turn.txt'), diff: '+1 saved before stop' }]);
    await agent.close();
    await writeFile(join(project, 'existing.txt'), 'changed externally after the turns');
    agent = await openAgent({ dataDirectory: join(root, 'data'), home, provider: providerFromEnvironment({}) });
    assert.deepEqual((await agent.snapshot(conversationId)).items, stopped.items);
  } finally {
    await agent.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
