import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { Harness, ToolTask, createRegistry, defineExtension, hook } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { providerFromEnvironment } from '../provider.js';
import { createActionExtension } from './extension.js';
import { ActionsDoc, createActionStore } from './store.js';
import { createActionService } from './service.js';
import type { ActionService } from './service.js';
import { createActionFilesystem } from './filesystem.js';

for (const interrupt of [false, true]) test(`real native proposal ToolTask, unavailable write tools, unsafe replay (interrupt=${interrupt})`, { timeout: 20_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-action-tool-')));
  const root = join(directory, 'workspace'); const dataDirectory = join(directory, 'data');
  await mkdir(root); await mkdir(dataDirectory);
  const stat = await lstat(root);
  const publicId = randomUUID(); let service: ActionService; let proposals = 0; let reached = false; let failure: unknown;
  const calls = [
    { name: 'propose_text_action', args: { operation: 'create_text', path: 'note.txt', content: 'Hello 世界' } },
    { name: 'approve_action', args: { approve: true } }, { name: 'write_file', args: { path: 'note.txt', content: 'bad' } },
    { name: 'propose_text_action', args: { operation: 'create_text', path: 'note.txt', content: 'ARG_SENTINEL', approve: true } },
  ];
  const server = createServer(async (request, response) => {
    try {
      let body = ''; for await (const chunk of request) body += chunk;
      const input = JSON.parse(body);
      assert.deepEqual(input.tools.map((tool: { function: { name: string } }) => tool.function.name), ['propose_text_action']);
      const results = input.messages.filter((m: { role: string }) => m.role === 'tool');
      if (results.length) {
        assert.equal(results.length, 4);
        const json = JSON.stringify(results);
        if (interrupt) assert.match(json, /interrupted/); else assert.match(json, /proposed/);
        assert.match(json, /not available/); assert.match(json, /invalid_request/); assert.doesNotMatch(json, /ARG_SENTINEL/);
      }
      const delta = results.length ? { role: 'assistant', content: 'Reviewed proposal only.' } : {
        role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: `call_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })),
      };
      const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk(delta, null) + chunk({}, results.length ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch (e) { failure = e; response.writeHead(500); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
  let harness: Harness;
  const open = async (hold: boolean) => {
    const registry = createRegistry();
    registry.install(createActionExtension({ async propose(...args) { proposals++; return service.propose(...args); } }, publicId));
    if (hold) registry.install(defineExtension({ name: 'test.interrupt', hooks: [hook(ToolTask, {
      afterTool: async (call, _result, _api, context) => {
        if (call.name !== 'propose_text_action' || reached) return undefined;
        reached = true;
        await new Promise<void>((_resolve, reject) => { context.abortSignal!.addEventListener('abort', () => reject(new Error('test shutdown')), { once: true }); });
        return undefined;
      },
    })] }));
    const h = await Harness.open(await openNodeSqliteStorage(join(dataDirectory, 'session.sqlite')), { registry, models: provider.models, onReport: () => {} }, ctx);
    service = createActionService(createActionStore(h), createActionFilesystem({ currentGrant: async () => ({ root, identity: `${root}:${stat.dev}:${stat.ino}` }), dataDirectory }));
    return h;
  };
  t.after(async () => { await harness?.close(ctx); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
  harness = await open(interrupt);
  let conversation = await harness.root(ctx);
  await conversation.configure({ model: provider.model! }, ctx);
  const nativeId = conversation.id;
  await conversation.submit({ type: 'input', content: 'Propose a note; never approve it.', requestId: randomUUID() }, ctx);
  if (interrupt) {
    for (let i = 0; i < 500 && !reached; i++) await pause(10);
    assert.ok(reached);
    await harness.close(ctx);
    harness = await open(false);
    conversation = (await harness.conversation(nativeId, ctx))!;
    await conversation.configure({ model: provider.model! }, ctx);
    harness.resume();
  }
  await conversation.waitForIdle(ctx);
  if (failure) throw failure;
  assert.equal(proposals, 1, 'Unsafe native ToolTask never replays proposal creation');
  const state = await harness.snapshot(ActionsDoc, ctx);
  assert.equal(state?.records.length, 1); assert.equal(state?.records[0]?.result.status, 'proposed');
  await assert.rejects(readFile(join(root, 'note.txt')), { code: 'ENOENT' });
});
