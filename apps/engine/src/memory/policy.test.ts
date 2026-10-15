import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai';
import { createRegistry, defineDoc, Harness } from '@earendil-works/pi-durable';
import type { JsonObject } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { MemoryCreateSchema, MemoryRecordSchema } from './domain.js';
import { applyAutoDecisionInTx, createMemoryStore, MemoryStoreDoc } from './store.js';
import type { AutoMemoryDecision, AutoMemoryEvidence } from './store.js';
import { createMemoryPolicy, MAX_SUPPRESSIONS, MemoryPolicyDoc, memoryIdentityKey } from './policy.js';

const manual = (text = 'Prefer concise answers') => ({ id: randomUUID(), category: 'preference' as const, scope: { kind: 'global' as const }, text, source: { kind: 'manual' as const } });
const candidate = (text = 'Prefer concise answers', subjectKey = 'user') => ({ category: 'preference' as const, scope: { kind: 'global' as const }, text, identity: { subjectKey, attributeKey: 'answer style' }, evidenceQuote: text });
const evidence = (quote = 'Prefer concise answers'): AutoMemoryEvidence => ({ conversationId: randomUUID(), requestId: randomUUID(), quote, evidenceHash: createHash('sha256').update(quote).digest('hex') });
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-policy-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { models: createModels(), registry: createRegistry(), onReport: () => {} }, context);
  let harness = await open();
  t.after(async () => { await harness.close(context); await rm(directory, { recursive: true, force: true }); });
  return {
    get harness() { return harness; }, get store() { return createMemoryStore(harness); }, get policy() { return createMemoryPolicy(harness); },
    async reopen() { await harness.close(context); harness = await open(); },
    apply(decision: AutoMemoryDecision, source = evidence(decision.candidate.evidenceQuote)) { return harness.commit(tx => applyAutoDecisionInTx(tx, decision, source), context); },
  };
}

test('native SQLite v1 migration preserves edited records, original retries and sticky marker through restart', async t => {
  const f = await fixture(t);
  const original = { ...manual(), source: { kind: 'manual' as const, conversationId: randomUUID() } };
  const untouched = manual('Use Unicode 中文');
  const createdAt = '2026-01-01T00:00:00.000Z';
  const record = { ...original, text: 'Edited by user', createdAt, updatedAt: '2026-01-02T00:00:00.000Z', revision: 3 };
  const second = { ...untouched, createdAt, updatedAt: createdAt, revision: 1 };
  const legacy = defineDoc({ kind: 'wivyn.memory.store', version: 1, scope: 'session', initial: () => ({ everWritten: true, entries: [{ original, record }, { original: untouched, record: second }] }) });
  await f.harness.commit(async tx => { await tx.doc(legacy); }, context);
  const rootId = (await f.harness.root(context)).id;
  await f.reopen();
  assert.equal((await f.harness.root(context)).id, rootId);
  assert.deepEqual(await f.store.get(original.id), { ...record, authority: 'user' });
  assert.deepEqual(await f.store.create(original), { ...record, authority: 'user' });
  assert.deepEqual(await f.store.create(untouched), { ...second, authority: 'user' });
  assert.equal((await f.store.get(original.id))?.identity, undefined);
  assert.deepEqual((await f.harness.snapshot(MemoryStoreDoc, context))?.entries.map(row => row.original), [original, untouched]);
  await f.reopen();
  assert.deepEqual(await f.store.get(original.id), { ...record, authority: 'user' });
  await f.store.remove({ id: original.id, expectedRevision: 3 });
  await f.store.remove({ id: untouched.id, expectedRevision: 1 });
  await f.reopen();
  assert.equal(await f.store.hasEverStored(), true);
  assert.deepEqual(await f.store.list(), []);
  // A historical already-empty v1 document must retain its privacy marker too.
  const g = await fixture(t);
  const empty = defineDoc({ kind: 'wivyn.memory.store', version: 1, scope: 'session', initial: () => ({ everWritten: true, entries: [] }) });
  await g.harness.commit(async tx => { await tx.doc(empty); }, context);
  await g.reopen();
  assert.equal(await g.store.hasEverStored(), true);
});

