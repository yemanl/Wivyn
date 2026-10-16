import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { Tx } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BackgroundTasksDoc, createBackgroundTaskService, hasBackgroundTaskHistory } from '../tasks/service.js';
import { providerFromEnvironment } from '../provider.js';

const Manifest = defineDoc<{ migrated: boolean; active: string[]; count: number; pages: number; privateHistory: boolean }>({ kind: 'preflight.task.manifest', scope: 'session', version: 1, initial: () => ({ migrated: false, active: [], count: 0, pages: 0, privateHistory: false }) });
type Legacy = NonNullable<Awaited<ReturnType<typeof legacy>>>['tasks'][number];
const legacy = (h: Harness) => h.snapshot(BackgroundTasksDoc, context);
const Records = defineDocFamily<{ row: Legacy | null }, null>({ kind: 'preflight.task.record', scope: 'session', version: 1, family: true, initial: () => ({ row: null }) });
const ConversationFamily = defineDocFamily<{ value: string }, string>({ kind: 'preflight.conversation.family', scope: 'conversation', history: 'latest', fork: 'initial', version: 1, family: true, initial: value => ({ value }) });
const Identity = defineDocFamily<{ taskId: string | null }, null>({ kind: 'preflight.task.identity', scope: 'session', version: 1, family: true, initial: () => ({ taskId: null }) });
const Pages = defineDocFamily<{ ids: string[] }, null>({ kind: 'preflight.task.page', scope: 'session', version: 1, family: true, initial: () => ({ ids: [] }) });
const active = (r: Legacy) => ['queued', 'running', 'needs_attention'].includes(r.status);
const keys = (r: Legacy) => [`task/${r.taskId}`, `request/${r.conversationId}/${r.requestId}`, `native/${r.nativeId}`];
async function append(tx: Tx, row: Legacy) {
  const m = await tx.doc(Manifest);
  for (const key of keys(row)) {
    const i = await tx.doc(Identity, key, null);
    if (i.taskId && i.taskId !== row.taskId) throw new Error('conflict');
    i.taskId = row.taskId;
  }
  const record = await tx.doc(Records, row.taskId, null);
  if (record.row) { if (!isDeepStrictEqual(record.row, row)) throw new Error('conflict'); return; }
  if (active(row)) { assert.ok(m.active.length < 4); m.active.push(row.taskId); }
  record.row = JSON.parse(JSON.stringify(row)) as Legacy;
  const page = Math.floor(m.count / 16);
  (await tx.doc(Pages, String(page), null)).ids.push(row.taskId);
  m.count++; m.pages = page + 1; m.privateHistory = true;
}
async function migrate(h: Harness, interrupted = false) {
  const old = await legacy(h);
  if (!old) return; // empty read must not create a marker
  await h.commit(async tx => {
    const m = await tx.doc(Manifest);
    if (m.migrated) return;
    const current = await tx.doc(BackgroundTasksDoc);
    for (const row of current.tasks) await append(tx, JSON.parse(JSON.stringify(row)) as Legacy);
    m.privateHistory = true; m.migrated = true;
    if (interrupted) throw new Error('synthetic interrupted commit');
  }, context);
}

