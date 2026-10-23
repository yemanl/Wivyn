import { Input } from '../../components/ui/input.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Routine } from '@wivyn/contracts';
import { RoutineEditor } from './RoutineEditor.js';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
const routine: Routine = { routineId: randomUUID(), conversationId: randomUUID(), revision: 2, title: 'Exact plan', content: 'Synthetic instructions', capabilities: [], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' }, status: 'paused', nextAt: null, confirmedAt: '2026-10-20T00:00:00.000Z' };
const { conversationId, title, content, capabilities, budget: savedBudget, schedule } = routine;
const definition = { conversationId, title, content, capabilities, budget: savedBudget, schedule };
const fields = { modelRequests: '8', toolCalls: '16', durationMs: '600000' };
type Node = { type?: unknown; props?: { children?: unknown; value?: unknown; onChange?: (e: { target: { value: string } }) => void } };
function nodes(value: unknown): Node[] { if (Array.isArray(value)) return value.flatMap(nodes); if (!value || typeof value !== 'object') return []; const node = value as Node; return [node, ...nodes(node.props?.children)]; }
test('routine tool allowance clearing emits original text without converting blank into zero', () => {
  let tree!: ReturnType<typeof RoutineEditor>; const numeric: unknown[] = [], raw: unknown[] = [];
  const props = { value: definition, fields, busy: false, onChange: (v: unknown) => numeric.push(v), onField: (key: string, text: string) => raw.push([key, text]), onPropose() {} };
  function Capture() { tree = RoutineEditor(props); return tree; } renderToStaticMarkup(createElement(Capture));
  nodes(tree).find(n => n.type === Input && (n.props?.value === 16 || n.props?.value === '16'))!.props!.onChange!({ target: { value: '' } });
  assert.deepEqual(numeric, []); assert.deepEqual(raw, [['toolCalls', '']]);
});
test('production review refuses precision-losing raw input even when previous numeric budget is valid', async () => {
  const session = createRepairSession(); let sends = 0;
  const controller = createRoutineRepair({ async capabilities() { return []; }, async propose() { sends++; throw new Error('Unexpected write'); }, async proposal() { throw new Error('Unexpected lookup'); } }, session, () => {});
  controller.open(routine); await controller.refresh();
  const draft = { ...session.draft()!, fields: { ...fields, modelRequests: '1.0000000000000001' } }; session.set(draft);
  assert.equal(controller.canReview(), false); assert.equal(controller.review(), null); assert.equal(sends, 0);
});

const keys = ['modelRequests', 'toolCalls', 'durationMs'] as const;
const limits = { modelRequests: [1, 32], toolCalls: [0, 128], durationMs: [1000, 3600000] } as const;
function fixture() {
  const session = createRepairSession(), sent: Parameters<Parameters<typeof createRoutineRepair>[0]['propose']>[0][] = [];
  let failure = ''; let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }); let hold = false;
  const client = { async capabilities() { if (hold) await held; return []; }, async propose(input: typeof sent[number]) { sent.push(input); if (hold) await held; if (failure) throw new Error(failure); return { ...input, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' }; }, async proposal({ proposalId }: { proposalId: string }) { return { state: 'pending' as const, proposal: { ...sent.find(p => p.proposalId === proposalId)!, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' } }; } };
  const shown: unknown[] = []; const controller = createRoutineRepair(client, session, v => shown.push(v)); controller.open(routine);
  return { session, sent, controller, client, shown, release, fail(code: string) { failure = code; }, hold() { hold = true; } };
}
for (const key of keys) test(`${key}: production controller and form reject representation loss and every unsupported bound before any write`, async () => {
  const f = fixture(); await f.controller.refresh(); let submitted = 0;
  const [min, max] = limits[key];
  const invalid = ['', ' ', '\t\n', '1.5', '1.0000000000000001', '32.000000000000001', '128.00000000000001', '1000.00000000000001', '3600000.0000000001', '-1e-999', '1e-999', '1e3', 'NaN', 'Infinity', '-Infinity', '0x10', '0b10', '0o10', '+1', '-0', '１２', String(min - 1), String(max + 1), '9007199254740993'];
  for (const text of invalid) {
    f.controller.field(key, text); assert.equal(f.session.draft()!.fields[key], text);
    assert.equal(f.controller.canReview(), false, `${key} ${JSON.stringify(text)}`);
    const review = f.controller.review(); if (review) await review.execute(); assert.equal(review, null); assert.equal(f.sent.length, 0);
    let tree!: ReturnType<typeof RoutineEditor>;
    function Capture() { tree = RoutineEditor({ value: f.session.draft()!.value, fields: f.session.draft()!.fields, busy: false, onChange() {}, onField() {}, onPropose() { submitted++; } }); return tree; }
    renderToStaticMarkup(createElement(Capture)); tree.props.onSubmit({ preventDefault() {} }); assert.equal(submitted, 0, 'form guard is independent of canReview');
  }
  for (const text of [String(min), String(max), ` 00${min} `, ...(key === 'durationMs' ? ['1001', '123457'] : [])]) {
    f.controller.field(key, text); const review = f.controller.review(); assert.ok(review, text); assert.equal(review.input.budget[key], Number(text));
    assert.equal(f.session.draft()!.fields[key], text, 'validation never rewrites entered strings');
  }
  f.controller.dispose();
});

