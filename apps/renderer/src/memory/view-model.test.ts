import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryModel, filterRecords, initialState, validateFields } from './view-model';
import { record, TestClient } from './test-client';
import type { Fields } from './view-model';
const uuid = '00000000-0000-4000-8000-000000000002';
const fields: Fields = { text: ' 使用中文 ', category: 'decision', scopeKind: 'project', projectKey: ' Wivyn ' };
const setup = (client = new TestClient(), conversationId?: string) => ({ client, model: new MemoryModel(client, () => uuid, conversationId) });

test('validation counts Unicode code points and validates text and project label', () => {
  assert.equal(validateFields({ ...fields, text: '😀'.repeat(1200), projectKey: '😀'.repeat(80) }), '');
  for (const value of ['', '  ', '😀'.repeat(1201)]) assert.match(validateFields({ ...fields, text: value }), /1–1,200/);
  for (const value of ['', ' ', '😀'.repeat(81)]) assert.match(validateFields({ ...fields, projectKey: value }), /1–80/);
  assert.equal(validateFields({ ...fields, scopeKind: 'global', projectKey: '' }), '');
});

test('pure filtering supports Chinese, normalized fullwidth text, category and exact project labels', () => {
  const records = [record(), record({ id: uuid, text: 'Use ＡＢＣ 中文', category: 'decision', scope: { kind: 'project', projectKey: 'Wivyn' } })];
  const filters = { ...initialState().filters, query: 'abc 中文', category: 'decision' as const, scopeKind: 'project' as const, projectKey: ' Wivyn ' };
  assert.deepEqual(filterRecords(records, filters).map(item => item.id), [uuid]);
  assert.equal(filterRecords(records, { ...filters, projectKey: 'other' }).length, 0);
  assert.equal(filterRecords(records, { ...initialState().filters, query: '中文' }).length, 2);
});

test('list/search pass explicit category/scope and bounds; invalid filters never call client', async () => {
  const { client, model } = setup(new TestClient([record()]));
  await model.reload();
  assert.equal(model.getSnapshot().records.length, 1);
  model.setFilters({ query: ' 中文 ', category: 'decision', scopeKind: 'project', projectKey: ' Wivyn ' });
  await model.reload();
  assert.deepEqual(client.calls.find(call => call.method === 'search')?.input, { query: '中文', category: 'decision', scope: { kind: 'project', projectKey: 'Wivyn' }, limit: 10 });
  const count = client.calls.length;
  model.setFilters({ ...initialState().filters, query: '😀'.repeat(201) });
  await model.reload();
  assert.equal(client.calls.length, count);
  assert.match(model.getSnapshot().error, /200/);
});

test('manual create normalizes fields, only binds supplied trusted provenance, and notifies subscribers', async () => {
  for (const conversationId of [undefined, uuid]) {
    const { model, client } = setup(undefined, conversationId);
    let notifications = 0;
    const unsubscribe = model.subscribe(() => notifications++);
    model.create(); model.change(fields);
    await model.save();
    assert.deepEqual(client.records[0]?.source, conversationId ? { kind: 'manual', conversationId } : { kind: 'manual' });
    assert.equal(client.records[0]?.text, '使用中文');
    assert.deepEqual(client.records[0]?.scope, { kind: 'project', projectKey: 'Wivyn' });
    assert.equal(model.getSnapshot().editor, null);
    assert.match(model.getSnapshot().status, /saved/);
    assert.ok(notifications > 0);
    unsubscribe();
  }
});

test('invalid drafts remain editable and do not write', async () => {
  const { model, client } = setup(); model.create();
  await model.save();
  assert.match(model.getSnapshot().error, /1–1,200/);
  assert.equal(client.calls.length, 0);
  assert.ok(model.getSnapshot().editor);
});

