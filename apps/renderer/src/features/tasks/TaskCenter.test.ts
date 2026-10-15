import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskCenter } from './TaskCenter.js';
import type { TaskBinding, TaskView } from '../../../../../packages/contracts/src/tasks.js';
const row: TaskView = { schemaVersion: 1, taskId: '12345678-1234-4234-8234-123456789abc', conversationId: 'abcdefab-1234-4234-8234-123456789abc', requestId: 'aaaaaaaa-1234-4234-8234-123456789abc', content: '<script>task</script>', answer: null, status: 'running', reason: 'none', cancelRequested: false };
const props = { tasks: [row], content: '', busy: false, onContentChange() {}, onCreate() {}, onCancel(_binding: TaskBinding) {}, onReload() {} };
test('task center escapes private text, labels lifecycle and separates committed answer from pending work', () => {
  const html = renderToStaticMarkup(createElement(TaskCenter, props));
  assert.match(html, /&lt;script&gt;task&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>|Committed answer/);
  assert.match(html, /Quitting Wivyn stops work/); assert.match(html, /cannot undo tool actions/); assert.match(html, /file changes still require your approval/);
  const final = renderToStaticMarkup(createElement(TaskCenter, { ...props, tasks: [{ ...row, status: 'completed', answer: '<b>answer</b>' }] }));
  assert.match(final, /Committed answer/); assert.match(final, /&lt;b&gt;answer&lt;\/b&gt;/); assert.doesNotMatch(final, /Cancel task/);
  const pending = renderToStaticMarkup(createElement(TaskCenter, { ...props, tasks: [{ ...row, cancelRequested: true }] }));
  assert.match(pending, /waiting for confirmation/); assert.match(pending, /disabled="">Cancel task/);
  const uncertain = renderToStaticMarkup(createElement(TaskCenter, { ...props, tasks: [{ ...row, status: 'needs_attention', reason: 'uncertain_effect' }] }));
  assert.match(uncertain, /Inspect its effects/); assert.doesNotMatch(uncertain, /Cancel task|Committed answer/);
});
type Node = { type?: string; props?: { children?: unknown; onClick?: () => void; onSubmit?: (event: { preventDefault(): void }) => void } };
function nodes(node: unknown): Node[] { if (Array.isArray(node)) return node.flatMap(nodes); if (!node || typeof node !== 'object') return []; const n = node as Node; return [n, ...nodes(n.props?.children)]; }
test('callbacks keep verified binding; empty or busy submissions never create new identities', () => {
  const cancelled: TaskBinding[] = []; let created = 0; let reloaded = 0;
  const element = TaskCenter({ ...props, content: 'synthetic task', onCancel: v => cancelled.push(v), onCreate() { created++; }, onReload() { reloaded++; } });
  const all = nodes(element);
  all.find(n => n.props?.children === 'Cancel task')!.props!.onClick!();
  all.find(n => n.props?.children === 'Refresh tasks')!.props!.onClick!();
  all.find(n => n.type === 'form')!.props!.onSubmit!({ preventDefault() {} });
  assert.deepEqual(cancelled, [{ taskId: row.taskId, conversationId: row.conversationId }]); assert.equal(created, 1); assert.equal(reloaded, 1);
  for (const overrides of [{ content: ' ' }, { busy: true }]) {
    const e = TaskCenter({ ...props, ...overrides, onCreate() { created++; } });
    nodes(e).find(n => n.type === 'form')!.props!.onSubmit!({ preventDefault() {} });
  }
  assert.equal(created, 1);
});
