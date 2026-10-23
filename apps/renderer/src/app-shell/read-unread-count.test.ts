import assert from 'node:assert/strict';
import test from 'node:test';
import { InboxFilteredPageSchema, InboxItemSchema, type DesktopBridge } from '@wivyn/contracts';
import { readUnreadCount } from './read-unread-count';

const item = InboxItemSchema.parse({
  itemId: 'df764d80-deb8-42ac-99ee-30f77629105f', eventId: 'e7173a8f-28a4-4dd8-94a5-4577c881b82b',
  conversationId: '2143d1e6-df72-45f6-9c49-fd3c147c412b', taskId: null, routineId: null,
  target: { kind: 'result', resultId: 'd345883f-5a24-4438-a128-64f8453db254' },
  createdAt: '2026-10-23T12:00:00.000Z', read: false, hidden: false,
});
const page = (count: number, next: string | null) => InboxFilteredPageSchema.parse({
  items: Array.from({ length: count }, (_, index) => ({ ...item, itemId: `df764d80-deb8-42ac-99ee-${String(index).padStart(12, '0')}` })), next,
});
type InboxReader = Pick<DesktopBridge['proactive'], 'inboxFiltered'>;

test('unread count follows empty continuation pages and requests only visible unread items', async () => {
  const calls: Parameters<InboxReader['inboxFiltered']>[0][] = [];
  const inbox: InboxReader = {
    inboxFiltered: async input => {
      calls.push(input);
      return input.cursor ? page(3, null) : page(0, 'continued');
    },
  };
  assert.equal(await readUnreadCount(inbox, new AbortController().signal), 3);
  assert.deepEqual(calls, [
    { hidden: false, unreadOnly: true, limit: 32 },
    { hidden: false, unreadOnly: true, limit: 32, cursor: 'continued' },
  ]);
});

test('unread count totals every page until the final cursor, including exact zero', async () => {
  let calls = 0;
  const inbox: InboxReader = {
    inboxFiltered: async () => {
      calls += 1;
      return calls === 1 ? page(32, 'second') : page(7, null);
    },
  };
  assert.equal(await readUnreadCount(inbox, new AbortController().signal), 39);
  assert.equal(calls, 2);
  assert.equal(await readUnreadCount({ inboxFiltered: async () => page(0, null) }, new AbortController().signal), 0);
});

test('unread count stops once it can display 99+', async () => {
  let calls = 0;
  const inbox: InboxReader = { inboxFiltered: async () => { calls += 1; return page(32, `page-${calls}`); } };
  assert.equal(await readUnreadCount(inbox, new AbortController().signal), 100);
  assert.equal(calls, 4);
});

test('a later page failure rejects the entire unread count', async () => {
  const inbox: InboxReader = {
    inboxFiltered: async input => {
      if (input.cursor) throw new Error('runtime_unavailable');
      return page(3, 'second');
    },
  };
  await assert.rejects(readUnreadCount(inbox, new AbortController().signal), /runtime_unavailable/);
});

test('cancellation during a reply stops traversal before another cursor request', async () => {
  const controller = new AbortController();
  let calls = 0;
  const inbox: InboxReader = {
    inboxFiltered: async () => {
      calls += 1;
      controller.abort();
      return page(3, 'second');
    },
  };
  await assert.rejects(readUnreadCount(inbox, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('an already cancelled read makes no Inbox request', async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const inbox: InboxReader = { inboxFiltered: async () => { calls += 1; return page(0, null); } };
  await assert.rejects(readUnreadCount(inbox, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 0);
});