test('uncertain create locks exact UUID/payload across retry and suppresses raw errors', async () => {
  let allocations = 0;
  const client = new TestClient();
  const model = new MemoryModel(client, () => { allocations++; return uuid; });
  client.failWrite = 'before'; client.failRead = true;
  model.create(); model.change(fields); await model.save();
  const pending = structuredClone(model.getSnapshot().pending);
  model.change({ ...fields, text: 'replacement' }); model.cancel(); model.create();
  assert.deepEqual(model.getSnapshot().pending, pending);
  assert.equal(model.getSnapshot().editor?.fields.text, fields.text);
  assert.doesNotMatch(model.getSnapshot().error, /PRIVATE/);
  assert.doesNotMatch(model.getSnapshot().status, /saved/);
  client.failRead = false;
  await model.reconcile();
  assert.ok(model.getSnapshot().pending, 'an absent read does not prove a timed-out create will never commit');
  client.failWrite = null;
  await model.retry();
  assert.equal(allocations, 1);
  assert.deepEqual(client.calls.filter(call => call.method === 'create').map(call => call.input), [pending?.input, pending?.input]);
  assert.equal(client.records.length, 1);
});

test('lost create reply with unavailable reads converges on same ID after commit', async () => {
  const { model, client } = setup();
  client.failWrite = 'after'; client.failRead = true;
  model.create(); model.change(fields); await model.save();
  assert.equal(client.records.length, 1); assert.ok(model.getSnapshot().pending);
  client.failRead = false; client.failWrite = null;
  await model.retry();
  assert.equal(client.records.length, 1);
  assert.equal(model.getSnapshot().pending, null);
});

test('lost create/update replies reconcile only observed matching records', async () => {
  const { model, client } = setup(); client.failWrite = 'after';
  model.create(); model.change(fields); await model.save();
  assert.match(model.getSnapshot().status, /stored memory matches/);
  const existing = client.records[0]!;
  model.edit(existing); model.change({ ...fields, text: 'Updated' }); await model.save();
  assert.equal(client.records[0]?.revision, 2);
  assert.equal(model.getSnapshot().editor, null);
  assert.match(model.getSnapshot().status, /stored memory matches/);
});

test('concurrent edit refreshes record, retains draft, and requires explicit latest-version review', async () => {
  const original = record({ source: { kind: 'manual', conversationId: uuid } });
  const { model, client } = setup(new TestClient([original]));
  await model.reload(); model.edit(original); model.change(fields);
  client.records[0] = { ...original, text: 'Concurrent change', revision: 2 };
  await model.save();
  assert.ok(model.getSnapshot().conflict);
  assert.equal(model.getSnapshot().editor?.fields.text, fields.text);
  assert.equal(model.getSnapshot().records[0]?.text, 'Concurrent change');
  const writes = client.calls.filter(call => call.method === 'update').length;
  await model.save(); assert.equal(client.calls.filter(call => call.method === 'update').length, writes);
  model.loadLatest();
  assert.equal(model.getSnapshot().editor?.fields.text, 'Concurrent change');
  model.change({ ...fields, text: 'Reviewed update' }); await model.save();
  const last = client.calls.filter(call => call.method === 'update').at(-1)?.input;
  assert.deepEqual(last, { id: original.id, expectedRevision: 2, patch: { text: 'Reviewed update', category: 'decision', scope: { kind: 'project', projectKey: 'Wivyn' } } });
  assert.deepEqual(client.records[0]?.source, original.source);
});

test('missing update keeps draft and never recreates a deleted memory', async () => {
  const { model, client } = setup(new TestClient([record()]));
  model.edit(record()); model.change(fields); client.records = [];
  await model.save(); model.loadLatest();
  assert.match(model.getSnapshot().error, /no longer active/);
  assert.equal(model.getSnapshot().editor?.fields.text, fields.text);
  assert.equal(client.records.length, 0);
  model.cancel(); assert.equal(model.getSnapshot().editor, null);
});

test('create collision checks source as well as content and never silently overwrites', async () => {
  const { model, client } = setup(new TestClient([record({ id: uuid, text: '使用中文', category: 'decision', scope: { kind: 'project', projectKey: 'Wivyn' }, source: { kind: 'manual', conversationId: uuid } })]));
  model.create(); model.change(fields); await model.save();
  assert.ok(model.getSnapshot().conflict);
  assert.ok(model.getSnapshot().editor);
  assert.equal(client.records.length, 1);
});