test('field labels, units, range errors and descriptions have unique stable associations; correction removes invalid alerts', () => {
  const bad = { modelRequests: '32.000000000000001', toolCalls: '', durationMs: '1e3' };
  const props = { value: definition, fields: bad, busy: false, onField() {}, onChange() {}, onPropose() {} };
  const html = renderToStaticMarkup(createElement('div', {}, createElement(RoutineEditor, props), createElement(RoutineEditor, props)));
  const inputs = [...html.matchAll(/<input\b[^>]*type="text"[^>]*aria-invalid="true"[^>]*>/g)]; assert.equal(inputs.length, 6);
  const ids = new Set<string>();
  for (const [index, input] of inputs.entries()) {
    const id = /\bid="([^"]+)"/.exec(input[0])![1]!, help = /aria-describedby="([^"]+)"/.exec(input[0])![1]!;
    assert.ok(!ids.has(id)); ids.add(id);
    assert.ok(html.includes(`<label for="${id}">${['Model requests', 'Tool calls', 'Duration in milliseconds'][index % 3]}</label>`));
    assert.ok(html.includes(`<p id="${help}" role="alert">Enter a whole number from ${limits[keys[index % 3]!].join(' to ')}`));
    assert.match(input[0], /inputMode="numeric"/);
  }
  const corrected = renderToStaticMarkup(createElement(RoutineEditor, { ...props, fields: { modelRequests: '32', toolCalls: '0', durationMs: '1001' } }));
  assert.doesNotMatch(corrected, /aria-invalid="true"|role="alert"/); assert.match(corrected, /Zero allows no tool executions/); assert.match(corrected, /Exact milliseconds are retained/); assert.match(corrected, /aria-disabled="false"/);
});

test('raw fields survive content changes, pending discovery, disconnect/remount and old replies; replacement initializes its own values', async () => {
  const f = fixture(); await f.controller.refresh(); f.hold(); const read = f.controller.refresh();
  for (const key of keys) f.controller.field(key, key === 'toolCalls' ? '' : '1e3');
  f.controller.change({ ...f.session.draft()!.value, title: 'Later title' }); const raw = structuredClone(f.session.draft()!.fields);
  f.controller.connection(false); f.controller.dispose(); const remount = createRoutineRepair(f.client, f.session, () => {});
  assert.deepEqual(remount.state().draft!.fields, raw); assert.equal(f.sent.length, 0);
  remount.field('durationMs', '123457'); f.release(); await read;
  assert.deepEqual(remount.state().draft!.fields, { ...raw, durationMs: '123457' });
  remount.open({ ...routine, routineId: randomUUID(), budget: { modelRequests: 2, toolCalls: 0, durationMs: 1001 } });
  assert.deepEqual(remount.state().draft!.fields, { modelRequests: '2', toolCalls: '0', durationMs: '1001' });
  remount.cancel(); assert.equal(f.session.draft(), null); assert.equal(f.sent.length, 0); remount.dispose();
});

for (const failure of ['policy_denied', 'runtime_unavailable']) test(`${failure} preserves text; original immutable review ignores later raw edits and cannot settle a replacement`, async () => {
  const f = fixture(); await f.controller.refresh();
  const chosen = { modelRequests: ' 03 ', toolCalls: '0', durationMs: '123457' };
  for (const key of keys) f.controller.field(key, chosen[key]);
  const review = f.controller.review()!; const original = structuredClone(review.input); assert.deepEqual(review.input.budget, { modelRequests: 3, toolCalls: 0, durationMs: 123457 });
  assert.ok(Object.isFrozen(review.input.budget)); f.fail(failure); await assert.rejects(review.execute(), new RegExp(failure)); assert.deepEqual(f.session.draft()!.fields, chosen);
  f.controller.field('durationMs', '1001'); f.controller.field('toolCalls', ''); assert.equal(f.controller.review(), null);
  f.controller.dispose(); const remount = createRoutineRepair(f.client, f.session, v => f.shown.push(v)); await remount.refresh();
  assert.equal(remount.state().draft!.fields.toolCalls, ''); assert.equal(f.sent.length, 1);
  f.fail(''); await review.execute(); assert.deepEqual(f.sent, [original, original]); assert.deepEqual(f.session.draft()!.fields, { ...chosen, toolCalls: '', durationMs: '1001' }); assert.equal(f.shown.length, 0);
  remount.field('toolCalls', '0'); const next = remount.review()!; assert.notEqual(next.input.proposalId, original.proposalId); assert.equal(next.input.budget.durationMs, 1001); assert.equal(next.input.expectedRevision, routine.revision); assert.equal(next.input.routineId, routine.routineId);
  remount.dispose();
});

test('pending proposal revision initializes raw text from its own copied definition and preserves the source revision', async () => {
  const f = fixture();
  const proposal = { ...routine, proposalId: randomUUID(), expectedRevision: 7, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
  const { revision: _revision, ...pending } = proposal; f.controller.open(pending); await f.controller.refresh();
  f.controller.field('durationMs', '1001'); const review = f.controller.review()!;
  assert.equal(review.input.expectedRevision, 7); assert.equal(review.input.conversationId, routine.conversationId); assert.equal(review.input.budget.durationMs, 1001); f.controller.dispose();
});
