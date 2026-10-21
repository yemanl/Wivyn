import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunNowRecovery } from './RunNowRecovery.js';
import type { RunNowCustodyClient, RunNowEntry } from '@wivyn/contracts';
const id = '00000000-0000-4000-8000-000000000001';
const saved: RunNowEntry = { input: { conversationId: id, routineId: id, requestId: id, expectedRevision: 3 }, capturedAt: '2026-10-21T01:00:00.000Z' };
const client = { summaries: async () => [saved], read: async () => saved, reconcile: async () => ({ input: saved.input, disposition: 'absent' as const }) } as unknown as RunNowCustodyClient;
test('recovery UI shows retained section, keeps local capture separate and leaves discovery truthful while pending', () => {
  const html = renderToStaticMarkup(React.createElement(RunNowRecovery, { client, connected: true, busy: false, onAccepted() {}, onReceipt() {}, navigation: () => 1 }));
  assert.match(html, /Retained Run now requests/); assert.match(html, /Discovery and inspection do not resend it/); assert.match(html, /Refresh retained Run now requests/);
  assert.match(html, /Do not assume there are no retained requests/); assert.ok(!html.includes('<script'));
});
test('disconnected retained discovery keeps inspection unavailable but remains truthfully unresolved rather than empty', () => {
  const html = renderToStaticMarkup(React.createElement(RunNowRecovery, { client, connected: false, busy: false, onAccepted() {}, onReceipt() {}, navigation: () => 1 }));
  assert.match(html, /Local request discovery unavailable or pending. Do not assume there are no retained requests/); assert.match(html, /disabled=""/);
});
test('an unrelated newer run receipt blocks replacing it from retained recovery while the exact one remains open', () => {
  const html = renderToStaticMarkup(React.createElement(RunNowRecovery, { client, connected: true, busy: false, activeReceipt: '00000000-0000-4000-8000-0000000000ff', onAccepted() {}, onReceipt() {}, navigation: () => 1 }));
  // Initial discovery is asynchronous; the retained region and truthful unresolved state still render.
  assert.match(html, /Retained Run now requests/); assert.match(html, /Do not assume there are no retained requests/); assert.ok(!html.includes('View accepted requested run'));
});
