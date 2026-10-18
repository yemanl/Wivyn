import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TaskConfirmationRecovery } from './TaskConfirmationRecovery.js';
import { createConfirmationRecovery } from './confirmation-recovery.js';
import type { ReviewedTaskAdmission } from '@wivyn/contracts';
test('exact saved review is labelled inert wrapped text; absent/matched actions do not exchange authority', async () => {
  const input: ReviewedTaskAdmission = { conversationId: 'source-b', taskId: 'original-task', requestId: 'original-request', content: '<script>inert 中文</script>', capabilities: [{ id: 'original-capability', label: '<b>saved label</b>' }], retryOf: 'old-attention', budget: { modelRequests: 2, toolCalls: 3, durationMs: 4000 } };
  const c = createConfirmationRecovery({ summaries: async () => [input], read: async () => input, reconcile: async () => ({ input, disposition: 'absent' }), retry: async () => {}, release: async () => {}, acknowledge: async () => {} });
  await c.refresh(); await c.inspect({ conversationId: input.conversationId, taskId: input.taskId, requestId: input.requestId });
  const html = renderToStaticMarkup(React.createElement(TaskConfirmationRecovery, { controller: c, connected: true }));
  assert.match(html, /Exact saved task confirmation/); assert.match(html, /&lt;script&gt;inert 中文&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.match(html, /original-capability/); assert.match(html, /old-attention/); assert.match(html, /4000 milliseconds/);
  assert.match(html, /aria-disabled="true">Acknowledge admitted confirmation/); assert.match(html, /Verified absent/);
});
test('latched cleanup failure announces admitted work separately from uncertain local removal after disconnect', async () => {
  const input: ReviewedTaskAdmission = { conversationId: 'source', taskId: 'task', requestId: 'request', content: 'Exact admitted instructions', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, retryOf: null };
  let broken = false;
  const unavailable = () => { throw new Error('confirmation_uncertain'); };
  const c = createConfirmationRecovery({ summaries: async () => broken ? unavailable() : [input], read: async () => broken ? unavailable() : input,
    reconcile: async () => ({ input, disposition: 'matched' }), retry: async () => { throw new Error('must_not_retry'); }, release: async () => { throw new Error('must_not_release'); }, acknowledge: async () => { broken = true; unavailable(); } });
  await c.refresh(); await c.inspect(input); await c.acknowledge(); c.connection(false);
  const html = renderToStaticMarkup(React.createElement(TaskConfirmationRecovery, { controller: c, connected: false }));
  assert.match(html, /role="alert">The exact task was admitted\./);
  assert.match(html, /Local cleanup is unresolved/); assert.match(html, /Engine disconnected/);
  assert.match(html, /aria-disabled="true">Retry original confirmation/); assert.equal(c.blocked('any-origin'), true);
});
