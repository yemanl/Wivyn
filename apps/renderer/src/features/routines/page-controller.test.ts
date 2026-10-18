import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import type { Occurrence, ProactiveClient, Routine } from '@wivyn/contracts';
import { createRoutinePages } from './page-controller.js';
const id = '12345678-1234-4234-8234-123456789abc', other = '12345678-1234-4234-8234-123456789abd';
const routine: Routine = { routineId: id, conversationId: id, title: 'Saved routine', content: 'Inert instructions', revision: 1, status: 'active', confirmedAt: '2026-10-17T00:00:00.000Z', nextAt: null, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T00:00:00.000Z' }, capabilities: [], budget: DEFAULT_EXECUTION_BUDGET };
const empty = { items: [], next: null }, page = { items: [routine], next: null };
const occurrence: Occurrence = { occurrenceId: id, routineId: id, revision: 1, kind: 'run_now', scheduledAt: routine.confirmedAt, taskId: null, status: 'missed', reason: 'paused' };
type Client = Pick<ProactiveClient, 'routinesFiltered' | 'routine' | 'occurrences'>;
const client = (overrides: Partial<Client> = {}): Client => ({ async routinesFiltered() { return page; }, async routine() { return routine; }, async occurrences() { return empty; }, ...overrides });
function held<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
for (const fail of [false, true]) test(`filter clears rows/occurrences/cursor before await and fences obsolete ${fail ? 'failure' : 'success'}`, async () => {
  const wait = held<typeof page>(); let calls = 0;
  const pages = createRoutinePages(client({ async routinesFiltered() { return ++calls === 2 ? wait.promise : calls === 3 ? empty : { ...page, next: 'old' }; }, async occurrences() { return { items: [occurrence], next: 'runs' }; } }), () => {});
  await pages.refresh(); const old = pages.refresh(), filtered = pages.filter(true);
  assert.equal(pages.getSnapshot().activeOnly, true); assert.equal(pages.getSnapshot().page, null); assert.deepEqual(pages.getSnapshot().occurrences, []); assert.deepEqual(pages.getSnapshot().occurrenceNext, {});
  await filtered; const before = pages.getSnapshot();
  if (fail) wait.reject(new Error('private')); else wait.resolve(page);
  await old; assert.equal(pages.getSnapshot(), before);
});
test('bounded empty continuation requires explicit next; unavailable differs from empty, same-view failure retains confirmed content', async () => {
  const calls: unknown[] = []; let fail = false;
  const pages = createRoutinePages(client({ async routinesFiltered(input) { calls.push(input); if (fail) throw new Error('cursor_expired'); return { items: [], next: 'signed' }; } }), () => {});
  await pages.filter(true); assert.equal(calls.length, 1); assert.equal(pages.getSnapshot().page?.next, 'signed');
  await pages.next(); assert.deepEqual(calls[1], { activeOnly: true, limit: 16, cursor: 'signed' });
  fail = true; await pages.refresh(); assert.equal(pages.getSnapshot().status, 'unavailable'); assert.ok(pages.getSnapshot().page);
  const count = calls.length; await pages.next(); assert.equal(calls.length, count);
  await pages.filter(false); assert.equal(pages.getSnapshot().page, null); assert.equal(pages.getSnapshot().status, 'unavailable');
  fail = false; await pages.refresh(); assert.deepEqual(calls.at(-1), { activeOnly: false, limit: 16 }); assert.equal(pages.getSnapshot().status, 'ready');
});
for (const fail of [false, true]) test(`associated occurrence ${fail ? 'failure' : 'success'} cannot cross filter/navigation lifetimes`, async () => {
  const wait = held<{ items: Occurrence[]; next: string | null }>(); let reads = 0;
  const pages = createRoutinePages(client({ async occurrences() { return ++reads === 1 ? wait.promise : empty; } }), () => {});
  const old = pages.refresh(); await Promise.resolve(); await pages.filter(true); await pages.navigate(id);
  const before = pages.getSnapshot(); assert.equal(before.activeOnly, false); assert.equal(before.targetId, id);
  if (fail) wait.reject(new Error()); else wait.resolve({ items: [occurrence], next: 'old' });
  await old; assert.equal(pages.getSnapshot(), before);
});
test('mutation-start invalidation and confirmed refresh defeat an older filtered page', async () => {
  const wait = held<typeof page>(); let reads = 0;
  const pages = createRoutinePages(client({ async routinesFiltered() { return ++reads === 2 ? wait.promise : reads === 3 ? empty : page; } }), () => {});
  await pages.filter(true); const old = pages.refresh(); pages.invalidateReads(); // before the captured exact control is sent
  await pages.refresh(); const before = pages.getSnapshot(); wait.resolve(page); await old;
  assert.equal(pages.getSnapshot(), before); assert.deepEqual(before.page, empty); assert.equal(before.activeOnly, true);
});
for (const fail of [false, true]) test(`direct saved UUID navigation clears active filter and fences old page ${fail ? 'failure' : 'success'}`, async () => {
  const wait = held<typeof page>(); let calls = 0; const ids: string[] = [];
  const pages = createRoutinePages(client({ async routinesFiltered() { return ++calls === 2 ? wait.promise : page; }, async routine(input) { ids.push(input.routineId); return { ...routine, routineId: input.routineId, status: 'ended', revision: 9 }; } }), () => {});
  await pages.filter(true); const old = pages.refresh(); await pages.navigate(other); const before = pages.getSnapshot();
  assert.equal(before.activeOnly, false); assert.deepEqual(ids, [other]); assert.deepEqual(before.page?.items.map(r => [r.routineId, r.revision, r.status]), [[other, 9, 'ended']]); assert.equal(before.page?.next, null);
  if (fail) wait.reject(new Error()); else wait.resolve(page); await old; assert.equal(pages.getSnapshot(), before);
});
for (const fail of [false, true]) test(`unmount/reactivation and disconnect fence late page/navigation/occurrence ${fail ? 'failure' : 'success'}`, async () => {
  for (const mode of ['page', 'navigation', 'occurrences'] as const) {
    const wait = held<Awaited<ReturnType<Client['routinesFiltered']>> | Awaited<ReturnType<Client['occurrences']>> | Routine>(); let calls = 0, publications = 0;
    const pages = createRoutinePages(client({
      async routinesFiltered() { return mode === 'page' && ++calls === 1 ? wait.promise as ReturnType<Client['routinesFiltered']> : page; },
      async routine() { return mode === 'navigation' ? wait.promise as ReturnType<Client['routine']> : routine; },
      async occurrences() { return mode === 'occurrences' && ++calls === 1 ? wait.promise as ReturnType<Client['occurrences']> : empty; },
    }), () => { publications++; });
    const old = mode === 'navigation' ? pages.navigate(id) : pages.refresh(); await Promise.resolve();
    pages.dispose(); pages.activate(); await pages.filter(true); pages.connection(false); const before = pages.getSnapshot(), count = publications;
    if (fail) wait.reject(new Error()); else wait.resolve(mode === 'navigation' ? routine : mode === 'occurrences' ? { items: [occurrence], next: 'old' } : page);
    await old; await pages.refresh(); assert.equal(pages.getSnapshot(), before); assert.equal(publications, count);
  }
});
test('new filter fences delayed direct lookup; mismatched rows, IDs and occurrence bindings fail safely', async () => {
  const wait = held<Routine>(); const pages = createRoutinePages(client({ async routine() { return wait.promise; } }), () => {});
  const navigation = pages.navigate(other); await pages.filter(true); const before = pages.getSnapshot(); wait.resolve({ ...routine, routineId: other }); await navigation; assert.equal(pages.getSnapshot(), before);
  for (const status of ['paused', 'ended'] as const) {
    const wrong = createRoutinePages(client({ async routinesFiltered() { return { items: [{ ...routine, status }], next: null }; } }), () => {});
    await wrong.filter(true); assert.equal(wrong.getSnapshot().status, 'unavailable'); assert.equal(wrong.getSnapshot().page, null);
  }
  const wrong = createRoutinePages(client(), () => {}); await wrong.navigate(other); assert.equal(wrong.getSnapshot().status, 'unavailable'); assert.equal(wrong.getSnapshot().page, null);
  const badRuns = createRoutinePages(client({ async occurrences() { return { items: [{ ...occurrence, routineId: other }], next: null }; } }), () => {});
  await badRuns.refresh(); assert.equal(badRuns.getSnapshot().occurrencesUnavailable, true); assert.deepEqual(badRuns.getSnapshot().occurrences, []);
});

for (const fail of [false, true]) test(`explicit occurrence continuation fences delayed ${fail ? 'failure' : 'success'} after a newer page`, async () => {
  const wait = held<{ items: Occurrence[]; next: string | null }>();
  const pages = createRoutinePages(client({ async occurrences(input) { return input.cursor ? wait.promise : { items: [occurrence], next: 'runs' }; } }), () => {});
  await pages.refresh(); const more = pages.moreOccurrences(id); await pages.filter(true); const before = pages.getSnapshot();
  if (fail) wait.reject(new Error()); else wait.resolve({ items: [{ ...occurrence, occurrenceId: other }], next: 'old' });
  await more; assert.equal(pages.getSnapshot(), before);
});
test('malformed pages and unknown/mismatched saved destinations cannot restore old rows or claim empty success', async () => {
  for (const raw of [null, {}, { items: [], next: '' }, { items: [], next: null, extra: true }, { items: Array.from({ length: 17 }, () => routine), next: null }]) {
    const pages = createRoutinePages(client({ async routinesFiltered() { return raw as Awaited<ReturnType<Client['routinesFiltered']>>; } }), () => {});
    await pages.filter(true); assert.equal(pages.getSnapshot().status, 'unavailable'); assert.equal(pages.getSnapshot().page, null);
  }
  const pages = createRoutinePages(client({ async routine() { throw new Error('not_found'); } }), () => {});
  await pages.filter(true); await pages.navigate(other); assert.equal(pages.getSnapshot().activeOnly, false); assert.equal(pages.getSnapshot().page, null); assert.equal(pages.getSnapshot().status, 'unavailable');
  const mismatch = createRoutinePages(client(), () => {}); await mismatch.navigate(id, other); assert.equal(mismatch.getSnapshot().status, 'unavailable'); assert.equal(mismatch.getSnapshot().page, null);
});


for (const fail of [false, true]) test(`older same-cursor occurrence ${fail ? 'failure' : 'success'} cannot overwrite a newer successful continuation`, async () => {
  const older = held<{ items: Occurrence[]; next: string | null }>(); let reads = 0;
  const pages = createRoutinePages(client({ async occurrences(input) {
    if (!input.cursor) return { items: [occurrence], next: 'runs' };
    return ++reads === 1 ? older.promise : { items: [{ ...occurrence, occurrenceId: other }], next: null };
  } }), () => {});
  await pages.refresh(); const pending = pages.moreOccurrences(id); await pages.moreOccurrences(id);
  const confirmed = pages.getSnapshot(); assert.equal(confirmed.occurrencesUnavailable, false); assert.equal(confirmed.occurrenceNext[id], null);
  assert.deepEqual(confirmed.occurrences.map(o => o.occurrenceId), [id, other]);
  if (fail) older.reject(new Error('obsolete read')); else older.resolve({ items: [occurrence], next: 'obsolete' });
  await pending; assert.equal(pages.getSnapshot(), confirmed);
});
test('successful same-cursor occurrence retries clear only their own failure', async () => {
  const failed = new Set([id, other]);
  const pages = createRoutinePages(client({ async routinesFiltered() { return { items: [routine, { ...routine, routineId: other }], next: null }; }, async occurrences(input) {
    if (!input.cursor) return { items: [], next: 'runs' };
    if (failed.has(input.routineId)) throw new Error('read failed');
    return { items: [{ ...occurrence, routineId: input.routineId }], next: null };
  } }), () => {});
  await pages.refresh(); await pages.moreOccurrences(id); await pages.moreOccurrences(other);
  assert.equal(pages.getSnapshot().occurrencesUnavailable, true);
  failed.delete(id); await pages.moreOccurrences(id);
  assert.equal(pages.getSnapshot().occurrencesUnavailable, true); assert.equal(pages.getSnapshot().occurrenceNext[id], null);
  assert.equal(pages.getSnapshot().occurrenceNext[other], 'runs');
  failed.delete(other); await pages.moreOccurrences(other);
  assert.equal(pages.getSnapshot().occurrencesUnavailable, false); assert.equal(pages.getSnapshot().occurrenceNext[other], null);
  assert.deepEqual(pages.getSnapshot().occurrences.map(o => o.routineId), [id, other]);
});
test('older occurrence success cannot replace a newer failed read with the same cursor', async () => {
  const older = held<{ items: Occurrence[]; next: string | null }>(); let reads = 0;
  const pages = createRoutinePages(client({ async occurrences(input) {
    if (!input.cursor) return { items: [occurrence], next: 'runs' };
    if (++reads === 1) return older.promise;
    throw new Error('newer read failed');
  } }), () => {});
  await pages.refresh(); const pending = pages.moreOccurrences(id); await pages.moreOccurrences(id);
  const failed = pages.getSnapshot(); assert.equal(failed.occurrencesUnavailable, true);
  older.resolve({ items: [{ ...occurrence, occurrenceId: other }], next: null }); await pending;
  assert.equal(pages.getSnapshot(), failed); assert.equal(failed.occurrenceNext[id], 'runs');
});
