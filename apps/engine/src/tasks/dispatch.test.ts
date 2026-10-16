import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineExtension, defineTool, defineDoc, hook, GenerationTask, ToolTask } from '@earendil-works/pi-durable';
import type { ConversationId, TaskId } from '@earendil-works/pi-durable';
import { createModels, createProvider, Type } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createTaskLifecycleService } from './lifecycle.js';
import { TaskRecords } from './storage.js';

const ToolGrant = defineDoc<{ enabled: boolean }>({ kind: 'synthetic.b.tool.grant', version: 1, scope: 'session', initial: () => ({ enabled: true }) });
for (const mode of ['normal', 'revoke_first', 'revoke_recovery', 'nested_revoke'] as const) test(`actual dispatch ${mode}: physical retry and final exact-tool reservation, including safe recovery`, { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-b-dispatch-'));
  const input = { taskId: randomUUID(), conversationId: randomUUID(), requestId: randomUUID(), content: 'synthetic tool research' };
  let harness: Harness; let service: ReturnType<typeof createTaskLifecycleService>; let sends = 0; let executes = 0; let toolHooks = 0; let holding = mode === 'normal' || mode === 'revoke_recovery'; let allowedChecks = 0;
  let started: (() => void) | undefined; const toolStarted = new Promise<void>(r => { started = r; });
  const attribution = new WeakMap<AbortSignal, { conversationId: ConversationId; taskId: TaskId }>();
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const messages = JSON.parse(body).messages; sends++;
    assert.equal((await harness.snapshot(TaskRecords, input.taskId, context))!.value!.lifecycle.execution!.modelRequests, sends, 'the server observes only committed charges');
    if (sends === 1) { res.writeHead(503, { 'retry-after-ms': '1' }); res.end('synthetic retry'); return; }
    const hasTool = messages.some((m: { role: string }) => m.role === 'tool');
    const delta = hasTool ? { role: 'assistant', content: 'verified synthetic final' } : { role: 'assistant', tool_calls: [{ index: 0, id: 'read1', type: 'function', function: { name: mode === 'nested_revoke' ? 'bridge' : 'metered_read', arguments: '{}' } }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: hasTool ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const models = createModels(); const api = openAICompletionsApi();
  models.setProvider(createProvider({ id: 'synthetic', auth: { apiKey: { name: 'synthetic', resolve: async () => ({ auth: { apiKey: 'synthetic' } }) } }, models: [{ id: 'offline', name: 'offline', api: 'openai-completions', provider: 'synthetic', baseUrl: `http://127.0.0.1:${address.port}/v1`, reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 256, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }], api: { ...api,
    streamSimple(model, transcript, options) {
      assert.ok(options?.signal); const origin = attribution.get(options.signal); assert.ok(origin);
      return api.streamSimple(model, transcript, { ...options, fetch: async (url, init) => {
        await service.budget.reserve({ taskId: input.taskId, nativeConversationId: origin.conversationId, nativeTaskId: origin.taskId, dispatchId: randomUUID(), payloadHash: 'a'.repeat(64), kind: 'model_request', now: new Date().toISOString() });
        return fetch(url, { ...init, redirect: 'error' });
      } });
    },
  } }));
  const tool = defineTool({ name: 'metered_read', description: 'Synthetic read', parameters: Type.Object({}), replay: 'safe', callers: ['model', 'tools'],
    async execute(_args, native, ctx) {
      const c = await harness.commit(tx => service.budget.allowed(tx, native.conversationId, 'metered_read'), context); assert.ok(c); allowedChecks++;
      if (mode === 'revoke_first' || mode === 'nested_revoke' || mode === 'revoke_recovery' && executes === 1) {
        await harness.commit(async tx => { (await tx.doc(ToolGrant)).enabled = false; }, context);
      }
      await service.budget.reserve({ taskId: input.taskId, nativeConversationId: native.conversationId, nativeTaskId: native.taskId, dispatchId: randomUUID(), payloadHash: 'b'.repeat(64), kind: 'tool_call', now: new Date().toISOString() });
      executes++; started?.();
      if (holding) await new Promise<void>(r => ctx.abortSignal!.addEventListener('abort', () => r(), { once: true }));
      return { output: [{ type: 'text', text: 'synthetic read result' }] };
    },
  });
  const bridge = defineTool({ name: 'bridge', description: 'Synthetic nested caller', parameters: Type.Object({}), replay: 'safe', callers: ['model'], async execute(_args, native, ctx) {
    await service.budget.reserve({ taskId: input.taskId, nativeConversationId: native.conversationId, nativeTaskId: native.taskId, dispatchId: randomUUID(), payloadHash: 'c'.repeat(64), kind: 'tool_call', now: new Date().toISOString() });
    return native.executeTool('metered_read', {}, ctx);
  } });
  const tools = mode === 'nested_revoke' ? [tool, bridge] : [tool];
  const extension = defineExtension({ name: 'b.synthetic.dispatch', tools, hooks: [
    hook(GenerationTask, { beforeRequest: async (_request, native, ctx) => { assert.ok(ctx.abortSignal); attribution.set(ctx.abortSignal, { conversationId: native.conversationId, taskId: native.taskId }); return undefined; } }),
    hook(ToolTask, { beforeTool: async () => { toolHooks++; return undefined; } }),
  ] });
  async function open() {
    const registry = createRegistry(); registry.install(extension);
    harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry, models, settings: { stream: { maxRetries: 1 }, retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 }, compaction: { enabled: false, keepRecentTokens: 0 } }, onReport() {} }, context);
    service = createTaskLifecycleService({ harness, policy: { registered: async (_tx, id) => id === input.conversationId,
      configuration: async tx => { const enabled = (await tx.doc(ToolGrant)).enabled; const current = tools.filter(t => enabled || t.name !== 'metered_read'); return { agent: { model: { provider: 'synthetic', modelId: 'offline' }, tools: current, extensions: [extension], cwd: null }, ceiling: { tools: current.map(t => t.name), identities: [] } }; },
    }, authority: { async verifyAndBind() {} }, coordinate: async op => op() }, { admissionCeiling: async () => ({ tools: tools.map(t => t.name), identities: [] }) });
  }
  await open();
  try {
    await service!.reconcile(); await service!.admit({ ...input, budget: { modelRequests: 3, toolCalls: 2, durationMs: 600_000 }, retryOf: null }); await service!.start(input.taskId);
    if (mode === 'revoke_first' || mode === 'nested_revoke') {
      const view = await service!.observation({ taskId: input.taskId, conversationId: input.conversationId }); await view.conversation.waitForIdle(context);
      const denied = await service!.history.task({ taskId: input.taskId, conversationId: input.conversationId });
      assert.equal(allowedChecks, 1); assert.equal(executes, 0); assert.equal(sends, 2);
      assert.equal(denied!.task.status, 'needs_attention'); assert.equal(denied!.execution!.stopped, true); assert.equal(denied!.execution!.toolCalls, mode === 'nested_revoke' ? 1 : 0);
      service!.dispose(); await harness!.close(context); await open(); await service!.initialize();
      assert.equal((await harness!.snapshot(ToolGrant, context))!.enabled, false);
      assert.equal((await service!.history.task({ taskId: input.taskId, conversationId: input.conversationId }))!.execution!.stopped, true); return;
    }
    await toolStarted; assert.equal(sends, 2); assert.equal(executes, 1); assert.equal(toolHooks, 1);
    service!.dispose(); await harness!.close(context); holding = false;
    await open(); await service!.initialize();
    const saved = await service!.history.task({ taskId: input.taskId, conversationId: input.conversationId }); assert.equal(saved!.execution!.modelRequests, 2); assert.equal(saved!.execution!.toolCalls, 1);
    assert.equal(sends, 2); assert.equal(executes, 1);
    await service!.reconcile(); const observation = await service!.observation({ taskId: input.taskId, conversationId: input.conversationId }); await observation.conversation.waitForIdle(context);
    const done = await service!.history.task({ taskId: input.taskId, conversationId: input.conversationId });
    if (mode === 'revoke_recovery') {
      assert.equal(allowedChecks, 2); assert.equal(executes, 1); assert.equal(toolHooks, 1); assert.equal(sends, 2);
      assert.equal(done!.task.status, 'needs_attention'); assert.equal(done!.execution!.stopped, true); assert.equal(done!.execution!.toolCalls, 1);
      service!.dispose(); await harness!.close(context); await open(); await service!.initialize();
      assert.equal((await service!.history.task({ taskId: input.taskId, conversationId: input.conversationId }))!.execution!.toolCalls, 1); return;
    }
    assert.equal(done!.task.status, 'completed'); assert.equal(done!.execution!.modelRequests, 3); assert.equal(done!.execution!.toolCalls, 2);
    assert.equal(executes, 2); assert.equal(toolHooks, 1, 'safe replay bypasses beforeTool but not actual execute reservation');
    assert.equal((await service!.history.result(input.taskId))!.answer, 'verified synthetic final');
  } finally {
    service!.dispose(); await harness!.close(context); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(directory, { recursive: true, force: true });
  }
});