test('delete is confirmation-only, removes search/list entry, and absent removal is successful', async () => {
  for (const missing of [false, true]) {
    const { model, client } = setup(new TestClient([record()]));
    await model.reload(); model.requestDelete(record());
    assert.equal(client.calls.filter(call => call.method === 'remove').length, 0);
    model.cancel(); assert.equal(model.getSnapshot().deleting, null);
    model.requestDelete(record()); if (missing) client.records = [];
    await model.confirmDelete();
    assert.equal(model.getSnapshot().records.length, 0);
    await model.reload(); assert.equal(model.getSnapshot().records.length, 0);
    assert.deepEqual(client.calls.find(call => call.method === 'remove')?.input, { id: record().id, expectedRevision: 1 });
  }
});

test('stale delete conflicts; review latest revision before deleting', async () => {
  const { model, client } = setup(new TestClient([record()]));
  model.requestDelete(record()); client.records[0] = record({ text: 'Changed', revision: 2 });
  await model.confirmDelete();
  assert.ok(model.getSnapshot().conflict); assert.equal(client.records.length, 1);
  model.loadLatest(); assert.equal(model.getSnapshot().deleting?.revision, 2);
  await model.confirmDelete(); assert.equal(client.records.length, 0);
});

test('lost delete reply reconciles absence without claiming secure erasure', async () => {
  const { model, client } = setup(new TestClient([record()])); client.failWrite = 'after';
  await model.reload(); model.requestDelete(record()); await model.confirmDelete();
  assert.equal(model.getSnapshot().records.length, 0);
  assert.equal(model.getSnapshot().pending, null);
  assert.match(model.getSnapshot().status, /absent from active/);
});

test('failed update preserves draft and revision for retry; reload failures retain marked-stale results', async () => {
  const { model, client } = setup(new TestClient([record()]));
  await model.reload(); model.edit(record()); model.change(fields);
  client.failWrite = 'before'; await model.save();
  assert.ok(model.getSnapshot().pending);
  assert.equal(model.getSnapshot().editor?.base?.revision, 1);
  client.failRead = true; await model.reload();
  assert.equal(model.getSnapshot().records.length, 1);
  assert.match(model.getSnapshot().error, /out of date/);
  assert.equal(model.getSnapshot().editor?.fields.text, fields.text);
  client.failRead = false; client.failWrite = null; await model.retry();
  assert.equal(client.records[0]?.text, '使用中文');
});

test('late list response cannot resurrect a confirmed deletion', async () => {
  const { client, model } = setup(new TestClient([record()]));
  let resolve!: (records: ReturnType<typeof record>[]) => void;
  client.list = () => new Promise(done => { resolve = done; });
  const loading = model.reload();
  model.requestDelete(record()); await model.confirmDelete();
  resolve([record()]); await loading;
  assert.equal(model.getSnapshot().records.length, 0);
  assert.equal(model.getSnapshot().loading, false);
});

test('latest reload wins and concurrent duplicate saves are ignored', async () => {
  const { model, client } = setup();
  const resolves: ((records: ReturnType<typeof record>[]) => void)[] = [];
  client.list = () => new Promise(done => resolves.push(done));
  const first = model.reload(); const second = model.reload();
  resolves[1]!([record({ text: 'New' })]); await second;
  resolves[0]!([record({ text: 'Old' })]); await first;
  assert.equal(model.getSnapshot().records[0]?.text, 'New');
  model.create(); model.change(fields);
  await Promise.all([model.save(), model.save(), model.retry()]);
  assert.equal(client.calls.filter(call => call.method === 'create').length, 1);
});

test('saved records respect active text/category/scope filters', async () => {
  const { model } = setup();
  model.setFilters({ query: '中文', category: 'preference', scopeKind: 'global', projectKey: '' });
  model.create(); model.change(fields); await model.save();
  assert.equal(model.getSnapshot().records.length, 0);
  assert.match(model.getSnapshot().status, /saved/);
});

test('uncertain delete stays visible until confirmed absent; retries retain revision', async () => {
  const { model, client } = setup(new TestClient([record()]));
  await model.reload(); client.failRead = true; client.failWrite = 'before';
  model.requestDelete(record()); await model.confirmDelete();
  assert.ok(model.getSnapshot().pending); assert.equal(model.getSnapshot().records.length, 1);
  model.cancel(); assert.ok(model.getSnapshot().deleting);
  client.failRead = false; client.failWrite = null; await model.retry();
  assert.equal(model.getSnapshot().records.length, 0);
  const attempts = client.calls.filter(call => call.method === 'remove');
  assert.deepEqual(attempts[0]?.input, attempts[1]?.input);
});