test('atomic auto identity dedupe, trusted provenance, revision checks, replay and user authority', async t => {
  const f = await fixture(t);
  const c = candidate(); const e = evidence();
  assert.equal((await f.policy.get()).automaticEnabled, true);
  const results = await Promise.all(Array.from({ length: 8 }, () => f.apply({ action: 'add', candidate: c }, e)));
  assert.equal(results.filter(r => r.outcome === 'added').length, 1);
  assert.equal(results.filter(r => r.outcome === 'noop').length, 7);
  const row = (await f.store.list())[0]!;
  assert.equal(row.authority, 'automatic');
  assert.deepEqual(row.source, { kind: 'auto', conversationId: e.conversationId, requestId: e.requestId, evidenceHash: e.evidenceHash });
  assert.ok(MemoryRecordSchema.safeParse(row).success);
  assert.equal(await f.store.hasEverStored(), true);
  assert.deepEqual(await f.store.search({ query: 'concise' }), [row]);
  assert.equal(MemoryCreateSchema.safeParse({ ...manual(), source: row.source }).success, false);
  assert.equal(MemoryCreateSchema.safeParse({ ...manual(), authority: 'automatic' }).success, false);
  assert.equal((await f.apply({ action: 'add', candidate: { ...c, identity: { subjectKey: ' ＵＳＥＲ ', attributeKey: ' ANSWER STYLE ' } } })).outcome, 'noop');
  assert.equal((await f.apply({ action: 'add', candidate: candidate('Prefer long answers') })).outcome, 'conflict');
  const updated = candidate('Prefer detailed answers'); const updateEvidence = evidence(updated.evidenceQuote);
  const decision = { action: 'update' as const, candidate: updated, targetId: row.id, expectedRevision: 1 };
  assert.equal((await f.apply({ ...decision, expectedRevision: 2 }, updateEvidence)).outcome, 'conflict');
  assert.equal((await f.apply({ ...decision, candidate: { ...updated, identity: { subjectKey: 'other', attributeKey: 'answer style' } } }, updateEvidence)).outcome, 'conflict');
  const changed = await f.apply(decision, updateEvidence);
  assert.equal(changed.outcome, 'updated');
  assert.equal(changed.record?.revision, 2);
  assert.deepEqual(changed.record?.source, row.source);
  assert.equal(changed.record?.latestAutoEvidence?.requestId, updateEvidence.requestId);
  assert.equal((await f.apply(decision, updateEvidence)).outcome, 'noop');
  assert.equal((await f.apply({ ...decision, candidate: candidate('Newer unrelated edit') })).outcome, 'conflict');
  const locked = await f.store.update({ id: row.id, expectedRevision: 2, patch: {} });
  assert.equal(locked.authority, 'user'); assert.equal(locked.revision, 3);
  assert.deepEqual(locked.source, row.source);
  assert.equal((await f.apply({ ...decision, expectedRevision: 3 })).outcome, 'skipped');
  await f.reopen();
  assert.deepEqual(await f.store.get(row.id), locked);
  assert.equal((await f.apply(decision, updateEvidence)).outcome, 'skipped');
});

test('identity suppression survives deletion, different requests and restart; manual recreation does not clear suppression', async t => {
  const f = await fixture(t); const c = candidate();
  const added = (await f.apply({ action: 'add', candidate: c })).record!;
  await f.store.remove({ id: added.id, expectedRevision: 1 });
  await f.reopen();
  assert.equal((await f.apply({ action: 'add', candidate: candidate('Paraphrase with same identity') })).reason, 'suppressed');
  const recreated = await f.store.create(manual());
  assert.ok(recreated);
  assert.equal((await f.apply({ action: 'add', candidate: c })).reason, 'suppressed');
  assert.equal((await f.policy.get()).suppressions.length, 1);
  assert.equal(await f.store.hasEverStored(), true);
});

