import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryRecord, MemorySource } from '@wivyn/contracts';
import { captureInspection, inspectionKey, resolveSource, SourceInspection } from './source-inspection';
import { record } from './test-client';

const a = '00000000-0000-4000-8000-000000000010';
const b = '00000000-0000-4000-8000-000000000020';
const requestId = '00000000-0000-4000-8000-000000000030';
const otherRequest = '00000000-0000-4000-8000-000000000040';
const source = (conversationId = a, request = requestId, hash = 'a'): Extract<MemorySource, { kind: 'auto' }> => ({ kind: 'auto', conversationId, requestId: request, evidenceHash: hash.repeat(64) });
const automatic = (patch: Partial<MemoryRecord> = {}) => record({ source: source(), authority: 'automatic', identity: { subjectKey: 'wivyn', attributeKey: 'architecture' }, ...patch });
const text = '原始中文 😀\n<script>inert</script>\nExact saved user text';
const turn = (id = requestId, message = text, status = 'answered') => ({ requestId: id, message, durable: true, outcome: status === 'answered' ? { status, answer: 'PRIVATE assistant answer' } : status === 'failed' ? { status, code: 'provider_failed' } : { status } });
const envelope = (conversationId = a, requests = [turn()]) => ({ snapshot: { schemaVersion: 1, conversationId, requests, progress: { durable: false, observedAt: '2026-01-01T00:00:00.000Z', agent: 'ready', state: 'idle' } }, pending: null });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: (value: unknown) => void; let reject!: (reason: unknown) => void; const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test('exact explicit conversation/request resolves saved user text only and rejects ambiguous duplicates', () => {
  const reply = envelope(a, [turn(otherRequest, 'Other user'), turn()]);
  assert.deepEqual(resolveSource(reply, source()), { status: 'available', message: text });
  assert.equal(resolveSource(envelope(a, [turn(), turn()]), source()).status, 'unavailable');
  assert.equal(resolveSource(reply, source(b)).status, 'unavailable');
  assert.equal(resolveSource(reply, source(a, b)).status, 'unavailable');
});

test('malformed envelopes, wrong identity, missing, failed and pending turns never expose excerpts or journal payload', () => {
  for (const reply of [null, {}, { ...envelope(), extra: true }, { ...envelope(), pending: { message: 'PRIVATE journal' } }, envelope(b), envelope(a, []), envelope(a, [turn(requestId, 'PRIVATE pending', 'pending')]), envelope(a, [turn(requestId, 'PRIVATE failed', 'failed')])]) {
    const result = resolveSource(reply, source());
    assert.equal(result.status, 'unavailable');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  const pending = { schemaVersion: 1, conversationId: a, requestId: otherRequest, message: 'PRIVATE retained journal' };
  assert.deepEqual(resolveSource({ ...envelope(), pending }, source()), { status: 'available', message: text });
});

test('manual sources cannot infer turns; user-maintained automatic sources retain both roles and captured authority', () => {
  assert.equal(captureInspection(record({ source: { kind: 'manual', conversationId: a } })), null);
  const memory = automatic({ authority: 'user', latestAutoEvidence: source(b, otherRequest, 'b') });
  const captured = captureInspection(memory)!;
  memory.source = source(b);
  assert.equal(captured.authority, 'user');
  assert.equal(captured.sources[0]!.attribution.conversationId, a);
  assert.deepEqual(captured.sources.map(item => item.roles), [['Original automatic source'], ['Latest automatic correction']]);
  assert.equal(captureInspection(automatic({ revision: 0 })), null);
});

test('identical provenance shares both labelled roles; changed hashes retain distinct attribution', () => {
  assert.deepEqual(captureInspection(automatic({ latestAutoEvidence: source() }))!.sources.map(item => item.roles), [['Original automatic source', 'Latest automatic correction']]);
  assert.equal(captureInspection(automatic({ latestAutoEvidence: source(a, requestId, 'b') }))!.sources.length, 2);
});

test('no prefetch; explicit attempts deduplicate same conversation while resolving each exact request', async () => {
  const memory = automatic({ latestAutoEvidence: source(a, otherRequest, 'b') });
  const calls: string[] = [];
  const inspector = new SourceInspection(async id => { calls.push(id); return envelope(id, [turn(), turn(otherRequest, 'Latest correction')]); }, () => [memory]);
  assert.deepEqual(calls, []);
  inspector.open(memory); await settle();
  assert.deepEqual(calls, [a]);
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result), [{ status: 'available', message: text }, { status: 'available', message: 'Latest correction' }]);
  await inspector.retry();
  assert.deepEqual(calls, [a]);
  inspector.close(); inspector.open(memory); await settle();
  assert.deepEqual(calls, [a, a]);
});

