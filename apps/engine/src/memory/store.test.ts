import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai';
import { createRegistry, defineDoc, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { MemoryCreateSchema, MemoryRecordSchema, MemoryStoreError } from './domain.js';
import type { MemoryCategory } from './domain.js';
import { createMemoryStore, MemoryStoreDoc } from './store.js';

const input = (id: string = randomUUID()) => ({ id, category: 'preference' as const, scope: { kind: 'global' as const }, text: 'Use concise English and 中文回答', source: { kind: 'manual' as const } });
const code = (expected: MemoryStoreError['code']) => (error: unknown) => error instanceof MemoryStoreError && error.code === expected;
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-'));
  let harness: Harness;
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { models: createModels(), registry: createRegistry(), onReport: () => {} }, context);
  harness = await open();
  t.after(async () => { await harness.close(context); await rm(directory, { recursive: true, force: true }); });
  return {
    get harness() { return harness; },
    get store() { return createMemoryStore(harness); },
    async reopen() { await harness.close(context); harness = await open(); },
  };
}

test('session memory is shared by independent native conversations; keyless restart and last deletion persist', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.store.list(), []);
  assert.equal(await f.store.get(randomUUID()), null);
  assert.deepEqual(await f.store.search({ query: 'English' }), []);
  assert.equal(await f.store.hasEverStored(), false);
  assert.equal(await f.harness.snapshot(MemoryStoreDoc, context), undefined, 'reads do not create the doc');
  const a = await f.harness.root(context);
  const b = await f.harness.createConversation({ ownership: { kind: 'ownerless' } }, context);
  assert.notEqual(a.id, b.id);
  const sourceId = randomUUID();
  const original = { ...input(), source: { kind: 'manual' as const, conversationId: sourceId } };
  const record = await f.store.create(original);
  for (const conversation of [a, b]) {
    const shared = await conversation.commit(async tx => MemoryRecordSchema.parse((await tx.doc(MemoryStoreDoc)).entries[0]?.record), context);
    assert.deepEqual(shared, record);
  }
  record.text = 'caller mutation';
  assert.equal((await f.store.get(original.id))?.text, original.text);
  await f.reopen();
  assert.ok(await f.harness.conversation(a.id, context));
  assert.ok(await f.harness.conversation(b.id, context));
  assert.deepEqual((await f.store.search({ query: '中文' })).map(item => item.id), [original.id]);
  assert.deepEqual((await f.store.get(original.id))?.source, original.source);
  assert.deepEqual(await f.store.remove({ id: original.id, expectedRevision: 1 }), { deleted: true });
  assert.deepEqual(await f.store.remove({ id: original.id, expectedRevision: 1 }), { deleted: false });
  assert.equal(await f.store.hasEverStored(), true);
  await f.reopen();
  assert.equal(await f.store.hasEverStored(), true);
  assert.deepEqual(await f.store.list(), []);
  assert.deepEqual(await f.store.search({ query: '中文' }), []);
  assert.equal(await f.store.get(original.id), null);
});

test('atomic retries, original create identity, optimistic edits/removals and missing records', async t => {
  const f = await fixture(t);
  const other = createMemoryStore(f.harness);
  const original = { ...input(), text: '  concise  ', scope: { kind: 'project' as const, projectKey: ' demo ' } };
  const [a, b] = await Promise.all([f.store.create(original), other.create(original)]);
  assert.deepEqual(a, b);
  assert.equal(a.text, 'concise');
  assert.equal(a.revision, 1);
  const normalized = { ...original, text: 'concise', scope: { kind: 'project' as const, projectKey: 'demo' } };
  assert.deepEqual(await f.store.create(normalized), a);
  await assert.rejects(f.store.create({ ...original, text: 'changed' }), code('conflict'));
  const race = await Promise.allSettled([
    f.store.update({ id: a.id, expectedRevision: 1, patch: { text: 'first' } }),
    other.update({ id: a.id, expectedRevision: 1, patch: { text: 'second' } }),
  ]);
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = race.find(result => result.status === 'rejected');
  assert.ok(rejected?.status === 'rejected' && code('conflict')(rejected.reason));
  const edited = (await f.store.get(a.id))!;
  assert.equal(edited.revision, 2);
  assert.deepEqual(edited.source, a.source);
  assert.equal(edited.createdAt, a.createdAt);
  assert.deepEqual(await f.store.update({ id: a.id, expectedRevision: 2, patch: { text: ` ${edited.text} ` } }), edited);
  assert.deepEqual(await f.store.update({ id: a.id, expectedRevision: 2, patch: {} }), edited);
  assert.deepEqual(await f.store.create(original), edited, 'create retries compare original, not edited payload');
  await assert.rejects(f.store.create({ ...original, text: edited.text }), code('conflict'));
  await assert.rejects(f.store.remove({ id: a.id, expectedRevision: 1 }), code('conflict'));
  await assert.rejects(f.store.update({ id: randomUUID(), expectedRevision: 1, patch: {} }), code('not_found'));
  const changed = await f.store.update({ id: a.id, expectedRevision: 2, patch: { category: 'decision', scope: { kind: 'global' } } });
  assert.equal(changed.revision, 3);
  await f.reopen();
  assert.deepEqual(await f.store.create(original), changed);
  const deletionRace = await Promise.allSettled([
    f.store.update({ id: a.id, expectedRevision: 3, patch: { text: 'race' } }),
    f.store.remove({ id: a.id, expectedRevision: 3 }),
  ]);
  assert.equal(deletionRace.filter(result => result.status === 'fulfilled').length, 1);
});

