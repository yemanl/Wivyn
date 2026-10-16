import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { InboxItem } from '@wivyn/contracts';
import { createNotificationAdapter, type NotificationHandle, type NotificationStatus } from './notifications.js';
const item: InboxItem = { itemId: randomUUID(), eventId: randomUUID(), conversationId: randomUUID(), taskId: null, routineId: null,
  target: { kind: 'action_approval', proposalId: randomUUID() }, createdAt: '2026-10-16T06:00:00.000Z', read: false, hidden: false };
function fixture(failOnShow = false) {
  const handles: { listeners: Map<string, () => void>; shown: number; closed: number }[] = [];
  const options: unknown[] = [], navigated: InboxItem[] = [], statuses: NotificationStatus[] = [];
  let capability: 'available' | 'unsupported' | 'permission_denied' = 'available';
  let resolve: (id: string) => Promise<InboxItem | null> = async () => item;
  const adapter = createNotificationAdapter({
    capability: () => capability, status: value => statuses.push(value), resolve: id => resolve(id), navigate: value => navigated.push(value),
    create(value): NotificationHandle {
      options.push(value); const handle = { listeners: new Map<string, () => void>(), shown: 0, closed: 0 }; handles.push(handle);
      return { on(name, cb) { handle.listeners.set(name, cb); }, off(name) { handle.listeners.delete(name); }, show() { handle.shown++; if (failOnShow) handle.listeners.get('failed')?.(); }, close() { handle.closed++; } };
    },
  });
  return { adapter, handles, options, navigated, statuses, setCapability(value: typeof capability) { capability = value; }, setResolve(value: typeof resolve) { resolve = value; } };
}
const input = { itemId: item.itemId, title: 'Wivyn' as const, body: 'A task update is available.' as const };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
test('explicit notification opt-in, generic OS text, visible capability degradation; no state/approval side effects', async () => {
  const f = fixture();
  assert.equal(await f.adapter.notify(input), 'unavailable'); assert.equal(f.handles.length, 0);
  f.adapter.setEnabled(true);
  for (const capability of ['unsupported', 'permission_denied'] as const) {
    f.setCapability(capability); assert.equal(await f.adapter.notify(input), 'unavailable'); assert.equal(f.statuses.at(-1), capability);
  }
  f.setCapability('available'); assert.equal(await f.adapter.notify(input), 'sent');
  assert.deepEqual(f.options, [{ title: 'Wivyn', body: 'A task update is available.' }]);
  f.adapter.setEnabled(true); assert.equal(f.handles[0]!.listeners.size, 3);
  const click = f.handles[0]!.listeners.get('click')!;
  click(); click(); await tick();
  assert.deepEqual(f.navigated, [item]); assert.equal(f.navigated[0]!.read, false);
  assert.equal(f.handles[0]!.listeners.size, 0);
  await assert.rejects(f.adapter.notify({ ...input, body: 'private answer/path' } as never), /invalid_input/);
  f.adapter.dispose();
});
test('expired/unknown/malformed destinations fail safe; pending clicks cannot navigate after disabling or disposing', async () => {
  for (const result of [null, { ...item, itemId: randomUUID() }, { ...item, target: { kind: 'approval', proposalId: randomUUID() } }]) {
    const f = fixture(); f.adapter.setEnabled(true); f.setResolve(async () => result as InboxItem | null);
    await f.adapter.notify(input); f.handles[0]!.listeners.get('click')!(); await tick();
    assert.equal(f.navigated.length, 0); assert.equal(f.statuses.at(-1), 'target_unavailable'); f.adapter.dispose();
  }
  for (const dispose of [false, true]) {
    const f = fixture(); f.adapter.setEnabled(true);
    let finish: (value: InboxItem) => void = () => {};
    f.setResolve(() => new Promise(resolve => { finish = resolve; }));
    await f.adapter.notify(input); f.handles[0]!.listeners.get('click')!();
    await Promise.resolve(); // Let the authorized lookup start before opt-out/dispose.
    if (dispose) f.adapter.dispose(); else { f.adapter.setEnabled(false); f.adapter.setEnabled(true); }
    finish(item); await tick(); assert.equal(f.navigated.length, 0);
  }
});
test('synchronous OS failure remains visible and cannot be reported as sent', async () => {
  const f = fixture(true); f.adapter.setEnabled(true);
  assert.equal(await f.adapter.notify(input), 'unavailable');
  assert.equal(f.statuses.at(-1), 'failed'); assert.equal(f.handles[0]!.listeners.size, 0);
  f.adapter.dispose();
});

test('notification listeners/resources bounded and cleaned after OS failure, opt-out and disposal', async () => {
  const f = fixture(); f.adapter.setEnabled(true);
  for (let i = 0; i < 40; i++) await f.adapter.notify(input);
  assert.equal(f.handles.filter(h => h.listeners.size).length, 32);
  f.handles.at(-1)!.listeners.get('failed')!(); assert.equal(f.statuses.at(-1), 'failed');
  f.adapter.setEnabled(false); assert.ok(f.handles.every(h => h.listeners.size === 0 && h.closed === 1));
  f.adapter.dispose(); f.adapter.dispose(); assert.equal(await f.adapter.notify(input), 'unavailable');
});
test('synchronous navigation lookup errors are sanitized without escaping the OS click handler', async () => {
  const f = fixture(); f.adapter.setEnabled(true);
  f.setResolve(() => { throw new Error('synthetic private runtime diagnostic'); });
  await f.adapter.notify(input);
  assert.doesNotThrow(() => f.handles[0]!.listeners.get('click')!());
  await tick(); assert.equal(f.statuses.at(-1), 'target_unavailable'); assert.equal(f.navigated.length, 0);
  f.adapter.dispose();
});