test('different conversations resolve independently and retry only failed sources without suppressing valid content', async () => {
  const memory = automatic({ latestAutoEvidence: source(b, otherRequest, 'b') });
  const calls: string[] = []; let failing = true;
  const inspector = new SourceInspection(async id => { calls.push(id); if (id === b && failing) throw Error('PRIVATE transport failure'); return envelope(id, [turn(id === a ? requestId : otherRequest, id === a ? text : 'Corrected')]); }, () => [memory]);
  inspector.open(memory); await settle();
  assert.deepEqual(calls.sort(), [a, b]);
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result.status), ['available', 'unavailable']);
  assert.doesNotMatch(JSON.stringify(inspector.getSnapshot()), /PRIVATE/);
  failing = false; await inspector.retry();
  assert.deepEqual(calls, [a, b, b]);
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result.status), ['available', 'available']);
});

test('malformed independent source preserves the valid other source and loading does not permit retry loops', async () => {
  const held = deferred(); const memory = automatic({ latestAutoEvidence: source(b, otherRequest) }); let calls = 0;
  const inspector = new SourceInspection(id => { calls++; return id === a ? held.promise : Promise.resolve({}); }, () => [memory]);
  inspector.open(memory); await settle(); await inspector.retry();
  assert.equal(calls, 2);
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result.status), ['loading', 'unavailable']);
  held.resolve(envelope()); await settle();
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result.status), ['available', 'unavailable']);
});

for (const failure of [false, true]) test(`late ${failure ? 'failure' : 'success'} cannot replace another inspector or revive closed inspection`, async () => {
  const old = deferred(); const next = deferred();
  const first = automatic(), second = automatic({ id: b, source: source(b) });
  const inspector = new SourceInspection(id => id === a ? old.promise : next.promise, () => [first, second]);
  inspector.open(first); inspector.open(second);
  if (failure) old.reject(Error('PRIVATE late')); else old.resolve(envelope());
  await settle();
  assert.equal(inspector.getSnapshot()!.id, b);
  assert.equal(inspector.getSnapshot()!.sources[0]!.result.status, 'loading');
  inspector.close(); next.resolve(envelope(b)); await settle();
  assert.equal(inspector.getSnapshot(), null);
});

for (const replacement of ['revision', 'provenance', 'removal', 'authority'] as const) test(`${replacement} invalidates loaded and pending inspection even before UI reconciliation`, async () => {
  let records = [automatic()]; const held = deferred();
  const inspector = new SourceInspection(() => held.promise, () => records);
  inspector.open(records[0]!);
  records = replacement === 'removal' ? [] : [automatic(replacement === 'revision' ? { revision: 2 } : replacement === 'provenance' ? { latestAutoEvidence: source(b) } : { authority: 'user' })];
  held.resolve(envelope()); await settle();
  assert.equal(inspector.getSnapshot(), null);
  if (records.length) { inspector.open(records[0]!); await settle(); records = []; inspector.retain(); assert.equal(inspector.getSnapshot(), null); }
});

test('close/unmount fence, unsubscribe and fresh reopen do not reuse saved source text', async () => {
  const held = deferred(); let calls = 0; const memory = automatic(); let notifications = 0;
  const inspector = new SourceInspection(() => { calls++; return calls === 1 ? held.promise : Promise.resolve(envelope(a, [turn(requestId, 'Fresh read')])); }, () => [memory]);
  const unsubscribe = inspector.subscribe(() => { notifications++; });
  inspector.open(memory); inspector.close(); unsubscribe(); const count = notifications;
  held.resolve(envelope()); await settle(); assert.equal(notifications, count); assert.equal(inspector.getSnapshot(), null);
  inspector.open(memory); await settle();
  assert.equal(calls, 2); assert.equal(inspector.getSnapshot()!.key, inspectionKey(memory));
  assert.deepEqual(inspector.getSnapshot()!.sources[0]!.result, { status: 'available', message: 'Fresh read' });
});

test('failed original conversation does not hide a valid latest correction', async () => {
  const memory = automatic({ latestAutoEvidence: source(b, otherRequest) });
  const inspector = new SourceInspection(async id => { if (id === a) throw Error('PRIVATE original failure'); return envelope(b, [turn(otherRequest, 'Independent latest')]); }, () => [memory]);
  inspector.open(memory); await settle();
  assert.deepEqual(inspector.getSnapshot()!.sources.map(item => item.result.status), ['unavailable', 'available']);
  assert.deepEqual(inspector.getSnapshot()!.sources[1]!.result, { status: 'available', message: 'Independent latest' });
});

test('reopening the same memory before an older reply settles fences that reply by generation', async () => {
  const old = deferred(), fresh = deferred(); let calls = 0; const memory = automatic();
  const inspector = new SourceInspection(() => ++calls === 1 ? old.promise : fresh.promise, () => [memory]);
  inspector.open(memory); inspector.close(); inspector.open(memory);
  fresh.resolve(envelope(a, [turn(requestId, 'Fresh attempt')])); await settle();
  old.resolve(envelope(a, [turn(requestId, 'Obsolete attempt')])); await settle();
  assert.deepEqual(inspector.getSnapshot()!.sources[0]!.result, { status: 'available', message: 'Fresh attempt' });
  assert.equal(calls, 2);
});
