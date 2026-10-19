import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManualConfiguration, allowanceFields, validateAllowance } from './manual-configuration.js';
const defaults = { modelRequests: 8, toolCalls: 16, durationMs: 600000 };
const a = { id: '11111111-1111-4111-8111-111111111111', label: 'Same label' };
const b = { id: '22222222-2222-4222-8222-222222222222', label: 'Same label' };
const source = { conversationId: '33333333-3333-4333-8333-333333333333', content: '  Exact instructions 中文  ', retryOf: null };
const fields = { modelRequests: '3', toolCalls: '0', durationMs: '12345' };
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test('manual review captures a chosen subset and exact nondefault allowance, never the hardcoded full/default selection', async () => {
  const c = createManualConfiguration(async () => [b, a], defaults, source);
  await c.refresh(); c.toggle(b.id, false);
  for (const key of allowanceFields) c.field(key, fields[key]);
  const review = c.review(); assert.ok(review);
  assert.deepEqual(review.capabilities, [a]); assert.deepEqual(review.budget, { modelRequests: 3, toolCalls: 0, durationMs: 12345 });
  assert.equal(review.content, 'Exact instructions 中文'); assert.equal(review.conversationId, source.conversationId);
  assert.ok(Object.isFrozen(review)); assert.ok(Object.isFrozen(review.capabilities[0]));
  c.toggle(a.id, false); c.field('modelRequests', '9'); await c.refresh();
  assert.deepEqual(c.state().review, review); assert.equal(review.budget.modelRequests, 3);
  c.edit(); await c.refresh(); c.toggle(a.id, false); const empty = c.review(); assert.ok(empty); assert.deepEqual(empty.capabilities, []);
  assert.notEqual(empty.taskId, review.taskId); assert.notEqual(empty.requestId, review.requestId);
});

test('each allowance bound, immediately outside it, blanks, nonfinite and fractional input rejects without conversion', () => {
  for (const [key, min, max] of [['modelRequests', 1, 32], ['toolCalls', 0, 128], ['durationMs', 1000, 3600000]] as const) {
    for (const valid of [String(min), String(max)]) assert.equal(validateAllowance({ ...fields, [key]: valid }).errors[key], undefined);
    for (const invalid of ['', ' ', 'NaN', 'Infinity', '-Infinity', '1.5', String(min - 1), String(max + 1)]) {
      const result = validateAllowance({ ...fields, [key]: invalid }); assert.ok(result.errors[key], `${key}: ${invalid}`); assert.equal(result.budget, null);
    }
  }
});

test('direct controller activation cannot review invalid text and correction clears field error without default substitution', async () => {
  const c = createManualConfiguration(async () => [], defaults, source); await c.refresh();
  for (const key of allowanceFields) {
    c.field(key, ''); assert.equal(c.review(), null); assert.equal(c.state().fields[key], ''); assert.ok(c.state().errors[key]);
    c.field(key, fields[key]); assert.equal(c.state().errors[key], undefined);
  }
  assert.deepEqual(c.review()!.budget, { modelRequests: 3, toolCalls: 0, durationMs: 12345 });
});

test('refresh preserves empty/subset choices and stable UUID order; removed or relabelled selections require deliberate removal', async () => {
  let choices = [b, a]; const c = createManualConfiguration(async () => choices, defaults, source); await c.refresh();
  c.toggle(a.id, false); c.toggle(b.id, false); choices = [a, b, { ...a, id: '44444444-4444-4444-8444-444444444444' }]; await c.refresh();
  assert.deepEqual(c.state().selected, []); c.toggle(a.id, true); c.toggle(b.id, true);
  choices = [b, a]; await c.refresh(); assert.deepEqual(c.review()!.capabilities, [a, b]); c.edit();
  choices = [{ ...a, label: 'Changed' }]; await c.refresh(); assert.equal(c.review(), null);
  assert.deepEqual(c.state().selected, [a, b]); c.toggle(a.id, false); c.toggle(b.id, false);
  assert.deepEqual(c.review()!.capabilities, []);
});

