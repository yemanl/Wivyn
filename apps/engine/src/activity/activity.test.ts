import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Type } from '@earendil-works/pi-ai';
import { createRegistry, defineExtension, defineTool, Harness, type Conversation } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { providerFromEnvironment } from '../provider.js';
import { ACTIVITY_LIMITS, parseActivityEvent, type ActivityEvent } from '../../../../packages/contracts/src/activity.js';
import { projectActivity, publicText, type ProjectionSource } from './projection.js';
import { ActivityBuffer, attachActivity } from './stream.js';

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) { if (await check()) return; await pause(10); }
  assert.fail('Timed out waiting for native activity');
}
const chunk = (delta: unknown, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-activity-'));
  let mode: 'stream' | 'tool' | 'answer' | 'fail' = 'stream';
  let held: ServerResponse | undefined;
  let calls = 0;
  let releaseTool: (() => void) | undefined;
  const server = createServer(async (request, response) => {
    calls++;
    let body = ''; for await (const part of request) body += part;
    const input = JSON.parse(body);
    if (mode === 'fail') { response.writeHead(401); response.end('{"error":{"message":"PRIVATE_DIAGNOSTIC"}}'); return; }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (mode === 'tool' && !input.messages.some((message: { role: string }) => message.role === 'tool')) {
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'PRIVATE_CALL_ID', type: 'function', function: { name: 'read_text_file', arguments: '{"path":"/private/PRIVATE_ARGS"}' } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else if (mode === 'stream') {
      held = response;
      response.write(chunk({ role: 'assistant', reasoning_content: 'PRIVATE_REASONING', content: 'Real provisional text.' }));
    } else response.end(chunk({ role: 'assistant', content: 'Actual committed answer.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'PRIVATE_CREDENTIAL', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
  const registry = createRegistry();
  registry.install(defineExtension({ name: 'test.activity', tools: [defineTool({ name: 'read_text_file', description: 'Offline held read', parameters: Type.Object({ path: Type.String() }), replay: 'safe', callers: ['model'],
    execute: async (_args, api, ctx) => {
      api.output('PRIVATE_TOOL_OUTPUT'); await api.details({ secret: 'PRIVATE_DETAILS' }, ctx);
      await new Promise<void>((resolve, reject) => {
        releaseTool = resolve;
        ctx.abortSignal?.addEventListener('abort', () => reject(new Error('PRIVATE_CANCEL_DIAGNOSTIC')), { once: true });
      });
      return { output: [{ type: 'text', text: 'PRIVATE_TOOL_RESULT' }] };
    } })] }));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'activity.sqlite')), { models: provider.models, registry, settings: { progress: { partialIntervalMs: 1, outputIntervalMs: 1 }, retry: { enabled: false } }, onReport: () => {} }, context);
  let harness = await open();
  const root = await harness.root(context); await root.configure({ model: provider.model! }, context);
  const sources = new Map<number, { source: ProjectionSource; ids: string[] }>();
  function source(conversation: Conversation, publicId = randomUUID()) {
    const ids: string[] = [];
    const result = { source: { conversation, conversationId: publicId, recentRequestIds: async () => ids, secrets: ['PRIVATE_CREDENTIAL'] } satisfies ProjectionSource, ids };
    sources.set(conversation.id, result); return result;
  }
  const a = source(root);
  const submit = async (item = a, message = 'Synthetic activity fixture.') => {
    const requestId = randomUUID(); item.ids.push(requestId);
    return item.source.conversation.submit({ type: 'input', content: message, requestId }, context);
  };
  return { directory, provider, root, a, source, submit, harness: () => harness, mode: (value: typeof mode) => { mode = value; }, calls: () => calls,
    finish: () => { assert.ok(held); held.end(chunk({ content: ' Final.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n'); held = undefined; },
    releaseTool: () => { assert.ok(releaseTool); releaseTool(); },
    reopen: async () => { await harness.close(context); harness = await open(); const root = await harness.root(context); a.source.conversation = root; return root; },
    close: async () => { await harness.close(context); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); } };
}
function observe(stream: Awaited<ReturnType<typeof attachActivity>>) {
  const events: ActivityEvent[] = [];
  const done = (async () => { for (;;) { const event = await stream.next(); if (!event) break; events.push(parseActivityEvent(event)); } })();
  return { events, done, last: () => events.at(-1), projections: () => events.flatMap(event => event.kind === 'resync_required' ? [] : [event.projection]) };
}

test('real throttled partial -> final native submission commitment; viewState parity and reconnect', { timeout: 20_000 }, async () => {
  const f = await fixture(); let stream = await attachActivity(f.a.source, context); let observer = observe(stream);
  try {
    await f.submit();
    await until(() => observer.projections().some(p => p.provisional?.text === 'Real provisional text.'));
    const latest = observer.projections().at(-1)!;
    assert.equal(latest.requests[0]?.status, 'pending');
    assert.equal(latest.status, 'running');
    const state = await f.root.viewState(context);
    try { assert.match(JSON.stringify(state.value), /PRIVATE_REASONING/); assert.deepEqual(await projectActivity(f.a.source, state.value, context), latest); } finally { state.dispose(); }
    assert.doesNotMatch(JSON.stringify(observer.events), /PRIVATE_/);
    await stream.close(); await observer.done;
    f.finish(); await f.root.waitForIdle(context);
    stream = await attachActivity(f.a.source, context); observer = observe(stream);
    await until(() => observer.events.length > 0);
    const final = observer.projections()[0]!;
    assert.equal(final.provisional, null);
    assert.equal(final.status, 'idle');
    assert.deepEqual(final.requests[0], { requestId: f.a.ids[0], status: 'committed', answer: { text: 'Real provisional text. Final.', truncated: false } });
    assert.equal(observer.events[0]?.seq, 1);
    assert.equal(observer.events[0]?.kind, 'snapshot');
  } finally { await stream.close(); await observer.done; await f.close(); }
});

test('real ToolTask running/completion records, private fields stripped, independent conversation progresses', { timeout: 20_000 }, async () => {
  const f = await fixture(); f.mode('tool');
  const stream = await attachActivity(f.a.source, context); const observer = observe(stream);
  let other: Awaited<ReturnType<typeof attachActivity>> | undefined;
  try {
    await f.submit();
    await until(() => observer.projections().some(p => p.tools.some(tool => tool.status === 'running')));
    const b = f.source(await f.harness().createConversation({ ownership: { kind: 'ownerless' }, agent: { model: f.provider.model! } }, context));
    other = await attachActivity(b.source, context); const bObserver = observe(other);
    f.mode('answer'); await f.submit(b, 'Independent synthetic B input.');
    await until(() => bObserver.projections().some(p => p.requests[0]?.status === 'committed'));
    assert.equal(observer.projections().at(-1)?.requests[0]?.status, 'pending');
    assert.ok(bObserver.events.every(event => event.conversationId === b.source.conversationId));
    assert.equal(bObserver.projections().at(-1)?.tools.length, 0);
    f.releaseTool(); await f.root.waitForIdle(context);
    await until(() => observer.projections().some(p => p.requests[0]?.status === 'committed'));
    const last = observer.projections().at(-1)!;
    assert.ok(last.tools.some(tool => tool.name === 'read_text_file' && tool.status === 'completed'));
    assert.equal(last.provisional, null);
    assert.doesNotMatch(JSON.stringify(observer.events), /PRIVATE_|arguments|diagnostic|details|system/);
    const native = await f.root.commit(tx => tx.scanTasks({ conversationId: f.root.id, kind: 'pi.tool' }, 10), context);
    assert.equal(native.items[0]?.state.status, 'terminal');
    const task = native.items[0]!;
    assert.ok(task.state.status === 'terminal' && task.state.outcome.status === 'completed');
    await other.close(); await bObserver.done;
  } finally { await other?.close(); await stream.close(); await observer.done; await f.close(); }
});

test('SQLite restart snapshot keeps partial provisional without starting scheduling; recovery commits real answer', { timeout: 20_000 }, async () => {
  const f = await fixture();
  let stream = await attachActivity(f.a.source, context); let observer = observe(stream);
  try {
    await f.submit(); await until(() => observer.projections().some(p => p.provisional !== null));
    const oldStream = stream.streamId;
    await stream.close(); await observer.done;
    const root = await f.reopen();
    stream = await attachActivity(f.a.source, context); observer = observe(stream);
    await until(() => observer.events.length > 0);
    assert.notEqual(stream.streamId, oldStream);
    assert.equal(observer.projections()[0]?.requests[0]?.status, 'pending');
    assert.equal(observer.projections()[0]?.provisional?.text, 'Real provisional text.');
    assert.equal(f.calls(), 1);
    f.mode('answer'); f.harness().resume(); await root.waitForIdle(context);
    await until(() => observer.projections().some(p => p.requests[0]?.status === 'committed'));
    assert.equal(f.calls(), 2);
    assert.deepEqual(observer.projections().at(-1)?.requests[0], { requestId: f.a.ids[0], status: 'committed', answer: { text: 'Actual committed answer.', truncated: false } });
  } finally { await stream.close(); await observer.done; await f.close(); }
});

test('provider failure and cancellation are fixed terminal state; no provider diagnostics', { timeout: 20_000 }, async () => {
  const f = await fixture(); f.mode('fail');
  const stream = await attachActivity(f.a.source, context); const observer = observe(stream);
  try {
    await f.submit(); await until(() => observer.projections().some(p => p.status === 'failed'));
    assert.equal(observer.projections().at(-1)?.requests[0]?.status, 'failed');
    f.mode('stream'); await f.submit(); await until(() => observer.projections().at(-1)?.provisional !== null);
    await f.root.abort(context); await until(() => observer.projections().some(p => p.status === 'cancelled'));
    assert.equal(observer.projections().at(-1)?.provisional, null);
    assert.doesNotMatch(JSON.stringify(observer.events), /PRIVATE_/);
  } finally { await stream.close(); await observer.done; await f.close(); }
});

test('buffer is bounded, overflow explicitly requires resync, waiting reader closes cleanly', async () => {
  const buffer = new ActivityBuffer();
  const base = { schemaVersion: 1 as const, conversationId: randomUUID(), streamId: randomUUID(), snapshotGeneration: randomUUID() };
  const event = (seq: number): ActivityEvent => ({ ...base, seq, kind: 'resync_required', reason: 'unavailable' });
  for (let i = 1; i <= ACTIVITY_LIMITS.bufferedEvents; i++) assert.equal(buffer.push(event(i), () => event(99)), true);
  assert.equal(buffer.push(event(9), () => ({ ...event(10), kind: 'resync_required', reason: 'overflow' })), false);
  assert.equal((await buffer.next())?.seq, 10);
  assert.equal(await buffer.next(), null);
  const waiting = new ActivityBuffer(); const next = waiting.next();
  await assert.rejects(waiting.next(), /already has a reader/); waiting.close(); assert.equal(await next, null);
});

test('text privacy bounds include known credentials, partial echoes, URLs, paths and control characters', () => {
  assert.deepEqual(publicText('Visible 中文'), { text: 'Visible 中文', truncated: false });
  const safe = publicText('password=hidden Bearer abc sk-123 https://host/private /Users/person/key C:\\private\\file PRIVATE_CREDENTIAL\u202e', ['PRIVATE_CREDENTIAL']);
  assert.doesNotMatch(safe.text, /hidden|abc|sk-123|host|Users|person|C:|PRIVATE_CREDENTIAL|\u202e/);
  assert.equal(publicText('Visible PRIVATE_CRED', ['PRIVATE_CREDENTIAL']).text, 'Visible [redacted]');
  assert.equal(publicText('x'.repeat(9000)).text.length, ACTIVITY_LIMITS.text);
  assert.equal(publicText('x'.repeat(9000)).truncated, true);
});

test('actual subscriber overflow seals attachment; a fresh snapshot recovers', { timeout: 20_000 }, async () => {
  const f = await fixture();
  let projections = 0;
  const source = { ...f.a.source, recentRequestIds: async () => { projections++; return []; } };
  const stream = await attachActivity(source, context);
  try {
    for (let i = 0; i < 14; i++) await f.root.commit(tx => tx.appendEntry(f.root.id, { kind: 'test.activity', data: i }), context);
    await until(() => projections >= 9);
    const event = await stream.next();
    assert.equal(event?.kind, 'resync_required');
    assert.ok(event?.kind === 'resync_required' && event.reason === 'overflow');
    assert.equal(await stream.next(), null);
    const recovered = await attachActivity(source, context);
    try { assert.equal((await recovered.next())?.kind, 'snapshot'); assert.notEqual(recovered.streamId, stream.streamId); } finally { await recovered.close(); }
  } finally { await stream.close(); await f.close(); }
});

test('real upstream 100-frame coalescing becomes explicit resync, not synthetic tool events', { timeout: 20_000 }, async () => {
  const f = await fixture();
  let calls = 0; let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const source = { ...f.a.source, recentRequestIds: async () => { if (++calls === 2) await gate; return []; } };
  const stream = await attachActivity(source, context); const observer = observe(stream);
  try {
    await f.root.commit(tx => tx.appendEntry(f.root.id, { kind: 'test.activity', data: 0 }), context);
    await until(() => calls === 2);
    for (let i = 0; i < 110; i++) await f.root.commit(tx => tx.appendEntry(f.root.id, { kind: 'test.activity', data: i }), context);
    release();
    await until(() => observer.events.some(event => event.kind === 'resync_required'));
    const event = observer.events.at(-1);
    assert.ok(event?.kind === 'resync_required' && event.reason === 'upstream_replaced');
    assert.ok(observer.events.length < 110);
  } finally { release(); await stream.close(); await observer.done; await f.close(); }
});

test('committed answer survives active-context reset and SQLite reopen', { timeout: 20_000 }, async () => {
  const f = await fixture(); f.mode('answer');
  try {
    await f.submit(); await f.root.waitForIdle(context);
    await f.root.reset(undefined, context);
    await f.reopen();
    const stream = await attachActivity(f.a.source, context);
    try {
      const event = await stream.next();
      assert.ok(event?.kind === 'snapshot');
      assert.equal(event.projection.requests[0]?.status, 'committed');
      assert.equal(f.calls(), 1);
    } finally { await stream.close(); }
  } finally { await f.close(); }
});

test('bounded request window uses recent real submissions and flags omitted history', { timeout: 20_000 }, async () => {
  const f = await fixture(); f.mode('answer');
  try {
    for (let i = 0; i < ACTIVITY_LIMITS.requests + 2; i++) { await f.submit(); await f.root.waitForIdle(context); }
    const stream = await attachActivity(f.a.source, context);
    try {
      const event = await stream.next(); assert.ok(event?.kind === 'snapshot');
      assert.equal(event.projection.requests.length, ACTIVITY_LIMITS.requests);
      assert.equal(event.projection.requests[0]?.requestId, f.a.ids[2]);
      assert.ok(event.projection.requests.every(item => item.status === 'committed'));
      assert.equal(event.projection.windowed, true);
    } finally { await stream.close(); }
  } finally { await f.close(); }
});

test('runtime close and projector failure signal safe resync; failed attach releases observer', { timeout: 20_000 }, async () => {
  const f = await fixture();
  const stream = await attachActivity(f.a.source, context);
  try {
    await assert.rejects(attachActivity({ ...f.a.source, recentRequestIds: async () => { throw new Error('PRIVATE_INITIAL_ERROR'); } }, context), error => error instanceof Error && error.message === 'Activity unavailable');
    let calls = 0;
    const broken = await attachActivity({ ...f.a.source, recentRequestIds: async () => { if (++calls > 1) throw new Error('PRIVATE_UPDATE_ERROR'); return []; } }, context);
    try {
      await broken.next();
      await f.root.commit(tx => tx.appendEntry(f.root.id, { kind: 'test.activity', data: 1 }), context);
      const event = await broken.next(); assert.ok(event?.kind === 'resync_required' && event.reason === 'unavailable');
      assert.doesNotMatch(JSON.stringify(event), /PRIVATE_/);
      assert.equal(await broken.next(), null);
    } finally { await broken.close(); }
    const observer = observe(stream);
    await f.harness().close(context);
    await until(() => observer.events.some(event => event.kind === 'resync_required'));
    assert.doesNotMatch(JSON.stringify(observer.events), /PRIVATE_/);
    await stream.close(); await observer.done;
  } finally { await stream.close(); await f.close(); }
});

test('projection adversarial fields: unknown names, missing tool results and nested diagnostics stay bounded/private', async () => {
  const f = await fixture(); const state = await f.root.viewState(context);
  try {
    const view = { ...state.value, docs: { ...state.value.docs, 'pi.live': { run: { taskId: 1, inputs: [] }, tools: Array.from({ length: 40 }, (_, index) => ({ taskId: index + 2, callId: `PRIVATE_CALL_${index}`, name: '/private/PRIVATE_NAME', status: 'done', output: 'PRIVATE_OUTPUT', details: { key: 'PRIVATE_DETAILS' } })),
      nestedTools: [{ parentCallId: 'PRIVATE_PARENT', parentTaskId: 1, taskId: 100, callId: 'PRIVATE_CHILD', name: 'memory_read', arguments: { password: 'PRIVATE_ARGS' }, status: 'done', summary: { isError: true, error: 'PRIVATE_ERROR' } }] } } };
    const result = await projectActivity(f.a.source, view, context);
    assert.equal(result.tools.length, ACTIVITY_LIMITS.tools);
    assert.equal(result.windowed, true);
    assert.ok(result.tools.some(tool => tool.name === 'tool' && tool.status === 'unavailable'));
    assert.ok(result.tools.some(tool => tool.name === 'memory_read' && tool.status === 'failed'));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|arguments|details|output/);
    await assert.rejects(projectActivity({ ...f.a.source, conversation: { ...f.root, id: 999 as typeof f.root.id } }, state.value, context), /conversation mismatch/);
  } finally { state.dispose(); await f.close(); }
});
