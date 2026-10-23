import { Button } from '../../components/ui/button.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxItem, TaskResult } from '@wivyn/contracts';
import { Inbox, ResidentControls, type InboxProps } from './Inbox.js';
const id = '12345678-1234-4234-8234-123456789abc';
const item: InboxItem = { itemId: id, eventId: id, conversationId: id, taskId: id, routineId: null, target: { kind: 'result', resultId: id }, createdAt: '2026-10-16T06:00:00.000Z', read: false, hidden: false };
const result: TaskResult = { resultId: id, taskId: id, conversationId: id, requestId: id, routineId: null, occurrenceId: null, answer: '<script>synthetic result</script>', committedAt: null, sources: [], sourcesKnown: false };
const props: InboxProps = { items: [item], selected: item, result, hidden: false, next: 'opaque', busy: false,
  onSelect() {}, onReload() {}, onNext() {}, onHidden() {}, onDecide() {}, onNavigate() {}, onReference() {} };
type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void; onChange?: (event: { target: { checked: boolean } }) => void } };
function nodes(value: unknown): Node[] { if (Array.isArray(value)) return value.flatMap(nodes); if (!value || typeof value !== 'object') return []; const node = value as Node; return [node, ...nodes(node.props?.children)]; }
function click(tree: unknown, text: string) { const button = nodes(tree).find(n => n.type === Button && n.props?.children === text); assert.ok(button, text); button.props!.onClick!(); }
test('controlled Inbox escapes result text and exposes empty/error/filtered paging plus truthful approval copy', () => {
  const html = renderToStaticMarkup(createElement(Inbox, props));
  assert.match(html, /&lt;script&gt;synthetic result&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Completion time unknown/); assert.match(html, /Historical sources unknown/); assert.match(html, /new ordinary chat request/);
  const empty = renderToStaticMarkup(createElement(Inbox, { ...props, items: [], selected: null, error: 'Safe failure' }));
  assert.match(empty, /Continue to the next page/); assert.match(empty, /role="alert"/); assert.match(empty, /Next page/);
  for (const kind of ['action_approval', 'routine_proposal'] as const) {
    const approval = { ...item, target: { kind, proposalId: id } };
    const review = renderToStaticMarkup(createElement(Inbox, { ...props, items: [approval], selected: approval }));
    assert.match(review, /grants no approval/); assert.doesNotMatch(review, /Use result in a new request|Committed result/);
  }
  assert.doesNotMatch(renderToStaticMarkup(createElement(Inbox, { ...props, result: { ...result, taskId: 'aaaaaaaa-1234-4234-8234-123456789abc' } })), /synthetic result/);
});
test('read/hide, pagination, navigation and explicit new-request callback stay distinct; busy callbacks guarded', () => {
  for (const busy of [false, true]) {
    const decisions: unknown[] = [], navigation: unknown[] = [], references: string[] = [], pages: string[] = [];
    const tree = Inbox({ ...props, busy, onDecide: value => decisions.push(value), onNavigate: value => navigation.push(value), onReference: value => references.push(value), onNext: value => pages.push(value) });
    click(tree, 'Mark read'); click(tree, 'Hide update'); click(tree, 'Next page'); click(tree, 'Use result in a new request');
    const open = nodes(tree).find(n => n.type === Button && Array.isArray(n.props?.children) && n.props?.children[0] === 'Open '); assert.ok(open); open.props!.onClick!();
    assert.deepEqual(decisions, busy ? [] : [{ itemId: id, read: true, hidden: false }, { itemId: id, read: false, hidden: true }]);
    assert.deepEqual(navigation, busy ? [] : [item]); assert.deepEqual(references, busy ? [] : [id]); assert.deepEqual(pages, busy ? [] : ['opaque']);
  }
});
test('resident/notification controls default off and display real platform status without coupling toggles', () => {
  const changes: unknown[] = [];
  const controls = { settings: { enabled: false, notifications: false }, busy: false, residentStatus: 'Tray unavailable: closing quits.', notificationStatus: 'Permission denied', onChange: (value: unknown) => changes.push(value) };
  const html = renderToStaticMarkup(createElement(ResidentControls, controls));
  assert.match(html, /Tray unavailable/); assert.match(html, /Permission denied/); assert.match(html, /Full Quit stops work/); assert.doesNotMatch(html, /checked=""/);
  const inputs = nodes(ResidentControls(controls)).filter(n => n.type === 'input');
  inputs[0]!.props!.onChange!({ target: { checked: true } }); inputs[1]!.props!.onChange!({ target: { checked: true } });
  assert.deepEqual(changes, [{ enabled: true, notifications: false }, { enabled: false, notifications: true }]);
});

test('only an exactly bound committed Inbox result mounts shared Find; loading/unavailable never fabricates answer content', () => {
  for (const mismatch of [{ resultId: 'other' }, { taskId: 'other' }, { conversationId: 'other' }]) {
    const html = renderToStaticMarkup(createElement(Inbox, { ...props, result: { ...result, ...mismatch } }));
    assert.doesNotMatch(html, /Find in result|synthetic result/);
    assert.match(html, /Committed result unavailable/);
  }
  const loaded = renderToStaticMarkup(createElement(Inbox, props));
  assert.match(loaded, /Find in result/); assert.match(loaded, /Scrollable committed answer/);
  for (const resultStatus of ['loading', 'unavailable'] as const) {
    for (const supplied of [null, result]) {
      const html = renderToStaticMarkup(createElement(Inbox, { ...props, result: supplied, resultStatus }));
      assert.doesNotMatch(html, /Find in result|synthetic result/);
      assert.match(html, resultStatus === 'loading' ? /Loading selected result/ : /Committed result unavailable/);
    }
  }
});

test('a result update without a saved task binding cannot expose searchable content', () => {
  const html = renderToStaticMarkup(createElement(Inbox, { ...props, selected: { ...item, taskId: null } }));
  assert.doesNotMatch(html, /Find in result|synthetic result/);
  assert.match(html, /Committed result unavailable/);
});

test('unread filter, loading/unavailable/empty continuation and outside-filter detail remain controlled and truthful', () => {
  const changes: boolean[] = [];
  const checked = { ...props, items: [], selected: { ...item, read: true }, unreadOnly: true, onUnreadOnly: (value: boolean) => changes.push(value) };
  const html = renderToStaticMarkup(createElement(Inbox, checked));
  assert.match(html, /Show only unread updates/); assert.match(html, /outside the current filter/); assert.match(html, /Find in result/); assert.match(html, /Continue to the next page/);
  const inputs = nodes(Inbox(checked)).filter(node => node.type === 'input');
  inputs[1]!.props!.onChange!({ target: { checked: false } }); assert.deepEqual(changes, [false]);
  for (const pageStatus of ['loading', 'unavailable'] as const) {
    const markup = renderToStaticMarkup(createElement(Inbox, { ...checked, pageStatus, hasPage: false }));
    assert.doesNotMatch(markup, /No matching updates on this page|No saved updates/);
    assert.match(markup, pageStatus === 'loading' ? /Loading Inbox page/ : /Could not read Inbox page/);
    assert.match(markup, /Find in result/);
  }
  const stale = renderToStaticMarkup(createElement(Inbox, { ...props, pageStatus: 'unavailable', hasPage: true }));
  assert.match(stale, /last confirmed page/);
  const disconnected = Inbox({ ...checked, connected: false });
  nodes(disconnected).filter(node => node.type === 'input')[1]!.props!.onChange!({ target: { checked: false } });
  click(disconnected, 'Mark unread'); assert.deepEqual(changes, [false]);
});