test('normalized multilingual relevance, exact filters, stable UUID ties and bounded top ten', async t => {
  const f = await fixture(t);
  const categories: MemoryCategory[] = ['preference', 'project_fact', 'decision', 'experience'];
  const records = [];
  for (let i = 15; i >= 0; i--) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    records.push(await f.store.create({ ...input(id), category: categories[i % 4]!,
      scope: i % 3 === 0 ? { kind: 'global' } : { kind: 'project', projectKey: i % 3 === 1 ? 'Alpha' : 'Beta' },
      text: i === 0 ? 'English separated concise 中文回答' : 'ＥＮＧＬＩＳＨ concise 中文回答',
    }));
  }
  const hits = await f.store.search({ query: 'english concise' });
  assert.equal(hits.length, 10);
  assert.equal(hits[0]?.id, records.find(record => record.id.endsWith('000001'))?.id, 'phrase outranks separated tokens');
  assert.deepEqual(hits, await f.store.search({ query: 'ENGLISH CONCISE' }));
  assert.equal((await f.store.search({ query: '中文回答', limit: 1 })).length, 1);
  assert.equal((await f.store.search({ query: 'not present' })).length, 0);
  assert.equal((await f.store.list()).length, 16);
  for (const scope of [{ kind: 'global' }, { kind: 'project', projectKey: 'Alpha' }, { kind: 'project', projectKey: 'Beta' }] as const) {
    for (const category of categories) {
      const expected = records.filter(record => record.category === category && JSON.stringify(record.scope) === JSON.stringify(scope)).sort((a, b) => a.id < b.id ? -1 : 1);
      assert.deepEqual(await f.store.list({ scope, category }), expected);
      assert.deepEqual(await f.store.search({ query: '中文', scope, category }), expected);
    }
  }
  assert.deepEqual(await f.store.list({ scope: { kind: 'project', projectKey: 'alpha' } }), []);
  await f.reopen();
  assert.deepEqual(await f.store.search({ query: 'english concise' }), hits);
});

test('256 active capacity is atomic; deletion frees space and failed creates roll back', async t => {
  const f = await fixture(t);
  const records = await Promise.all(Array.from({ length: 256 }, () => f.store.create(input())));
  await assert.rejects(f.store.create(input()), code('capacity'));
  assert.deepEqual(await f.store.create(input(records[0]!.id)), records[0]);
  assert.equal((await f.store.list()).length, 256);
  await f.store.remove({ id: records[0]!.id, expectedRevision: 1 });
  const race = await Promise.allSettled([f.store.create(input()), f.store.create(input())]);
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
  const failed = race.find(result => result.status === 'rejected');
  assert.ok(failed?.status === 'rejected' && code('capacity')(failed.reason));
  await f.reopen();
  assert.equal((await f.store.list()).length, 256);
});