test('legacy manual fingerprint backstop normalizes Unicode/whitespace, preserves exact project labels', async t => {
  const f = await fixture(t);
  const row = await f.store.create(manual('Prefer ＣＯＮＣＩＳＥ   answers'));
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).outcome, 'noop', 'manual duplicate blocks add');
  await f.store.remove({ id: row.id, expectedRevision: 1 });
  await f.reopen();
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).reason, 'suppressed');
  const a = { ...candidate(), scope: { kind: 'project' as const, projectKey: 'Alpha' } };
  const b = { ...a, scope: { kind: 'project' as const, projectKey: 'alpha' } };
  assert.notEqual(memoryIdentityKey(a), memoryIdentityKey(b));
  assert.equal((await f.apply({ action: 'add', candidate: a })).outcome, 'added');
  assert.equal((await f.apply({ action: 'add', candidate: b })).outcome, 'added');
});

test('toggle is durable and final-write authoritative; bounded store never evicts manual rows', async t => {
  const f = await fixture(t);
  await f.policy.setAutomaticEnabled(false);
  await f.reopen();
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).reason, 'disabled');
  assert.equal(await f.store.hasEverStored(), false);
  await f.policy.setAutomaticEnabled(true);
  assert.deepEqual(await f.store.list(), [], 'enablement schedules no retrospective work');
  const rows = await Promise.all(Array.from({ length: 256 }, (_, i) => f.store.create(manual(`Manual ${i}`))));
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).reason, 'capacity');
  assert.equal((await f.store.list()).length, 256);
  await f.store.remove({ id: rows[0]!.id, expectedRevision: 1 });
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).outcome, 'added');
  assert.equal((await f.store.get(rows[1]!.id))?.authority, 'user');
});

test('full suppression policy allows atomic manual deletion and permanently latches automatic writes off', async t => {
  const f = await fixture(t);
  await f.harness.commit(async tx => {
    const policy = await tx.doc(MemoryPolicyDoc);
    policy.suppressions = Array.from({ length: MAX_SUPPRESSIONS }, (_, i) => ({ kind: 'identity', key: i.toString(16).padStart(64, '0') }));
  }, context);
  const row = await f.store.create(manual());
  assert.deepEqual(await f.store.remove({ id: row.id, expectedRevision: 1 }), { deleted: true });
  await f.reopen();
  assert.equal(await f.store.get(row.id), null);
  assert.equal((await f.policy.get()).suppressionOverflow, true);
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).reason, 'disabled');
  await assert.rejects(f.policy.setAutomaticEnabled(true), /capacity/);
  assert.equal((await f.policy.get()).suppressions.length, MAX_SUPPRESSIONS);
  assert.ok(await f.store.create(manual()), 'manual re-add remains permitted');
});

test('policy corrupt/unsupported documents fail closed without repair or data loss', async t => {
  for (const [version, value] of [
    [1, { automaticEnabled: true, suppressionOverflow: false, suppressions: [], extra: true }],
    [1, { automaticEnabled: true, suppressionOverflow: true, suppressions: [] }],
    [1, { automaticEnabled: true, suppressionOverflow: false, suppressions: [{ kind: 'identity', key: 'bad' }] }],
    [2, { automaticEnabled: true, suppressionOverflow: false, suppressions: [] }],
  ] as const) {
    const f = await fixture(t);
    const unsafe = defineDoc({ kind: 'wivyn.memory.policy', version, scope: 'session', initial: () => JSON.parse(JSON.stringify(value)) as JsonObject });
    await f.harness.commit(async tx => { await tx.doc(unsafe); }, context);
    const row = await f.store.create(manual());
    await assert.rejects(f.apply({ action: 'add', candidate: candidate() }));
    await assert.rejects(f.policy.setAutomaticEnabled(false));
    await assert.rejects(f.store.remove({ id: row.id, expectedRevision: 1 }));
    assert.ok(await f.store.get(row.id), 'failed delete cannot lose suppression intent');
    await f.reopen();
    await assert.rejects(f.policy.get());
    assert.deepEqual(await f.harness.snapshot(unsafe, context), value);
  }
});

