import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { InboxFilteredRequestSchema } from '@wivyn/contracts';
import { inboxFilteredRequest } from './inbox-filter-service.js';

const request = () => InboxFilteredRequestSchema.parse({ schemaVersion: 10, id: randomUUID(), operation: 'inbox_page_filtered', input: {} });
test('private filtered read validates delegation and fixed safe failures without any write permission', async () => {
  const input = request(); let reads = 0;
  const reader = { proactive: {
    check(write: boolean) { assert.equal(write, false); },
    inbox: () => ({ async filteredPage(query: unknown) { reads++; assert.deepEqual(query, { hidden: false, unreadOnly: false, limit: 16 }); return { items: [], next: null }; } }),
  } };
  assert.deepEqual(await inboxFilteredRequest(reader, input), { schemaVersion: 10, id: input.id, kind: 'inbox_page_filtered', value: { items: [], next: null } });
  assert.equal(reads, 1);
  for (const error of [new Error('/private/storage/detail'), { code: '/private/diagnostic' }, { code: 'corrupt_store' }, { code: 'cursor_expired' }]) {
    const failing = { proactive: { check() {}, inbox: () => ({ async filteredPage(): Promise<never> { throw error; } }) } };
    const reply = await inboxFilteredRequest(failing, input);
    assert.deepEqual(reply, { schemaVersion: 10, id: input.id, kind: 'error', code: 'code' in error && typeof error.code === 'string' && ['corrupt_store', 'cursor_expired'].includes(error.code) ? error.code : 'runtime_unavailable' });
  }
  await assert.rejects(inboxFilteredRequest(reader, { ...input, extra: true })); assert.equal(reads, 1);
});
test('malformed page replies are unavailable and a failed private guard never delegates', async () => {
  const input = request(); let reads = 0;
  const denied = { proactive: { check() { throw { code: 'policy_denied' }; }, inbox() { reads++; throw new Error(); } } };
  assert.deepEqual(await inboxFilteredRequest(denied, input), { schemaVersion: 10, id: input.id, kind: 'error', code: 'policy_denied' }); assert.equal(reads, 0);
  const malformed = { proactive: { check() {}, inbox: () => ({ async filteredPage() { return { items: [], next: '' }; } }) } };
  assert.deepEqual(await inboxFilteredRequest(malformed, input), { schemaVersion: 10, id: input.id, kind: 'error', code: 'runtime_unavailable' });
});