test('native SQLite: genuine v1 migration rollback/repeat/reopen, fixed pages, identity and >100 admissions', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-stage0-storage-'));
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain synthetic request */ }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Committed synthetic answer' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  const reopen = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry: createRegistry(), models: provider.models, onReport() {} }, context);
  let h = await reopen();
  try {
    await migrate(h); assert.equal(await h.snapshot(Manifest, context), undefined);
    assert.equal(await hasBackgroundTaskHistory(h), false);
    const root = await h.root(context); const origin = randomUUID();
    const sibling = await h.createConversation({ ownership: { kind: 'ownerless' } }, context);
    await h.commit(async tx => {
      (await tx.doc(ConversationFamily, root.id, 'same-key', 'root')).value = 'root-only';
      await tx.doc(ConversationFamily, sibling.id, 'same-key', 'sibling-only');
    }, context);
    assert.equal((await h.snapshot(ConversationFamily, sibling.id, 'same-key', context))!.value, 'sibling-only');
    let ready = true;
    const service = createBackgroundTaskService({ harness: h, registered: async (_tx, id) => id === origin,
      configuration: async () => ready ? { agent: { model: provider.model!, tools: [], extensions: [], cwd: null }, permissions: ['workspace:synthetic-ceiling'] } : null });
    await service.reconcile();
    for (let i = 0; i < 60; i++) {
      const input = { taskId: randomUUID(), conversationId: origin, requestId: randomUUID(), content: `synthetic ${i}` };
      await service.create(input);
      const row = (await legacy(h))!.tasks.find(r => r.taskId === input.taskId)!;
      const handle = (await h.conversation(row.nativeId as typeof root.id, context))!;
      await handle.waitForIdle(context);
      assert.equal((await service.get({ taskId: input.taskId, conversationId: origin })).status, 'completed');
    }
    ready = false;
    for (let i = 0; i < 4; i++) {
      const input = { taskId: randomUUID(), conversationId: origin, requestId: randomUUID(), content: `pending ${i}` };
      await service.create(input);
      if (i > 0) await service.cancel({ taskId: input.taskId, conversationId: origin });
    }
    await h.commit(async tx => {
      const rows = (await tx.doc(BackgroundTasksDoc)).tasks;
      rows[63]!.status = 'needs_attention'; rows[63]!.reason = 'uncertain_effect';
    }, context);
    const old = (await legacy(h))!;
    assert.equal(old.tasks.length, 64);
    await assert.rejects(migrate(h, true), /interrupted/);
    assert.equal(await h.snapshot(Manifest, context), undefined);
    assert.equal(await h.snapshot(Records, old.tasks[0]!.taskId, context), undefined);
    await migrate(h); await migrate(h);
    await h.close(context); h = await reopen();
    await migrate(h);
    assert.equal((await h.snapshot(ConversationFamily, root.id, 'same-key', context))!.value, 'root-only');
    assert.equal((await h.snapshot(Manifest, context))!.active.length, 2);
    for (const row of old.tasks) {
      assert.deepEqual((await h.snapshot(Records, row.taskId, context))!.row, row);
      for (const key of keys(row)) assert.equal((await h.snapshot(Identity, key, context))!.taskId, row.taskId);
    }
    // New storage seam exercises native submission/answer; no production B migrator is installed.
    for (let i = 64; i < 106; i++) {
      const handle = await h.createConversation({ ownership: { kind: 'ownerless' } }, context);
      await handle.configure({ model: provider.model!, tools: [], extensions: [], cwd: null }, context);
      const requestId = randomUUID();
      const submission = await handle.submit({ type: 'input', requestId, content: `synthetic ${i}` }, context);
      assert.equal((await submission.wait(context)).status, 'done');
      const row: Legacy = { ...old.tasks[0]!, taskId: randomUUID(), requestId, content: `synthetic ${i}`, nativeId: handle.id, answer: 'Committed synthetic answer' };
      await h.commit(tx => append(tx, row), context);
    }
    const first = old.tasks[0]!;
    await h.commit(tx => append(tx, first), context); // same request consumes no slot/page
    await assert.rejects(h.commit(tx => append(tx, { ...first, taskId: randomUUID() }), context), /conflict/);
    await assert.rejects(h.commit(tx => append(tx, { ...first, content: 'changed payload' }), context), /conflict/);
    const m = (await h.snapshot(Manifest, context))!;
    assert.equal(m.count, 106); assert.equal(m.active.length, 2);
    const ids: string[] = [];
    for (let p = 0; p < m.pages; p++) {
      const page = (await h.snapshot(Pages, String(p), context))!;
      assert.ok(page.ids.length <= 16); ids.push(...page.ids);
    }
    assert.equal(new Set(ids).size, 106);
    assert.equal(await hasBackgroundTaskHistory(h), true);
    assert.deepEqual(await legacy(h), old); // native bindings/answers/ceiling/attention kept unchanged
  } finally {
    await h.close(context); server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r())); await rm(directory, { recursive: true, force: true });
  }
});
