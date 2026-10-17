import assert from 'node:assert/strict';
import test from 'node:test';
import { createInboxPages } from './page-controller.js';
import type { InboxPageState } from './page-controller.js';
function held() { let resolve!: (value: unknown) => void, reject!: (error: Error) => void; const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const empty = { items: [], next: null };
for (const failure of [false, true]) test(`filter generations fence late ${failure ? 'failure' : 'success'} and clear incompatible pages before awaits`, async () => {
  const a = held(), b = held(); let calls = 0;
  const pages = createInboxPages(() => ++calls === 1 ? a.promise : b.promise, () => {});
  const first = pages.refresh(), second = pages.filter(false, true);
  assert.deepEqual(pages.getSnapshot(), { hidden: false, unreadOnly: true, status: 'loading', page: null });
  b.resolve(empty); await second; const before = pages.getSnapshot();
  if (failure) a.reject(new Error('/private')); else a.resolve({ items: [], next: 'obsolete' });
  await first; assert.equal(pages.getSnapshot(), before);
});
test('empty continuation is explicit, failed reads differ from empty and refresh starts at the beginning', async () => {
  const calls: unknown[] = []; let response: unknown = { items: [], next: 'signed' }, fail = false;
  const pages = createInboxPages(async input => { calls.push(input); if (fail) throw new Error(); return response; }, () => {});
  await pages.filter(true, true); assert.equal(calls.length, 1); assert.equal(pages.getSnapshot().page?.next, 'signed');
  response = empty; await pages.next(); assert.deepEqual(calls[1], { hidden: true, unreadOnly: true, limit: 16, cursor: 'signed' });
  fail = true; await pages.refresh(); assert.equal(pages.getSnapshot().status, 'unavailable'); assert.deepEqual(pages.getSnapshot().page, empty);
  await pages.filter(false, true); assert.equal(pages.getSnapshot().page, null); assert.equal(pages.getSnapshot().status, 'unavailable');
  fail = false; await pages.refresh(); assert.equal(pages.getSnapshot().status, 'ready'); assert.deepEqual(calls.at(-1), { hidden: false, unreadOnly: true, limit: 16 });
});
test('decision invalidation and confirmed refresh fence old pages; unmount fences all publications', async () => {
  const old = held(), confirmed = held(), last = held(); let calls = 0; const publications: InboxPageState[] = [];
  const pages = createInboxPages(() => [old, confirmed, last][calls++]!.promise, state => publications.push(state));
  const read = pages.refresh(); pages.invalidateReads(); const refresh = pages.refresh();
  confirmed.resolve(empty); await refresh; const before = pages.getSnapshot(); old.resolve({ items: [], next: 'old' }); await read;
  assert.equal(pages.getSnapshot(), before);
  const pending = pages.filter(true, true); pages.dispose(); const count = publications.length;
  last.reject(new Error()); await pending; await pages.refresh(); assert.equal(publications.length, count); assert.equal(calls, 3);
});
test('malformed or filter-incompatible replies fail without publishing fabricated success', async () => {
  for (const raw of [null, {}, { items: [], next: '' }, { items: [], next: null, extra: true }]) {
    const pages = createInboxPages(async () => raw, () => {}); await pages.refresh();
    assert.equal(pages.getSnapshot().status, 'unavailable'); assert.equal(pages.getSnapshot().page, null);
  }
});

test('a later filter fences a delayed refresh failure and matching-state refresh never clears independent selection/result', async () => {
  const { createInboxSelection } = await import('./result-selection.js');
  const id = '12345678-1234-4234-8234-123456789abc';
  const item: import('@wivyn/contracts').InboxItem = { itemId: id, eventId: id, conversationId: id, taskId: id, routineId: null,
    target: { kind: 'result', resultId: id }, createdAt: '2026-10-17T00:00:00.000Z', hidden: false, read: false };
  const result: import('@wivyn/contracts').TaskResult = { resultId: id, taskId: id, conversationId: id, requestId: id, routineId: null, occurrenceId: null,
    answer: 'Committed answer', committedAt: null, sources: [], sourcesKnown: false };
  const selected: unknown[] = [], answers: unknown[] = [];
  const selection = createInboxSelection({ async inboxItem() { return item; }, async result() { return result; } }, value => selected.push(value), value => answers.push(value));
  await selection.select(id); const selectedCount = selected.length, answerCount = answers.length;
  const wait = held(); let calls = 0;
  const pages = createInboxPages(async () => ++calls === 1 ? { items: [item], next: null } : calls === 2 ? wait.promise : empty, () => {});
  await pages.refresh(); const failed = pages.refresh(); await pages.filter(true, true);
  wait.reject(new Error('late failure')); await failed;
  assert.equal(pages.getSnapshot().status, 'ready'); assert.equal(pages.getSnapshot().hidden, true);
  assert.equal(selected.length, selectedCount); assert.equal(answers.length, answerCount); assert.equal(selected.at(-1), item);
  assert.deepEqual(answers.at(-1), { status: 'ready', result });
  // A fabricated filter-incompatible row must not become a successful page.
  const wrong = createInboxPages(async () => ({ items: [{ ...item, read: true }], next: null }), () => {});
  await wrong.filter(false, true); assert.equal(wrong.getSnapshot().status, 'unavailable'); assert.equal(wrong.getSnapshot().page, null);
});

for (const fail of [false, true]) test(`disposed lifetime cannot revive from late ${fail ? 'failure' : 'success'} after activation`, async () => {
  const old = held(); let calls = 0; const publications: InboxPageState[] = [];
  const pages = createInboxPages(() => ++calls === 1 ? old.promise : Promise.resolve(empty), value => publications.push(value));
  const initial = pages.refresh(); pages.dispose(); pages.activate(); await pages.refresh();
  const current = pages.getSnapshot(), count = publications.length;
  if (fail) old.reject(new Error()); else old.resolve({ items: [], next: 'obsolete' });
  await initial; assert.equal(pages.getSnapshot(), current); assert.equal(publications.length, count);
});
