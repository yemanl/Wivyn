import { Button } from '../../components/ui/button.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunReceipt } from './RunReceipt.js';
import type { RunReceiptState } from './run-receipt.js';
const id = '00000000-0000-4000-8000-000000000001';
const ack = { occurrenceId: id, routineId: id, revision: 3, kind: 'run_now' as const, scheduledAt: '2026-10-21T00:00:00.000Z', taskId: null, status: 'reserved' as const, reason: 'none' as const };
const state: RunReceiptState = { receipt: { conversationId: id, routineId: id, requestId: id, title: '<img src=x> 中文', acknowledgement: ack }, confirmed: null, status: 'idle', message: '' };
function render(value: RunReceiptState, connected = true) { return renderToStaticMarkup(React.createElement(RunReceipt, { state: value, connected, busy: false, onRefresh() {}, onOpen() {} })); }
test('receipt announces exact inert acknowledgement separately from last-confirmed admission and unavailable freshness', () => {
  const html = render(state); assert.match(html, /Original acknowledgement: reserved/); assert.match(html, /Engine-saved request time/); assert.match(html, /Saved revision 3/); assert.match(html, /not execution or completion/); assert.match(html, /No validated saved task destination/); assert.ok(!html.includes('<img')); assert.match(html, /&lt;img/); assert.ok(!html.includes('data-receipt-open'));
  const confirmed = { ...ack, taskId: id, status: 'settled' as const };
  const ready = render({ ...state, confirmed, status: 'ready' }); assert.match(ready, /Last confirmed scheduling state: settled/); assert.match(ready, /Original acknowledgement: reserved/); assert.match(ready, /data-receipt-open="" aria-disabled="false"/);
  const unavailable = render({ ...state, confirmed, status: 'unavailable', message: 'Read unavailable' }); assert.match(unavailable, /role="alert">Read unavailable/); assert.match(unavailable, /data-receipt-open="" aria-disabled="true"/); assert.match(unavailable, /Last confirmed/);
  const offline = render({ ...state, confirmed, status: 'ready' }, false); assert.match(offline, /data-receipt-open="" disabled=""/); assert.match(offline, /Disconnected/);
});
test('loading and stale controls guard callbacks and composition/229 keyboard activation', () => {
  let reads = 0, opens = 0;
  const tree = RunReceipt({ state: { ...state, confirmed: { ...ack, taskId: id, status: 'admitted' }, status: 'loading' }, connected: true, busy: false, onRefresh() { reads++; }, onOpen() { opens++; } });
  assert.ok(tree); const buttons = (tree.props.children as React.ReactElement<{ onClick(): void; onKeyDown(event: unknown): void }>[]).filter(el => React.isValidElement(el) && el.type === Button);
  assert.equal(buttons.length, 2); for (const button of buttons) button.props.onClick(); assert.equal(reads, 0); assert.equal(opens, 0);
  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) { let prevented = false; buttons[0]!.props.onKeyDown({ nativeEvent, preventDefault() { prevented = true; } }); assert.equal(prevented, true); }
});