test('failed discovery differs from empty and late successes/failures cannot replace current discovery or a frozen review', async () => {
  const first = deferred<typeof a[]>(); let next = first; const c = createManualConfiguration(() => next.promise, defaults, source);
  const old = c.refresh(); const current = deferred<typeof a[]>(); next = current; const fresh = c.refresh(); current.resolve([a]); await fresh;
  next = deferred(); const failing = c.refresh(); next.reject(new Error('private details')); await failing;
  assert.equal(c.state().status, 'unavailable'); assert.equal(c.review(), null); assert.deepEqual(c.state().choices, [a]);
  next = deferred(); const recovery = c.refresh(); next.resolve([b, a]); await recovery;
  const review = c.review()!; first.resolve([b]); await old;
  assert.deepEqual(review.capabilities, [a]); assert.equal(c.state().status, 'ready');
  assert.equal(c.state().review, review);
});

test('origin, continuation, cancel, disconnect and disposed lifetime fence obsolete replies', async () => {
  for (const transition of ['begin', 'cancel', 'disconnect', 'dispose'] as const) {
    const held = deferred<typeof a[]>(); const c = createManualConfiguration(() => held.promise, defaults, source); const pending = c.refresh();
    if (transition === 'begin') c.begin({ ...source, conversationId: b.id, retryOf: a.id });
    if (transition === 'cancel') c.cancel();
    if (transition === 'disconnect') c.connection(false);
    if (transition === 'dispose') c.dispose();
    const before = c.state(); held.resolve([a, b]); await pending; assert.equal(c.state(), before);
  }
});

test('separate continuation freezes original source/instructions/link with fresh current authority and allowance', async () => {
  const c = createManualConfiguration(async () => [a, b], defaults, source); await c.refresh(); const first = c.review()!;
  c.begin({ ...source, content: 'Saved exact instructions', retryOf: a.id }); await c.refresh(); c.toggle(b.id, false); c.field('durationMs', '1001');
  const linked = c.review()!; assert.equal(linked.retryOf, a.id); assert.equal(linked.content, 'Saved exact instructions');
  assert.equal(linked.conversationId, source.conversationId); assert.notEqual(linked.taskId, first.taskId); assert.notEqual(linked.requestId, first.requestId);
  assert.equal(linked.budget.durationMs, 1001); assert.deepEqual(linked.capabilities, [a]);
});

test('old failures cannot invalidate newer success; duplicate UUIDs fail closed and saved window choices survive a new mounted controller', async () => {
  const first = deferred<typeof a[]>(); let next: Promise<typeof a[]> = first.promise;
  const c = createManualConfiguration(() => next, defaults, source); const old = c.refresh();
  next = Promise.resolve([b, a]); await c.refresh(); c.toggle(b.id, false); c.field('durationMs', '1001');
  first.reject(new Error('private obsolete failure')); await old; assert.equal(c.state().status, 'ready');
  const saved = c.state(); c.dispose();
  const remount = createManualConfiguration(async () => [b, a], defaults, source, saved); await remount.refresh();
  assert.deepEqual(remount.state().selected, [a]); assert.equal(remount.state().fields.durationMs, '1001');
  const independent = createManualConfiguration(async () => [b], defaults, { ...source, conversationId: b.id }, saved); await independent.refresh();
  assert.deepEqual(independent.state().selected, [b]); assert.equal(independent.state().fields.durationMs, '600000');
  const duplicate = createManualConfiguration(async () => [a, a], defaults, source); await duplicate.refresh();
  assert.equal(duplicate.state().status, 'unavailable'); assert.equal(duplicate.review(), null);
});

test('removing an unavailable saved pair clears it without selecting a changed replacement or altering the prior review', async () => {
  let choices = [a]; const c = createManualConfiguration(async () => choices, defaults, source);
  await c.refresh(); const reviewed = c.review()!;
  c.edit(); choices = [{ ...a, label: 'Replacement with same UUID' }]; await c.refresh();
  const obsolete = () => c.state().selected.filter(saved => !c.state().choices.some(current => current.id === saved.id && current.label === saved.label));
  assert.deepEqual(obsolete(), [a]); assert.equal(c.review(), null);
  c.toggle(a.id, false);
  assert.deepEqual(obsolete(), [], 'the unavailable checkbox row disappears immediately after deliberate removal');
  assert.deepEqual(c.state().selected, []); assert.deepEqual(c.review()!.capabilities, []);
  assert.deepEqual(reviewed.capabilities, [a], 'a changed label and explicit removal cannot rewrite old reviewed authority');
});