test('strict validation and Unicode boundaries reject untrusted input before persistence', async t => {
  const f = await fixture(t);
  for (const bad of [
    { ...input(), id: 'native-42' }, { ...input(), text: ' ' }, { ...input(), text: '😀'.repeat(1201) },
    { ...input(), category: 'invented' }, { ...input(), scope: { kind: 'project', projectKey: ' ' } },
    { ...input(), scope: { kind: 'project', projectKey: '文'.repeat(81) } },
    { ...input(), scope: { kind: 'global', projectKey: 'no' } },
    { ...input(), source: { kind: 'model' } }, { ...input(), source: { kind: 'manual', conversationId: '1' } },
    { ...input(), extra: true },
  ]) await assert.rejects(f.store.create(bad as ReturnType<typeof input>), z.ZodError);
  for (const bad of [{ query: '' }, { query: '文'.repeat(201) }, { query: 'a', limit: 0 }, { query: 'a', limit: 11 }, { query: 'a', limit: 1.5 }, { query: 'a', extra: true }]) {
    await assert.rejects(f.store.search(bad), z.ZodError);
  }
  await assert.rejects(f.store.get('bad'), z.ZodError);
  await assert.rejects(f.store.list({ extra: true } as never), z.ZodError);
  for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(f.store.update({ id: randomUUID(), expectedRevision: revision, patch: {} }), z.ZodError);
    await assert.rejects(f.store.remove({ id: randomUUID(), expectedRevision: revision }), z.ZodError);
  }
  await assert.rejects(f.store.update({ id: randomUUID(), expectedRevision: 1, patch: { source: { kind: 'manual' } } } as never), z.ZodError);
  assert.equal(await f.harness.snapshot(MemoryStoreDoc, context), undefined);
  const record = await f.store.create({ ...input(), text: '😀'.repeat(1200), scope: { kind: 'project', projectKey: '文'.repeat(80) } });
  assert.ok(MemoryRecordSchema.safeParse(record).success);
  assert.equal(MemoryRecordSchema.safeParse({ ...record, createdAt: 'yesterday' }).success, false);
  assert.equal(MemoryRecordSchema.safeParse({ ...record, updatedAt: '2000-01-01T00:00:00.000Z' }).success, false);
  assert.equal(MemoryCreateSchema.safeParse({ ...input(), text: ' a ' }).data?.text, 'a');
});

test('present corrupt data and unknown native versions fail closed and remain unchanged across restart', async t => {
  for (const value of [
    { everWritten: false, entries: [{ record: {}, original: {} }] },
    { everWritten: true, entries: [], extra: true },
    { entries: [] },
  ]) {
    await t.test(JSON.stringify(value), async t => {
      const f = await fixture(t);
      const unsafe = defineDoc({ kind: 'wivyn.memory.store', version: 1, scope: 'session', initial: () => value });
      await f.harness.commit(async tx => { await tx.doc(unsafe); }, context);
      for (const action of [() => f.store.list(), () => f.store.get(randomUUID()), () => f.store.search({ query: 'x' }), () => f.store.hasEverStored(), () => f.store.create(input()), () => f.store.update({ id: randomUUID(), expectedRevision: 1, patch: {} }), () => f.store.remove({ id: randomUUID(), expectedRevision: 1 })]) {
        await assert.rejects(action(), code('corrupt_store'));
      }
      await f.reopen();
      assert.deepEqual(await f.harness.snapshot(unsafe, context), value);
    });
  }
  await t.test('newer native version', async t => {
    const f = await fixture(t);
    const future = defineDoc({ kind: 'wivyn.memory.store', version: 2, scope: 'session', initial: () => ({ everWritten: true, entries: [] }) });
    await f.harness.commit(async tx => { await tx.doc(future); }, context);
    await f.reopen();
    await assert.rejects(f.store.hasEverStored(), /newer version/);
    await assert.rejects(f.store.create(input()), /newer version/);
    await f.reopen();
    assert.deepEqual(await f.harness.snapshot(future, context), { everWritten: true, entries: [] });
  });
});


test('corrupt normalized fields, duplicate IDs, false privacy marker and altered provenance are rejected', async t => {
  for (const corruption of ['whitespace', 'duplicate', 'marker', 'source', 'revision', 'timestamp'] as const) {
    await t.test(corruption, async t => {
      const f = await fixture(t);
      await f.store.create(input());
      await f.harness.commit(async tx => {
        const state = await tx.doc(MemoryStoreDoc);
        const entry = state.entries[0]!;
        if (corruption === 'whitespace') entry.record.text = ` ${entry.record.text} `;
        if (corruption === 'duplicate') state.entries.push(entry);
        if (corruption === 'marker') state.everWritten = false;
        if (corruption === 'source') entry.record.source = { kind: 'manual', conversationId: randomUUID() };
        if (corruption === 'revision') entry.record.revision = 0;
        if (corruption === 'timestamp') entry.record.updatedAt = 'not-a-date';
      }, context);
      const before = await f.harness.snapshot(MemoryStoreDoc, context);
      await assert.rejects(f.store.list(), code('corrupt_store'));
      await assert.rejects(f.store.create(input()), code('corrupt_store'));
      await f.reopen();
      await assert.rejects(f.store.hasEverStored(), code('corrupt_store'));
      assert.deepEqual(await f.harness.snapshot(MemoryStoreDoc, context), before);
    });
  }
});
