import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionReview } from './ActionReview.js';
import type { ActionDecision, ActionResult } from '../../../../../packages/contracts/src/actions.js';
const result: ActionResult = {
  status: 'proposed', reason: 'none', proposal: { schemaVersion: 1,
    proposalId: '12345678-1234-4234-8234-123456789abc', conversationId: 'abcdefab-1234-4234-8234-123456789abc',
    operation: 'create_text', workspaceIdentity: 'fixture:1:2', path: 'note.txt', parentIdentity: '1:3', baseline: null,
    content: '<script>untrusted</script>\n', proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64),
    preview: { before: null, after: '<script>untrusted</script>\n', diff: '+<script>untrusted</script>\n' }, createdAt: 1_000, expiresAt: 601_000,
  },
};
test('review renders exact preview as escaped text, names scope, expiry and read/write distinction', () => {
  const html = renderToStaticMarkup(createElement(ActionReview, { result, busy: false, onDecision: () => {} }));
  assert.match(html, /&lt;script&gt;untrusted&lt;\/script&gt;/); assert.doesNotMatch(html, /<script>/);
  for (const text of ['note.txt', 'fixture:1:2', 'Ends with a newline.', 'Read access alone does not permit writing.', 'Approve exact change', 'Deny', '1970-01-01T00:10:01.000Z']) assert.ok(html.includes(text));
});
test('approval callbacks retain exact immutable identity and digest; buttons disable during pending or terminal states', () => {
  const decisions: ActionDecision[] = [];
  const element = ActionReview({ result, busy: false, onDecision: d => decisions.push(d) });
  const children = element.props.children as { type?: string; props?: { onClick?: () => void } }[];
  for (const button of children.filter(c => c?.type === 'button')) button.props!.onClick!();
  assert.deepEqual(decisions.map(d => d.decision), ['deny', 'approve']);
  for (const d of decisions) {
    assert.equal(d.proposalDigest, result.proposal.proposalDigest); assert.equal(d.proposalId, result.proposal.proposalId); assert.equal(d.conversationId, result.proposal.conversationId);
  }
  for (const [status, busy] of [['proposed', true], ['approved', false], ['applied', false], ['uncertain', false]] as const) {
    const html = renderToStaticMarkup(createElement(ActionReview, { result: { ...result, status }, busy, onDecision: () => {} }));
    assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
    if (status === 'uncertain') assert.match(html, /Inspect the target manually/);
  }
});