test('malformed provenance, evidence mismatch, noop/skip and rolled-back combined commits', async t => {
  const f = await fixture(t); const c = candidate(); const e = evidence();
  await assert.rejects(f.apply({ action: 'add', candidate: c }, { ...e, evidenceHash: 'model supplied' }));
  await assert.rejects(f.apply({ action: 'add', candidate: c }, { ...e, conversationId: 'native-1' }));
  await assert.rejects(f.apply({ action: 'delete', candidate: c } as never));
  assert.equal((await f.apply({ action: 'add', candidate: c }, { ...e, quote: 'unrelated' })).reason, 'evidence_mismatch');
  for (const action of ['noop', 'skip'] as const) assert.equal((await f.apply({ action, candidate: c, reason: 'conservative' })).outcome, action === 'skip' ? 'skipped' : 'noop');
  await assert.rejects(f.harness.commit(async tx => {
    await applyAutoDecisionInTx(tx, { action: 'add', candidate: c }, e);
    throw new Error('receipt failed');
  }, context), /receipt failed/);
  assert.deepEqual(await f.store.list(), []);
  assert.equal(await f.store.hasEverStored(), false);
});

test('v2 corruption rejects missing authority, changed identity, duplicate identities and invalid automatic provenance', async t => {
  for (const mode of ['authority', 'identity', 'duplicate', 'original', 'latest', 'normalization'] as const) {
    await t.test(mode, async t => {
      const f = await fixture(t);
      await f.apply({ action: 'add', candidate: candidate() });
      await f.harness.commit(async tx => {
        const state = await tx.doc(MemoryStoreDoc);
        const row = state.entries[0]!;
        if (mode === 'authority') delete (row.record as { authority?: string }).authority;
        if (mode === 'identity') row.record.identity!.attributeKey = 'altered';
        if (mode === 'duplicate') {
          const id = randomUUID();
          state.entries.push({ ...row, record: { ...row.record, id }, original: { ...row.original, id } });
        }
        if (mode === 'original') row.record.source = { kind: 'auto', conversationId: randomUUID(), requestId: randomUUID(), evidenceHash: 'a'.repeat(64) };
        if (mode === 'latest') row.record.latestAutoEvidence = { kind: 'auto', conversationId: randomUUID(), requestId: randomUUID(), evidenceHash: 'b'.repeat(64) };
        if (mode === 'normalization') row.record.identity!.subjectKey = ' USER ';
      }, context);
      const before = await f.harness.snapshot(MemoryStoreDoc, context);
      await assert.rejects(f.store.list(), /corrupt_store/);
      await assert.rejects(f.apply({ action: 'add', candidate: candidate() }), /corrupt_store/);
      await f.reopen();
      await assert.rejects(f.store.hasEverStored(), /corrupt_store/);
      assert.deepEqual(await f.harness.snapshot(MemoryStoreDoc, context), before);
    });
  }
});

test('deleting a user-edited automatic scope or legacy text also suppresses the original replay identity/content', async t => {
  const f = await fixture(t);
  const auto = (await f.apply({ action: 'add', candidate: candidate() })).record!;
  const edited = await f.store.update({ id: auto.id, expectedRevision: 1, patch: { category: 'decision', scope: { kind: 'project', projectKey: 'Other' } } });
  await f.store.remove({ id: auto.id, expectedRevision: edited.revision });
  const oldManual = await f.store.create(manual('Original manual content'));
  const newManual = await f.store.update({ id: oldManual.id, expectedRevision: 1, patch: { text: 'Edited manual content' } });
  await f.store.remove({ id: oldManual.id, expectedRevision: newManual.revision });
  await f.reopen();
  for (const c of [candidate(), { ...candidate(), category: 'decision' as const, scope: { kind: 'project' as const, projectKey: 'Other' } }, candidate('Original manual content'), candidate('Edited manual content')]) {
    assert.equal((await f.apply({ action: 'add', candidate: c })).reason, 'suppressed');
  }
});

