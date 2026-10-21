import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import type { Routine, RoutineProposalView } from '@wivyn/contracts';
import { RoutineCenter, scheduleText } from './RoutineCenter.js';
import { RoutineEditor } from './RoutineEditor.js';
const id = '12345678-1234-4234-8234-123456789abc';
const r: Routine = { routineId: id, conversationId: id, title: '<script>Plan</script>', content: '<img src=x>', revision: 2, status: 'active', confirmedAt: '2026-10-16T08:00:00.000Z', nextAt: '2026-10-17T09:00:00.000Z', schedule: { kind: 'daily', time: '09:00', zone: 'UTC' }, capabilities: [], budget: DEFAULT_EXECUTION_BUDGET };
const p: RoutineProposalView = { proposal: { conversationId: id, title: r.title, content: r.content, schedule: r.schedule, capabilities: [], budget: r.budget, routineId: id, proposalId: id, expectedRevision: 2, digest: 'a'.repeat(64), expiresAt: '2026-10-16T08:15:00.000Z' }, state: 'pending' };
const props = { routines: [r], proposals: [p], occurrences: [], now: '2026-10-16T08:00:00.000Z', busy: false, onConfirm() {}, onControl() {}, onEdit() {}, onReload() {} };
type Node = { type?: string; props?: { children?: unknown; disabled?: boolean; onClick?: () => void; onKeyDown?: (event: { nativeEvent: { isComposing?: boolean; keyCode?: number }; preventDefault(): void }) => void; onSubmit?: (event: { preventDefault(): void }) => void } };
function nodes(n: unknown): Node[] { if (Array.isArray(n)) return n.flatMap(nodes); if (!n || typeof n !== 'object') return []; const node = n as Node; return [node, ...nodes(node.props?.children)]; }
const allowanceProps = { fields: { modelRequests: String(r.budget.modelRequests), toolCalls: String(r.budget.toolCalls), durationMs: String(r.budget.durationMs) }, onField() {} };
test('exact plain-text preview, accessible native controls, time zone/budget/missed/permission disclosure and pending/conflict', () => {
  const html = renderToStaticMarkup(createElement(RoutineCenter, { ...props, busy: true, error: 'Conflict: reload the current revision' }));
  assert.match(html, /&lt;script&gt;Plan/); assert.doesNotMatch(html, /<script>|<img/);
  for (const label of ['UTC', '60 minutes', 'four tasks', '8', '16', '600', 'earlier instant', 'Originating chat', 'role="alert"', 'aria-busy="true"']) assert.ok(html.includes(label), label);
  assert.match(html, /disabled="">Confirm this exact plan/); assert.match(html, /disabled="">Modify plan/);
  const ended = renderToStaticMarkup(createElement(RoutineCenter, { ...props, routines: [{ ...r, status: 'ended' }] })); assert.doesNotMatch(ended, />Run now<|>Modify plan</);
  assert.match(scheduleText({ kind: 'weekly', time: '09:00', zone: 'Asia/Shanghai', weekdays: [1, 5] }), /Monday, Friday/);
});
test('callback bindings preserve exact preview and parent identity; stale/expired/busy callbacks are guarded', () => {
  const decisions: unknown[] = []; const controls: unknown[] = []; let edited = 0;
  const component = (overrides = {}) => RoutineCenter({ ...props, onConfirm: v => decisions.push(v), onControl: (op, row) => controls.push([op, row]), onEdit: () => { edited++; }, ...overrides });
  const click = (tree: unknown, name: string) => nodes(tree).find(n => n.props?.children === name)?.props?.onClick?.();
  const tree = component(); click(tree, 'Confirm this exact plan'); click(tree, 'Pause'); click(tree, 'Modify plan');
  assert.deepEqual(decisions, [{ proposalId: id, expectedRevision: 2, digest: 'a'.repeat(64) }]); assert.deepEqual(controls, [['pause', r]]); assert.equal(edited, 1);
  for (const override of [{ busy: true }, { now: p.proposal.expiresAt }, { proposals: [{ ...p, state: 'superseded' }] }]) click(component(override), 'Confirm this exact plan');
  click(component({ busy: true }), 'Pause'); assert.equal(decisions.length, 1); assert.equal(controls.length, 1);
});
test('controlled editor has labels/weekday keyboard controls, requires new review, never confirms and guards invalid/busy submit', () => {
  const { conversationId, title, content, schedule, capabilities, budget } = r; const value = { conversationId, title, content, schedule, capabilities, budget }; let count = 0;
  const component = (overrides = {}) => {
    let tree!: ReturnType<typeof RoutineEditor>;
    function Capture() { tree = RoutineEditor({ ...allowanceProps, value, busy: false, onChange() {}, onPropose() { count++; }, ...overrides }); return tree; }
    renderToStaticMarkup(createElement(Capture)); return tree;
  };
  const html = renderToStaticMarkup(createElement(RoutineEditor, { ...allowanceProps, value: { ...value, schedule: { kind: 'weekly', zone: 'UTC', time: '09:00', weekdays: [1] } }, busy: false, onChange() {}, onPropose() {} }));
  assert.match(html, /<legend>Days/); assert.match(html, /type="checkbox"/); assert.match(html, /IANA time zone/); assert.match(html, /only after you confirm/);
  for (const node of [component(), component({ busy: true }), component({ value: { ...value, title: '' } })]) nodes(node).find(n => n.type === 'form')!.props!.onSubmit!({ preventDefault() {} });
  assert.equal(count, 1);
});

