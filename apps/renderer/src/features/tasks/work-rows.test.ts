import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxItem, Routine, Occurrence, TaskSummary } from '@wivyn/contracts';
import { Inbox } from '../inbox/Inbox.js';
import { RoutineCenter } from '../routines/RoutineCenter.js';
import { PagedTaskCenter } from './TaskHistory.js';
import { ActivityView } from '../activity/ActivityView.js';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2099-10-19T09:00:00.000Z';
const budget = { modelRequests: 3, toolCalls: 0, durationMs: 123457 };
const content = '<script>inert 中文</script>\n' + 'Long unbroken provenance '.repeat(50);
const routine: Routine = { routineId: id(1), conversationId: id(2), revision: 2, title: content, content, status: 'active', confirmedAt: at, nextAt: at, schedule: { kind: 'once', zone: 'UTC', at }, capabilities: [], budget };
const occurrence: Occurrence = { routineId: id(1), occurrenceId: id(3), revision: 1, kind: 'run_now', scheduledAt: at, status: 'settled', reason: 'none', taskId: id(4) };
const task: TaskSummary = { taskId: id(4), conversationId: id(2), requestId: id(5), preview: content, status: 'completed', reason: 'none', cancelRequested: false, resultId: id(6), archived: false, attentionClosedAt: null, retryOf: null, createdAt: at, settledAt: at, execution: null };
const inbox = (read: boolean, n: number): InboxItem => ({ itemId: id(n), eventId: id(n + 10), conversationId: id(2), taskId: id(4), routineId: null, target: { kind: 'result', resultId: id(6) }, createdAt: at, read, hidden: false });
const render = (node: React.ReactNode) => renderToStaticMarkup(node);

test('Inbox uses shared direct li rows, retains loaded order/text and adds a decorative pale unread dot only', () => {
  const html = render(React.createElement(Inbox, { items: [inbox(false, 7), inbox(true, 8)], selected: null, result: null, hidden: false, next: null, busy: false, onSelect: () => {}, onReload: () => {}, onNext: () => {}, onHidden: () => {}, onDecide: () => {}, onNavigate: () => {}, onReference: () => {} }));
  assert.match(html, /<ol[^>]*aria-label="Saved updates"[^>]*><li[^>]*data-slot="item"/);
  assert.equal((html.match(/data-slot="item"/g) ?? []).length, 2);
  assert.equal((html.match(/class="work-row-unread"/g) ?? []).length, 1);
  assert.match(html, /aria-hidden="true" class="work-row-unread"/);
  assert.ok(html.indexOf('Unread') < html.indexOf('Read'));
  assert.doesNotMatch(html, /role="list"|tabindex=|<a\b/);
});

test('routine/proposal/occurrence rows preserve nested list semantics, exact hooks, full inert text and revision truth', () => {
  const html = render(React.createElement(RoutineCenter, { routines: [routine], proposals: [{ state: 'pending', proposal: { ...routine, proposalId: id(9), expectedRevision: 1, digest: 'a'.repeat(64), expiresAt: at } }], occurrences: [occurrence], busy: false, now: "2026-10-21T00:00:00.000Z", onConfirm: () => {}, onControl: () => {}, onEdit: () => {}, onReload: () => {}, onOpenOccurrence: () => {} }));
  assert.equal((html.match(/data-slot="item"/g) ?? []).length, 3);
  assert.match(html, new RegExp(`<ol[^>]*aria-label="Confirmed routines"[^>]*><li[^>]*data-routine-id="${id(1)}"`));
  assert.match(html, new RegExp(`<ul[^>]*aria-label="Runs for [^"]*"[^>]*><li[^>]*data-occurrence-id="${id(3)}"`));
  assert.match(html, /saved revision 1/); assert.match(html, /Scheduling settlement does not establish the task outcome/);
  assert.ok(html.includes(content.replaceAll('<', '&lt;').replaceAll('>', '&gt;')));
  assert.doesNotMatch(html, /<script>|role="list"|tabindex=/);
});

test('shared task rows keep full preview, exact result/lifecycle controls and empty continuation; Activity suppresses committed duplication', () => {
  const html = render(React.createElement(PagedTaskCenter, { page: { items: [task], next: null }, archived: false, detail: null, busy: false, onNext: () => {}, onReload: () => {}, onArchivedChange: () => {}, onDetail: () => {}, onArchive: () => {}, onCancel: () => {}, onCloseAttention: () => {}, onRetry: () => {}, onResult: () => {} }));
  assert.match(html, /<ol[^>]*aria-label="Task summaries"[^>]*><li[^>]*data-slot="item"/);
  assert.match(html, /View committed result/); assert.match(html, /Review a new task attempt/);
  assert.ok(html.includes(content.replaceAll('<', '&lt;').replaceAll('>', '&gt;')));
  const projection = { status: 'idle' as const, provisional: null, tools: [{ id: 'a'.repeat(32), name: 'tool' as const, status: 'completed' as const }], requests: [{ requestId: id(5), status: 'committed' as const, answer: { text: content, truncated: true } }], windowed: true };
  const state = { conversationId: id(2), streamId: id(3), snapshotGeneration: id(4), seq: 1, connection: 'disconnected' as const, projection };
  const activity = render(React.createElement(ActivityView, { state: state, showCommitted: false }));
  assert.match(activity, /<ul[^>]*aria-label="Tool activity"[^>]*><li[^>]*data-slot="item"/);
  assert.match(activity, /completed \(last observed\)/); assert.doesNotMatch(activity, /Committed answer|Long unbroken/);
  const outcomes = render(React.createElement(ActivityView, { state: state }));
  assert.equal((outcomes.match(/data-slot="item"/g) ?? []).length, 2);
  assert.match(outcomes, /Full answer is in conversation history/); assert.doesNotMatch(outcomes, /<script>|tabindex=/);
});

test('row Slot forwards native li attributes/ref, exposes full slots and adds no activation owner', async () => {
  const { WorkRow } = await import('../../components/WorkRow.js');
  const { Wrench } = await import('lucide-react');
  const ref = React.createRef<HTMLLIElement>();
  const clicked = () => {};
  const row = WorkRow({ ref, 'data-routine-id': id(1), className: 'exact-hook', title: React.createElement('h3', {}, content), metadata: content, status: 'Unread', actions: React.createElement('button', { type: 'button', onClick: clicked }, 'Existing action'), icon: Wrench, children: React.createElement('p', {}, content) } as React.ComponentProps<typeof WorkRow>);
  const li = row.props.children;
  assert.equal(li.type, 'li'); assert.equal(li.props.ref, ref);
  assert.equal(li.props['data-routine-id'], id(1));
  const html = render(row);
  assert.match(html, /<li[^>]*data-routine-id=/); assert.match(html, /exact-hook/);
  for (const slot of ['item-media', 'item-title', 'item-description', 'item-actions']) assert.match(html, new RegExp(`data-slot="${slot}"`));
  assert.equal((html.match(/Long unbroken provenance/g) ?? []).length, 150);
  assert.doesNotMatch(html, /role="list"|tabindex=|<script>|<a\b/);
});
