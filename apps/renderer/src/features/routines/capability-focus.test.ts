import assert from 'node:assert/strict';
import test from 'node:test';
import { createCapabilityRef, restoreCapabilityFocus } from './capability-focus.js';
function fixture() {
  const body = {}, doc = { body, activeElement: body as unknown };
  const calls: unknown[] = []; let queued: HTMLInputElement | null = null;
  const old = { ownerDocument: doc } as unknown as HTMLInputElement;
  const refresh = { ownerDocument: doc, isConnected: true, tabIndex: 0, closest: () => null, matches: () => false,
    getClientRects: () => [{}], focus: (options: unknown) => { calls.push(options); doc.activeElement = refresh; } };
  const ref = createCapabilityRef(node => { queued = node; }); ref(old);
  return { old, doc, calls, ref, refresh, queued: () => queued };
}
for (const transition of ['removed', 'replaced', 'relabelled']) test(`focused current capability ${transition} captures retirement and restores enabled Refresh only after rendering`, () => {
  const f = fixture(); f.doc.activeElement = f.old; f.ref(null);
  assert.deepEqual(f.calls, [], 'ref detachment cannot focus a not-yet-rendered replacement'); assert.equal(f.queued(), f.old);
  f.doc.activeElement = f.doc.body; restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, false);
  assert.deepEqual(f.calls, [{ preventScroll: true }]); assert.equal(f.doc.activeElement, f.refresh);
});
for (const move of ['other', 'blur']) test(`deliberate focus ${move} during held discovery cannot be stolen when the prior checkbox retires`, () => {
  const f = fixture(); f.doc.activeElement = f.old;
  f.doc.activeElement = move === 'other' ? {} : f.doc.body; f.ref(null);
  assert.equal(f.queued(), null); restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, false); assert.deepEqual(f.calls, []);
});
test('post-detachment owner movement and disabled, hidden or detached refresh controls refuse restoration', () => {
  for (const reason of ['moved', 'disabled', 'hidden', 'detached']) {
    const f = fixture(); f.doc.activeElement = f.old; f.ref(null); f.doc.activeElement = reason === 'moved' ? {} : f.doc.body;
    if (reason === 'hidden') f.refresh.getClientRects = () => [];
    if (reason === 'detached') f.refresh.isConnected = false;
    restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, reason === 'disabled'); assert.deepEqual(f.calls, []);
  }
});
