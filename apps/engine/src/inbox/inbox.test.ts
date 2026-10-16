import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import type { TaskResult, TaskSummary } from '@wivyn/contracts';
import type { DurableEvent, InboxModulePorts, PrivateCoordinator } from '../proactive-contracts/ports.js';
import { providerFromEnvironment } from '../provider.js';
import { createInboxService } from './service.js';
import { InboxManifest, InboxRows, hasInboxHistory, manifest, row } from './store.js';

const origin = randomUUID();
const at = '2026-10-16T06:00:00.000Z';
const Journal = defineDoc<{ tasks: DurableEvent[]; routines: DurableEvent[] }>({ kind: 'synthetic.c.journal', version: 1, scope: 'session', initial: () => ({ tasks: [], routines: [] }) });
function event(sequence: number, overrides: Partial<DurableEvent> = {}): DurableEvent {
  const routineId = randomUUID();
  return { sequence, eventId: randomUUID(), conversationId: origin, at, target: { kind: 'routine', routineId }, taskId: null, routineId, ...overrides };
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-inbox-c-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry: createRegistry(), models: providerFromEnvironment({}).models, onReport() {} }, context);
  let h = await open();
  const tasks = new Map<string, TaskSummary>();
  const results = new Map<string, TaskResult>();
  const sent: unknown[] = [];
  let coordinate: PrivateCoordinator = operation => operation();
  const ports = (): InboxModulePorts => ({ harness: h, coordinate: operation => coordinate(operation),
    sources: {
      async events({ source, after, limit }) {
        const rows = (await h.snapshot(Journal, context))?.[source] ?? [];
        const items = rows.filter(v => v.sequence > after).slice(0, limit);
        return { items, through: items.at(-1)?.sequence ?? after, more: rows.some(v => v.sequence > (items.at(-1)?.sequence ?? after)) };
      },
      task: async id => tasks.get(id) ?? null, result: async id => results.get(id) ?? null,
    }, notifications: { notify: async input => { sent.push(input); return 'sent'; } }, resident: { apply: async () => {}, quit: async () => {} },
  });
  return {
    get h() { return h; }, ports, tasks, results, sent,
    setCoordinate(value: PrivateCoordinator) { coordinate = value; },
    async append(source: 'tasks' | 'routines', events: DurableEvent[]) { await h.commit(async tx => { (await tx.doc(Journal))[source].push(...events); }, context); },
    async reopen() { await h.close(context); h = await open(); },
    async close() { await h.close(context); await rm(directory, { recursive: true, force: true }); },
  };
}

test('native SQLite: empty reads stay public; 105 committed facts survive absent UI, replay, pages, desired states and reopen', async () => {
  const f = await fixture();
  try {
    let service = createInboxService(f.ports());
    assert.deepEqual(await service.page({ hidden: false, limit: 16 }), { items: [], next: null });
    assert.deepEqual(await service.settings(), { enabled: false, notifications: false });
    await service.reconcile(); await service.setSettings({ enabled: false, notifications: false });
    assert.equal(await hasInboxHistory(f.h), false);
    const events = Array.from({ length: 105 }, (_, i) => event(i + 1));
    await f.append('routines', events);
    // A failed precommit cannot acknowledge facts. No renderer or Activity object exists.
    f.setCoordinate(async () => { throw new Error('private synthetic diagnostic'); });
    await assert.rejects(service.reconcile(), { message: 'runtime_unavailable' });
    assert.equal(await manifest(f.h), null);
    f.setCoordinate(op => op());
    await f.reopen(); service = createInboxService(f.ports()); await service.reconcile();
    assert.equal((await manifest(f.h))!.count, 105); assert.equal(f.sent.length, 0);
    await f.h.commit(async tx => { (await tx.doc(InboxManifest)).consumed.routines = 0; }, context);
    await service.reconcile(); assert.equal((await manifest(f.h))!.count, 105);
    const first = await service.page({ hidden: false, limit: 16 }); assert.ok(first.next);
    await f.append('routines', [event(106)]); await service.reconcile();
    const ids = first.items.map(v => v.itemId);
    let cursor: string | null = first.next;
    while (cursor) { const page = await service.page({ hidden: false, cursor, limit: 32 }); ids.push(...page.items.map(v => v.itemId)); cursor = page.next; }
    assert.equal(ids.length, 105); assert.equal(new Set(ids).size, 105);
    const decision = { itemId: events[0]!.eventId, read: true, hidden: true };
    await Promise.all([service.decide(decision), service.decide(decision)]);
    for (const e of events.slice(1, 32)) await service.decide({ ...decision, itemId: e.eventId });
    const filtered = await service.page({ hidden: false, limit: 16 }); assert.equal(filtered.items.length, 0); assert.ok(filtered.next);
    await f.reopen(); service = createInboxService(f.ports());
    assert.equal((await service.get({ itemId: decision.itemId })).read, true);
    assert.equal((await service.page({ hidden: true, limit: 32 })).items.length, 32);
    await assert.rejects(service.get({ itemId: decision.itemId, conversationId: randomUUID() }), { message: 'not_found' });
    await assert.rejects(service.get({ itemId: randomUUID() }), { message: 'not_found' });
    await assert.rejects(service.decide({ ...decision, revision: 1 } as typeof decision), { message: 'invalid_input' });
    await assert.rejects(service.page({ hidden: true, cursor: first.next!, limit: 16 }), { message: 'cursor_invalid' });
    await assert.rejects(service.page({ hidden: false, cursor: first.next! + 'x', limit: 16 }), { message: 'cursor_invalid' });
    await service.decide({ ...decision, read: false, hidden: false });
    assert.equal(await hasInboxHistory(f.h), true);
  } finally { await f.close(); }
});

