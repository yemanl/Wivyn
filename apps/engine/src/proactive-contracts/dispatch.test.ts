import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc, defineExtension, defineTool, hook, GenerationTask, ToolTask, CompactionTask } from '@earendil-works/pi-durable';
import type { ConversationId, TaskId } from '@earendil-works/pi-durable';
import { createModels, createProvider, Type } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';

const Budget = defineDoc<{ model: number; tools: number; deadline: number; stopped: boolean; receipts: { id: string; kind: string }[] }>({ kind: 'preflight.budget', scope: 'session', version: 1,
  initial: () => ({ model: 0, tools: 0, deadline: 0, stopped: false, receipts: [] }) });

test('actual Pi dispatch: internal HTTP retry, native retry/recovery, tool execute gate, deadline and durable precharge', { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-stage0-dispatch-'));
  let h: Harness;
  let now = 1_000;
  let maxModel = 20; let maxTools = 1;
  let clientRetries = 1;
  let sends = 0; let effects = 0; let requests = 0; let toolHooks = 0;
  let compactDeclined = 0;
  let holdTool = false; let toolStarted: (() => void) | undefined;
  let mode: 'retry' | 'native_retry' | 'hold' | 'tool' = 'retry';
  let held: (() => void) | undefined;
  const heldStarted = new Promise<void>(r => { held = r; });
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = JSON.parse(body); sends++;
    // The server observes only calls whose charge has already committed.
    assert.ok((await h.snapshot(Budget, context))!.model >= sends);
    if ((mode === 'retry' && sends === 1) || mode === 'native_retry' && sends === 3) {
      res.writeHead(503, { 'retry-after-ms': '1' }); res.end('synthetic unavailable'); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'hold') { res.write(': synthetic held\n\n'); held?.(); return; }
    const delta = mode === 'tool' && !input.messages.some((m: { role: string }) => m.role === 'tool')
      ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call1', type: 'function', function: { name: 'bounded_read', arguments: '{}' } }] }
      : { role: 'assistant', content: 'synthetic final' };
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: 'tool_calls' in delta ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const attribution = new WeakMap<AbortSignal, { conversationId: ConversationId; taskId: TaskId }>();
  async function charge(kind: 'model' | 'tools', id: string = randomUUID()) {
    await h.commit(async tx => {
      const b = await tx.doc(Budget);
      const prior = b.receipts.find(r => r.id === id);
      if (prior) { assert.equal(prior.kind, kind); return; }
      if (b.stopped || now >= b.deadline) throw new Error('deadline_exceeded');
      if (b[kind] >= (kind === 'model' ? maxModel : maxTools)) throw new Error('budget_exhausted');
      b[kind]++; b.receipts.push({ id, kind });
    }, context);
  }
  const models = createModels();
  const api = openAICompletionsApi();
  models.setProvider(createProvider({ id: 'synthetic', auth: { apiKey: { name: 'synthetic', resolve: async () => ({ auth: { apiKey: 'synthetic' } }) } },
    models: [{ id: 'offline', name: 'offline', api: 'openai-completions', provider: 'synthetic', baseUrl: `http://127.0.0.1:${address.port}/v1`, reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 256, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    api: { ...api, streamSimple(model, transcript, options) {
      assert.ok(options?.signal);
      const origin = attribution.get(options.signal);
      assert.ok(origin, 'beforeRequest Chord signal must identify the actual provider request');
      return api.streamSimple(model, transcript, { ...options, fetch: async (url, init) => {
        // A new identity per actual invocation, never native task/attempt ID as an idempotency key.
        assert.ok(origin.taskId); assert.ok(origin.conversationId);
        await charge('model');
        if (options.signal?.aborted) throw new Error('cancelled');
        return fetch(url, init);
      } });
    } },
  }));
  const tool = defineTool({ name: 'bounded_read', description: 'Synthetic read', parameters: Type.Object({}), replay: 'safe', callers: ['model'],
    async execute(_args, _api, ctx) {
      await charge('tools'); effects++;
      if (holdTool) { toolStarted?.(); await new Promise<void>(resolve => ctx.abortSignal!.addEventListener('abort', () => resolve(), { once: true })); }
      return { output: [{ type: 'text', text: 'synthetic tool' }] }; } });
  const extension = defineExtension({ name: 'preflight.dispatch', tools: [tool], hooks: [
    hook(GenerationTask, { beforeRequest: async (_request, api, ctx) => {
      assert.ok(ctx.abortSignal); requests++;
      attribution.set(ctx.abortSignal, { conversationId: api.conversationId, taskId: api.taskId });
      return undefined;
    } }),
    hook(CompactionTask, { beforeCompact: async () => { compactDeclined++; return { decline: true }; } }),
    hook(ToolTask, { beforeTool: async () => { toolHooks++; return undefined; } }),
  ] });
  const reopen = async () => {
    const registry = createRegistry(); registry.install(extension);
    return Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry, models, settings: { get stream() { return { maxRetries: clientRetries }; }, retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 }, compaction: { enabled: false, keepRecentTokens: 0 } }, onReport() {} }, context);
  };
  const configure = async (retries = 1) => {
    clientRetries = retries;
    const root = await h.root(context);
    await root.configure({ model: { provider: 'synthetic', modelId: 'offline' }, tools: [tool], extensions: [extension] }, context);
    return root;
  };
  h = await reopen();
  try {
    await h.commit(async tx => { (await tx.doc(Budget)).deadline = 100_000; }, context);
    let root = await configure();
    const first = await root.submit({ type: 'input', content: 'synthetic retry', requestId: randomUUID() }, context);
    assert.equal((await first.wait(context)).status, 'done');
    assert.equal(sends, 2); assert.equal(requests, 1); // one hook, two physical sends
    mode = 'native_retry'; root = await configure(0);
    const nativeRetry = await root.submit({ type: 'input', content: 'native retry', requestId: randomUUID() }, context);
    assert.equal((await nativeRetry.wait(context)).status, 'done');
    assert.equal(sends, 4); assert.equal(requests, 3);
    const compaction = await root.compact(undefined, context);
    await h.waitForTask(compaction, context);
    assert.equal(compactDeclined, 1); assert.equal(sends, 4);
    mode = 'hold';
    await root.submit({ type: 'input', content: 'interrupted synthetic', requestId: randomUUID() }, context);
    await heldStarted;
    assert.equal(sends, 5);
    await h.close(context);
    h = await reopen();
    assert.equal((await h.snapshot(Budget, context))!.model, 5);
    assert.equal(sends, 5); // open/configure/reads do not resume globally
    mode = 'retry'; root = await configure(0);
    assert.equal(sends, 5);
    h.resume(); await root.waitForIdle(context);
    assert.equal(sends, 6); assert.equal((await h.snapshot(Budget, context))!.model, 6);
    mode = 'tool';
    const withTool = await root.submit({ type: 'input', content: 'synthetic tool', requestId: randomUUID() }, context);
    await withTool.wait(context); assert.equal(effects, 1);
    await assert.rejects(charge('tools'), /budget_exhausted/);
    maxTools = 2; holdTool = true;
    const started = new Promise<void>(resolve => { toolStarted = resolve; });
    const hidden = await h.createConversation({ ownership: { kind: 'ownerless' } }, context);
    const hiddenId = hidden.id;
    await hidden.configure({ model: { provider: 'synthetic', modelId: 'offline' }, tools: [tool], extensions: [extension] }, context);
    await hidden.submit({ type: 'input', content: 'held safe tool', requestId: randomUUID() }, context);
    await started; assert.equal(effects, 2); assert.equal(toolHooks, 2);
    await h.close(context); h = await reopen(); holdTool = false;
    root = await configure(0);
    const restored = (await h.conversation(hiddenId, context))!;
    await restored.configure({ model: { provider: 'synthetic', modelId: 'offline' }, tools: [tool], extensions: [extension] }, context);
    assert.equal((await h.snapshot(Budget, context))!.tools, 2);
    h.resume(); await restored.waitForIdle(context);
    assert.equal(effects, 2); // recovered execute is denied by the durable tool cap
    assert.equal(toolHooks, 2); // beforeTool is NOT reentered on safe execute recovery
    // Exact reservation retries do not double charge, but another send must have a NEW ID.
    const receipt = (await h.snapshot(Budget, context))!.receipts[0]!;
    await charge('model', receipt.id);
    maxModel = (await h.snapshot(Budget, context))!.model;
    const before = sends;
    const denied = await root.submit({ type: 'input', content: 'denied synthetic', requestId: randomUUID() }, context);
    await denied.wait(context); assert.equal(sends, before);
    maxModel += 10; now = 100_000;
    const expired = await root.submit({ type: 'input', content: 'expired synthetic', requestId: randomUUID() }, context);
    await expired.wait(context); assert.equal(sends, before);
    await assert.rejects(charge('tools'), /deadline_exceeded/);
    await h.close(context); h = await reopen();
    assert.equal((await h.snapshot(Budget, context))!.deadline, 100_000);
    await assert.rejects(charge('model'), /deadline_exceeded/);
    assert.equal((await h.snapshot(Budget, context))!.model, maxModel - 10);
  } finally {
    await h.close(context); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
    await rm(directory, { recursive: true, force: true });
  }
});
