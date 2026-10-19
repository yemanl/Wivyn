import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ManualTaskConfiguration } from './ManualTaskConfiguration.js';
import { createManualConfiguration } from './manual-configuration.js';
import { DEFAULT_EXECUTION_BUDGET, ExecutionBudgetSchema } from '@wivyn/contracts';
test('static presentation associates invalid editable text with range errors and uses UUID checkbox identities', async () => {
  const controller = createManualConfiguration(async () => [{ id: '11111111-1111-4111-8111-111111111111', label: '<b>Inert</b>' }], DEFAULT_EXECUTION_BUDGET, { conversationId: '22222222-2222-4222-8222-222222222222', content: 'Synthetic', retryOf: null });
  await controller.refresh(); controller.field('durationMs', 'Infinity'); assert.equal(controller.review(), null);
  const html = renderToStaticMarkup(createElement(ManualTaskConfiguration, { controller, state: controller.state(), disabled: false, onReview: () => false }));
  assert.match(html, /Task capabilities/); assert.match(html, /Execution allowance/); assert.match(html, /&lt;b&gt;Inert/); assert.doesNotMatch(html, /<b>/);
  assert.match(html, /value="Infinity"/); assert.match(html, /aria-invalid="true"/); assert.match(html, /aria-describedby="[^"]+-durationMs-help"/);
  assert.match(html, /role="alert">Enter a whole number from 1000 to 3600000 milliseconds/);
  assert.match(html, /type="checkbox" checked/); assert.match(html, /Model requests/); assert.match(html, /Tool executions/); assert.match(html, /Duration \(milliseconds\)/);
  controller.field('durationMs', '1001'); const review = controller.review()!; assert.deepEqual(ExecutionBudgetSchema.parse(review.budget), review.budget);
});

test('shared production task workspace exposes configuration before final review (regression for hardcoded full/default review)', async () => {
  const { TaskWorkspace } = await import('../../TaskWorkspace.js');
  const client = { capabilities: async () => [], tasks: async () => ({ items: [], next: null }) } as unknown as import('@wivyn/contracts').ProactiveClient;
  const html = renderToStaticMarkup(createElement(TaskWorkspace, { client, conversationId: '22222222-2222-4222-8222-222222222222' }));
  assert.match(html, /aria-label="Configure task"/); assert.match(html, /Task capabilities/);
  for (const label of ['Model requests', 'Tool executions', 'Duration (milliseconds)']) assert.ok(html.includes(label));
  assert.doesNotMatch(html, /Confirm and create task/);
});