test('committed results and independent Action/Routine approvals: safe bindings, no provisional completion, transaction rollback', async () => {
  const f = await fixture();
  try {
    const taskId = randomUUID(), resultId = randomUUID(), requestId = randomUUID();
    const result: TaskResult = { taskId, resultId, requestId, conversationId: origin, answer: '<script>synthetic</script>', committedAt: null, routineId: null, occurrenceId: null, sources: [], sourcesKnown: false };
    f.results.set(resultId, result);
    f.tasks.set(taskId, { taskId, requestId, conversationId: origin, preview: 'synthetic', status: 'running', reason: 'none', cancelRequested: false,
      resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const answer = event(1, { taskId, routineId: null, target: { kind: 'result', resultId } });
    await f.append('tasks', [answer]);
    const service = createInboxService(f.ports());
    await assert.rejects(service.reconcile(), { message: 'corrupt_store' });
    assert.equal(await hasInboxHistory(f.h), false);
    f.tasks.set(taskId, { ...f.tasks.get(taskId)!, status: 'completed', resultId });
    const proposalId = randomUUID();
    await f.append('tasks', [event(2, { taskId, routineId: null, target: { kind: 'action_approval', proposalId } })]);
    await f.append('routines', [event(1, { target: { kind: 'routine_proposal', proposalId } })]);
    await service.reconcile();
    assert.deepEqual(await service.result({ itemId: answer.eventId }), result);
    const items = (await service.page({ hidden: false, limit: 32 })).items;
    assert.deepEqual(new Set(items.map(v => v.target.kind)), new Set(['result', 'action_approval', 'routine_proposal']));
    assert.equal(JSON.stringify(items).includes('synthetic'), false);
    assert.equal((await service.get({ itemId: answer.eventId })).read, false);
    await service.target({ itemId: answer.eventId });
    assert.equal((await service.get({ itemId: answer.eventId })).read, false);
    // One conflicting later event rolls back an earlier new item in the same page.
    const fresh = event(3);
    await f.append('tasks', [fresh, { ...answer, sequence: 4, at: '2026-10-16T06:00:01.000Z' }]);
    await assert.rejects(service.reconcile(), { message: 'conflict' });
    assert.equal(await row(f.h, fresh.eventId), null);
    assert.equal((await manifest(f.h))!.consumed.tasks, 2);
    f.results.set(resultId, { ...result, conversationId: randomUUID() });
    await assert.rejects(service.result({ itemId: answer.eventId }), { message: 'not_found' });
  } finally { await f.close(); }
});

test('notification claim is durable before send; missing receipt is never resent; settings and sticky privacy survive restart', async () => {
  const f = await fixture();
  try {
    let service = createInboxService(f.ports());
    await f.append('routines', [event(1)]); await service.reconcile();
    await service.setSettings({ enabled: true, notifications: true });
    let commits = 0;
    // Empty journals, then claim commit, then fail the receipt commit after OS send.
    f.setCoordinate(async op => { if (++commits === 2) throw new Error('synthetic crash'); return op(); });
    await assert.rejects(service.reconcile(), { message: 'runtime_unavailable' });
    assert.equal(f.sent.length, 1);
    const item = (await service.page({ hidden: false, limit: 16 })).items[0]!;
    assert.equal((await row(f.h, item.itemId))!.notification, 'claimed');
    assert.deepEqual(f.sent[0], { itemId: item.itemId, title: 'Wivyn', body: 'A task update is available.' });
    await f.reopen(); f.setCoordinate(op => op()); service = createInboxService(f.ports());
    await service.reconcile(); assert.equal(f.sent.length, 1);
    assert.deepEqual(await service.settings(), { enabled: true, notifications: true });
    assert.equal((await service.get({ itemId: item.itemId })).read, false);
    await service.setSettings({ enabled: false, notifications: false });
    await service.decide({ itemId: item.itemId, read: true, hidden: true });
    assert.equal(await hasInboxHistory(f.h), true);
    await f.h.commit(async tx => { (await tx.doc(InboxRows, item.itemId, null)).row!.item.target = { kind: 'approval', proposalId: randomUUID() } as never; }, context);
    await assert.rejects(service.get({ itemId: item.itemId }), { message: 'corrupt_store' });
  } finally { await f.close(); }
});

test('cursor expiration, store binding, invalid page limits and corrupt manifest fail closed', async t => {
  const f = await fixture(), other = await fixture();
  try {
    await f.append('routines', [event(1), event(2)]);
    const service = createInboxService(f.ports()); await service.reconcile();
    const first = await service.page({ hidden: false, limit: 1 }); assert.ok(first.next);
    await assert.rejects(service.page({ hidden: false, limit: 33 }), { message: 'invalid_input' });
    await other.append('routines', [event(1), event(2)]);
    const second = createInboxService(other.ports()); await second.reconcile();
    await assert.rejects(second.page({ hidden: false, cursor: first.next!, limit: 1 }), { message: 'cursor_invalid' });
    const now = Date.now(); t.mock.method(Date, 'now', () => now + 900_001);
    await assert.rejects(service.page({ hidden: false, cursor: first.next!, limit: 1 }), { message: 'cursor_expired' });
    await f.h.commit(async tx => { (await tx.doc(InboxManifest)).count = -1; }, context);
    await assert.rejects(hasInboxHistory(f.h), { message: 'corrupt_store' });
  } finally { await f.close(); await other.close(); }
});

test('claim-before-send crash loses only OS hint; failed provider/attention and blocked/missed routine facts remain durable', async () => {
  const f = await fixture();
  try {
    const taskId = randomUUID();
    f.tasks.set(taskId, { taskId, requestId: randomUUID(), conversationId: origin, preview: 'failed synthetic task', status: 'failed', reason: 'native_failed', cancelRequested: false,
      resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const failed = event(10, { taskId, routineId: null, target: { kind: 'attention', taskId } });
    await f.append('tasks', [failed]);
    await f.append('routines', [event(10), event(20)]); // monotone sequences need not be contiguous
    let service = createInboxService(f.ports()); await service.reconcile();
    await service.setSettings({ enabled: false, notifications: true });
    f.setCoordinate(async operation => { await operation(); throw new Error('synthetic process stop after claim commit'); });
    await assert.rejects(service.reconcile(), { message: 'runtime_unavailable' });
    assert.equal(f.sent.length, 0); assert.equal((await row(f.h, failed.eventId))!.notification, 'claimed');
    await f.reopen(); f.setCoordinate(op => op()); service = createInboxService(f.ports());
    await service.reconcile(); assert.equal(f.sent.length, 2);
    assert.equal((await service.page({ hidden: false, limit: 32 })).items.length, 3);
    await service.reconcile(); assert.equal(f.sent.length, 2);
  } finally { await f.close(); }
});

test('source malformed page, binding mismatch and unavailable journal never advance consumer state', async () => {
  const f = await fixture();
  try {
    const base = f.ports();
    for (const reply of [
      { items: [event(1)], through: 2, more: false },
      { items: [], through: 0, more: true },
      { items: [event(2), event(1)], through: 1, more: false },
      { items: [event(1, { target: { kind: 'approval', proposalId: randomUUID() } as never })], through: 1, more: false },
    ]) {
      const service = createInboxService({ ...base, sources: { ...base.sources, events: async () => reply } });
      await assert.rejects(service.reconcile(), { message: 'corrupt_store' });
      assert.equal(await hasInboxHistory(f.h), false);
    }
    const service = createInboxService({ ...base, sources: { ...base.sources, events: async () => { throw new Error('private native/path/diagnostic'); } } });
    await assert.rejects(service.reconcile(), { message: 'runtime_unavailable' });
    assert.equal(await hasInboxHistory(f.h), false);
  } finally { await f.close(); }
});
test('present null family member is corruption, never silently repaired during event replay', async () => {
  const f = await fixture();
  try {
    const service = createInboxService(f.ports());
    await service.setSettings({ enabled: true, notifications: false });
    const value = event(1); await f.append('routines', [value]);
    await f.h.commit(async tx => { await tx.doc(InboxRows, value.eventId, null); }, context);
    await assert.rejects(service.reconcile(), { message: 'corrupt_store' });
    assert.equal((await manifest(f.h))!.consumed.routines, 0);
    assert.equal((await manifest(f.h))!.count, 0);
  } finally { await f.close(); }
});
