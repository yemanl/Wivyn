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