test('a full policy blocks writes before any further delete and leaves existing suppressions intact', async t => {
  const f = await fixture(t);
  await f.harness.commit(async tx => {
    const policy = await tx.doc(MemoryPolicyDoc);
    policy.suppressions = Array.from({ length: MAX_SUPPRESSIONS }, (_, i) => ({ kind: 'identity', key: i.toString(16).padStart(64, '0') }));
  }, context);
  assert.equal((await f.apply({ action: 'add', candidate: candidate() })).reason, 'suppression_capacity');
  assert.equal(await f.store.hasEverStored(), false);
  await assert.rejects(f.policy.setAutomaticEnabled(true), /capacity/);
});

test('concurrent auto updates use optimistic revisions; user scope edits cannot introduce duplicate canonical identities', async t => {
  const f = await fixture(t);
  const row = (await f.apply({ action: 'add', candidate: candidate() })).record!;
  const changes = await Promise.all(['Answer in detail', 'Answer very briefly'].map(text => f.apply({ action: 'update', candidate: candidate(text), targetId: row.id, expectedRevision: 1 })));
  assert.equal(changes.filter(change => change.outcome === 'updated').length, 1);
  assert.equal(changes.filter(change => change.outcome === 'conflict').length, 1);
  const project = { ...candidate(), scope: { kind: 'project' as const, projectKey: 'Wivyn' } };
  const other = (await f.apply({ action: 'add', candidate: project })).record!;
  await assert.rejects(f.store.update({ id: other.id, expectedRevision: 1, patch: { scope: { kind: 'global' } } }), /conflict/);
  assert.equal((await f.store.get(other.id))?.authority, 'automatic', 'conflicting manual edit rolls back its authority transition');
});

test('user edits reserve original automatic identity before deletion across competing commits and restart', async t => {
  for (const changed of ['category', 'scope', 'both'] as const) {
    for (const order of ['auto-first', 'edit-first'] as const) {
      await t.test(`${changed}: ${order}`, async t => {
        const f = await fixture(t);
        const c = candidate(); const e = evidence();
        const added = (await f.apply({ action: 'add', candidate: c }, e)).record!;
        const original = (await f.harness.snapshot(MemoryStoreDoc, context))!.entries[0]!.original;
        const patch = {
          text: 'Prefer detailed replies',
          ...(changed === 'scope' ? {} : { category: 'decision' as const }),
          ...(changed === 'category' ? {} : { scope: { kind: 'project' as const, projectKey: 'Wivyn' } }),
        };
        const edit = () => f.store.update({ id: added.id, expectedRevision: 1, patch });
        const replay = () => f.apply({ action: 'add', candidate: c }, e);
        const results = order === 'auto-first' ? await Promise.all([replay(), edit()]) : await Promise.all([edit(), replay()]);
        const automatic = results[order === 'auto-first' ? 0 : 1];
        assert.ok('outcome' in automatic && ['noop', 'skipped'].includes(automatic.outcome));
        const edited = (await f.store.get(added.id))!;
        assert.equal(edited.authority, 'user');
        assert.equal(edited.revision, 2);
        assert.equal(edited.text, patch.text);
        assert.deepEqual(edited.source, added.source);
        for (const reopen of [false, true]) {
          if (reopen) await f.reopen();
          const repeats = await Promise.all([replay(), f.apply({ action: 'add', candidate: c })]);
          assert.ok(repeats.every(result => result.outcome === 'skipped' && result.reason === 'user_owned'));
          assert.deepEqual(await f.store.list(), [edited], 'the old fact must not become a second active row');
          assert.deepEqual((await f.harness.snapshot(MemoryStoreDoc, context))!.entries[0]!.original, original);
          assert.deepEqual((await f.policy.get()).suppressions, [], 'identity protection requires no deletion or suppression mutation');
        }
      });
    }
  }
});