test('stable maximum-size discovery preserves a rejected review draft; genuinely replaced UUIDs still require reconfiguration', async () => {
  let choices = Array.from({ length: 64 }, () => ({ id: crypto.randomUUID(), label: '\u0001'.repeat(120) }));
  const c = createManualConfiguration(async () => choices, defaults, { ...source, content: '\u0001'.repeat(8000) });
  await c.refresh(); const reviewed = c.review()!;
  assert.equal(reviewed.capabilities.length, 64);
  // Definite custody preflight refusal returns to editing and refreshes discovery.
  c.edit(); await c.refresh();
  assert.equal(c.state().message, ''); assert.deepEqual(c.state().selected, reviewed.capabilities);
  assert.equal(c.state().source.content, reviewed.content);
  choices = choices.map(choice => ({ ...choice, id: crypto.randomUUID() })); await c.refresh();
  assert.match(c.state().message, /Selected capabilities changed or are unavailable/); assert.equal(c.review(), null);
  assert.deepEqual(c.state().selected, reviewed.capabilities, 'real identity changes stay visible rather than being silently replaced');
});

test('precision-losing fractions, boundary rounding and exponent underflow never produce an integer review', async () => {
  const c = createManualConfiguration(async () => [], defaults, source); await c.refresh();
  const invalid = {
    modelRequests: ['0.99999999999999999', '1.0000000000000001', '32.000000000000001', '0x10', '1e1'],
    toolCalls: ['-0.00000000000000001', '0.00000000000000001', '128.00000000000001', '1e-9999', '-1e-9999', `0.${'0'.repeat(330)}1`],
    durationMs: ['999.99999999999999', '1000.00000000000001', '3600000.0000000001', '1e-9999'],
  };
  for (const key of allowanceFields) {
    for (const text of invalid[key]) {
      c.field(key, text);
      assert.equal(c.review(), null, `${key} must reject exact text ${text}`);
      assert.equal(c.state().fields[key], text); assert.match(c.state().errors[key]!, /Enter a whole number from/);
    }
    c.field(key, fields[key]); assert.equal(c.state().errors[key], undefined);
  }
  assert.deepEqual(c.review()!.budget, { modelRequests: 3, toolCalls: 0, durationMs: 12345 });
});

test('authoritative local resets retire a frozen review during disconnect; reconnect permits a fresh configuration without remount', async () => {
  for (const reset of ['begin', 'restore', 'edit'] as const) {
    const held = deferred<typeof a[]>(); let discover = Promise.resolve([a]); let calls = 0;
    const c = createManualConfiguration(() => { calls++; return discover; }, defaults, source);
    await c.refresh(); c.toggle(a.id, false); c.field('durationMs', '1001');
    const ordinary = c.state(); discover = held.promise; const stale = c.refresh();
    const original = c.review(); assert.equal(original, null, 'discovery still loading');
    held.resolve([a]); await stale; const reviewed = c.review()!;
    c.connection(false);
    if (reset === 'begin') c.begin({ ...source, content: '' });
    if (reset === 'restore') c.restore(ordinary, source);
    if (reset === 'edit') c.edit();
    assert.equal(c.state().review, null, reset);
    assert.equal(c.state().status, 'unavailable');
    await c.refresh(); assert.equal(calls, 2, 'disconnected reset cannot discover or send work');
    c.content('Offline edit'); c.field('durationMs', '1002'); assert.equal(c.review(), null);
    assert.notEqual(c.state().source.content, 'Offline edit'); assert.notEqual(c.state().fields.durationMs, '1002');
    c.connection(true); discover = Promise.resolve([a]); await c.refresh();
    c.content('Next task'); c.field('durationMs', '1003'); c.toggle(a.id, false);
    const next = c.review()!; assert.ok(next, reset);
    assert.equal(next.content, 'Next task'); assert.equal(next.budget.durationMs, 1003); assert.deepEqual(next.capabilities, []);
    assert.notEqual(next.taskId, reviewed.taskId); assert.notEqual(next.requestId, reviewed.requestId);
    assert.equal(reviewed.budget.durationMs, 1001); assert.deepEqual(reviewed.capabilities, []);
  }
});
