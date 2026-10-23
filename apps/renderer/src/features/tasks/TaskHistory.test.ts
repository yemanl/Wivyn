import { Button } from '../../components/ui/button.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskBinding, TaskSummary, TaskResult } from '@wivyn/contracts';
import { PagedTaskCenter, TaskResultView } from './TaskHistory.js';
const id = '12345678-1234-4234-8234-123456789abc';
const task: TaskSummary = { taskId: id, conversationId: id, requestId: id, preview: '<script>untrusted</script>', status: 'needs_attention', reason: 'uncertain_effect', cancelRequested: true, resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: { scope: 'since_upgrade', startsAt: '2026-10-16T00:00:00.000Z', deadline: '2026-10-16T00:10:00.000Z', limit: { modelRequests: 8, toolCalls: 16, durationMs: 600000 }, modelRequests: 3, toolCalls: 2, stopped: true } };
const props = { page: { items: [task], next: 'opaque' }, archived: false, detail: null, busy: false, onNext(_cursor: string) {}, onReload() {}, onArchivedChange(_value: boolean) {}, onDetail(_binding: TaskBinding) {}, onArchive(_binding: TaskBinding, _archived: boolean) {}, onCancel(_binding: TaskBinding) {}, onCloseAttention(_binding: TaskBinding) {}, onRetry(_binding: TaskBinding) {}, onResult(_id: string) {} };
type Node = { type?: string | ((props: unknown) => unknown); props?: { children?: unknown; onClick?: () => void; onChange?: (e: { target: { checked: boolean } }) => void } };
function nodes(v: unknown): Node[] { if (Array.isArray(v)) return v.flatMap(nodes); if (!v || typeof v !== 'object') return []; const n = v as Node; return [n, ...nodes(typeof n.type === 'function' && n.type.name === 'Attention' ? n.type(n.props) : n.props?.children)]; }
test('controlled summary/detail budget and attention copy preserve uncertainty; empty filtered pages still continue', () => {
  const html = renderToStaticMarkup(createElement(PagedTaskCenter, props));
  assert.match(html, /&lt;script&gt;untrusted&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>|Review a new task attempt/);
  assert.match(html, /Earlier usage is unknown/); assert.match(html, /3 \/ 8/); assert.match(html, /verify all execution stopped/);
  const empty = renderToStaticMarkup(createElement(PagedTaskCenter, { ...props, page: { items: [], next: 'opaque' } }));
  assert.match(empty, /Continue to the next page/); assert.doesNotMatch(empty, /disabled="">Next page/);
  const busy = renderToStaticMarkup(createElement(PagedTaskCenter, { ...props, busy: true })); assert.match(busy, /disabled="">Next page/);
});
test('callbacks carry only public bindings, archive desired state and exact opaque cursor; closure and retry stay separate', () => {
  const calls: unknown[] = [];
  const n = nodes(PagedTaskCenter({ ...props, onNext: v => calls.push(v), onArchive: (b, v) => calls.push([b, v]), onCloseAttention: b => calls.push(b) }));
  n.find(n => n.props?.children === 'Next page')!.props!.onClick!();
  n.find(n => n.props?.children === 'Archive display')!.props!.onClick!();
  n.find(n => n.props?.children === 'I checked the effects — end attention check')!.props!.onClick!();
  assert.deepEqual(calls, ['opaque', [{ taskId: id, conversationId: id }, true], { taskId: id, conversationId: id }]);
  let retry: unknown; const closed = nodes(PagedTaskCenter({ ...props, page: { items: [{ ...task, attentionClosedAt: '2026-10-16T00:00:00.000Z' }], next: null }, onRetry: b => { retry = b; } }));
  closed.find(n => n.props?.children === 'Review a new task attempt')!.props!.onClick!(); assert.deepEqual(retry, { taskId: id, conversationId: id });
});
test('result reference is explicit untrusted context for a new request; source actions navigate only', () => {
  const result: TaskResult = { resultId: id, taskId: id, conversationId: id, requestId: id, routineId: null, occurrenceId: null, answer: '<img src=x onerror=alert(1)>', committedAt: null, sources: [], sourcesKnown: false };
  let reference: unknown;
  const html = renderToStaticMarkup(createElement(TaskResultView, { result, busy: false, onReference() {}, onAction() {} }));
  assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img/); assert.match(html, /unknown/); assert.match(html, /current chat permissions/);
  const n = nodes(TaskResultView({ result, busy: false, onReference: r => { reference = r; }, onAction() {} }));
  n.find(n => n.props?.children === 'Use result in a new chat request')!.props!.onClick!(); assert.equal(reference, result);
});

test('queued/running/failed summaries without committed result IDs expose no result destination or searchable answer', () => {
  for (const status of ['queued', 'running', 'failed'] as const) {
    const html = renderToStaticMarkup(createElement(PagedTaskCenter, { ...props, page: { items: [{ ...task, status, reason: 'none', resultId: null, cancelRequested: false }], next: null } }));
    assert.doesNotMatch(html, /View committed result|Find in result|Scrollable committed answer/);
    assert.match(html, new RegExp(`Status: ${status}`));
  }
});

test('independent archived detail exposes exact inert instructions, attribution, authoritative reason and closure-only continuation', () => {
  const detail = { task: { schemaVersion: 1 as const, taskId: id, conversationId: id, requestId: id, content: '<script>exact instructions</script>', status: task.status, reason: task.reason, cancelRequested: true, answer: null }, resultId: null, archived: true, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: task.execution };
  const open = renderToStaticMarkup(createElement(PagedTaskCenter, { ...props, page: { items: [], next: null }, detail }));
  assert.match(open, /Saved task instructions/); assert.match(open, /&lt;script&gt;exact instructions/); assert.match(open, /Source conversation/); assert.match(open, /Request:/);
  assert.match(open, /Reason: uncertain effect/); assert.match(open, /Attention check: open/); assert.match(open, /Archived display/); assert.doesNotMatch(open, /Review a new task attempt/);
  const closed = renderToStaticMarkup(createElement(PagedTaskCenter, { ...props, page: { items: [], next: null }, detail: { ...detail, attentionClosedAt: '2026-10-18T00:00:00.000Z' } }));
  assert.match(closed, /Owner check ended at/); assert.match(closed, /2026-10-18T00:00:00.000Z/); assert.match(closed, /Review a new task attempt/); assert.doesNotMatch(closed, /I checked the effects/);
});

test('each recorded Action reference carries its result origin and clicked UUID, independent of selected detail', () => {
  const origin = '00000000-0000-4000-8000-000000000001', first = '00000000-0000-4000-8000-000000000002', second = '00000000-0000-4000-8000-000000000003';
  const result: TaskResult = { resultId: id, taskId: id, conversationId: origin, requestId: id, routineId: null, occurrenceId: null, answer: 'Committed report', committedAt: null, sources: [{ kind: 'action', proposalId: first }, { kind: 'action', proposalId: second }], sourcesKnown: true };
  const destinations: unknown[] = [];
  const references = nodes(TaskResultView({ result, busy: false, onReference() {}, onAction: value => destinations.push(value) }));
  references.filter(n => n.type === Button && n.props?.children === 'Review file action').forEach(n => n.props!.onClick!());
  assert.deepEqual(destinations, [{ conversationId: origin, proposalId: first }, { conversationId: origin, proposalId: second }]);
});