test('active filter has native label and distinct loading/unavailable/empty continuation presentation independent of proposals', () => {
  for (const pageStatus of ['idle', 'loading', 'unavailable', 'ready'] as const) {
    const html = renderToStaticMarkup(createElement(RoutineCenter, { ...props, routines: [], activeOnly: true, pageStatus, hasPage: false, onMore() {} }));
    assert.match(html, /type="checkbox"[^>]*checked=""/); assert.match(html, /Show only active routines/);
    assert.match(html, /Plans awaiting confirmation/); assert.match(html, /Confirm this exact plan/);
    assert.equal(html.includes('No matching routines were found on this page.'), pageStatus === 'ready');
    assert.equal(html.includes('Could not read routine page.'), pageStatus === 'unavailable');
    assert.equal(html.includes('Loading routine page…'), pageStatus === 'loading');
    assert.doesNotMatch(html, /No confirmed routines/);
    if (pageStatus === 'ready') assert.match(html, /Continue to the next page/);
  }
  const stale = renderToStaticMarkup(createElement(RoutineCenter, { ...props, pageStatus: 'unavailable', hasPage: true }));
  assert.match(stale, /last confirmed page; it may be out of date/);
  const disconnected = renderToStaticMarkup(createElement(RoutineCenter, { ...props, connected: false }));
  assert.match(disconnected, /disabled=""[^>]*>Pause/); assert.match(disconnected, /disabled=""[^>]*>Refresh routines/);
});

test('a repaired due preview discloses that confirmation activates scheduling immediately and names the separate Run now operation', () => {
  const preview = { ...p, proposal: { ...p.proposal, schedule: { kind: 'once' as const, zone: 'UTC', at: '2026-10-16T07:59:59.000Z' } } };
  const html = renderToStaticMarkup(createElement(RoutineCenter, { ...props, routines: [{ ...r, status: 'paused' }], proposals: [preview] }));
  assert.match(html, /Confirming activates normal scheduling/); assert.match(html, /including a previously paused plan/);
  assert.match(html, /Eligible due work may start immediately/); assert.match(html, /Run now is a separate explicit operation/);
  assert.doesNotMatch(html, /An immediate run still requires/);
});

for (const content of ['', 'Saved exact instructions', '<img src=x onerror=alert(1)> 中文\nSecond line']) test(`routine instructions has an isolated exact label for ${content ? 'populated' : 'empty'} content: ${JSON.stringify(content)}`, () => {
  const html = renderToStaticMarkup(createElement(RoutineEditor, { ...allowanceProps, value: { ...r, content }, busy: false, onChange() {}, onPropose() {} }));
  const label = [...html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)].find(match => match[2] === 'Instructions');
  assert.ok(label, 'Instructions label must exclude the textarea and its initial text');
  const target = /\bfor="([^"]+)"/.exec(label[1]!)?.[1];
  assert.ok(target, 'the visible label must explicitly name its textarea');
  const textareas = [...html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/g)];
  assert.equal(textareas.length, 1);
  assert.equal(/\bid="([^"]+)"/.exec(textareas[0]![1]!)?.[1], target);
  assert.doesNotMatch(html, /<img|onerror="/);
  if (content.includes('<img')) assert.match(textareas[0]![2]!, /&lt;img/);
});
test('coexisting routine editors associate instructions labels with distinct textarea identities', () => {
  const props = { value: r, busy: false, onChange() {}, onPropose() {} };
  const html = renderToStaticMarkup(createElement('div', {}, createElement(RoutineEditor, { ...allowanceProps, ...props }), createElement(RoutineEditor, { ...allowanceProps, ...props })));
  const targets = [...html.matchAll(/<label for="([^"]+)">Instructions<\/label>/g)].map(match => match[1]);
  assert.equal(targets.length, 2); assert.equal(new Set(targets).size, 2);
  for (const target of targets) assert.equal([...html.matchAll(/<textarea\b[^>]*\bid="([^"]+)"/g)].filter(match => match[1] === target).length, 1);
});


test('Run now entry prevents composition and 229 activation while retaining exact explicit callback binding', () => {
  const calls: unknown[] = [];
  const tree = RoutineCenter({ ...props, onControl: (operation, routine) => calls.push([operation, routine]) });
  const run = nodes(tree).find(n => n.props?.children === 'Run now')!;
  assert.ok(run.props?.onKeyDown);
  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    let prevented = false; run.props.onKeyDown({ nativeEvent, preventDefault() { prevented = true; } }); assert.equal(prevented, true);
  }
  assert.deepEqual(calls, []); run.props.onClick!(); assert.deepEqual(calls, [['runNow', r]]);
});
