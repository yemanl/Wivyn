import { ConfirmationAction } from '../../components/ai-elements/confirmation';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionReview } from './ActionReview.js';
import type { ActionDecision, ActionResult } from '@wivyn/contracts';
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
  for (const button of buttons(element)) button.props!.onClick!();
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

type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
function buttons(node: unknown): Node[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!node || typeof node !== 'object') return [];
  const value = node as Node;
  return [...(value.type === 'button' || value.type === ConfirmationAction ? [value] : []), ...buttons(value.props?.children)];
}

test('an approved record offers explicit owner re-confirmation only when the parent wires it', () => {
  const approved: ActionResult = { ...result, status: 'approved' };
  assert.doesNotMatch(renderToStaticMarkup(createElement(ActionReview, { result: approved, busy: false, onDecision: () => {} })), /Resume approved change/);
  let resumed = 0;
  const element = ActionReview({ result: approved, busy: false, onResume: () => { resumed++; }, onDecision: () => {} });
  const html = renderToStaticMarkup(element);
  assert.match(html, /Resume approved change/);
  assert.match(html, /work that already ran is never repeated/);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 2, 'Deny/Approve stay disabled');
  buttons(element.props.children).find(button => button.props?.children === 'Resume approved change')!.props!.onClick!();
  assert.equal(resumed, 1);
  for (const status of ['proposed', 'executing', 'applied', 'denied', 'stale', 'uncertain', 'failed'] as const) {
    assert.doesNotMatch(renderToStaticMarkup(createElement(ActionReview, { result: { ...result, status }, busy: false, onResume: () => {}, onDecision: () => {} })), /Resume approved change/);
  }
});

test('exact destination controls retain focusability but reject guarded callbacks and terminal decisions', () => {
  let writes = 0;
  for (const busy of [false, true]) {
    const element = ActionReview({ result, busy, preserveFocus: true, onDecision: () => writes++ });
    for (const button of buttons(element)) button.props!.onClick!();
  }
  assert.equal(writes, 2, 'only the two explicit unguarded proposed decisions');
  writes = 0;
  const ended = ActionReview({ result: { ...result, status: 'applied' }, busy: false, preserveFocus: true, onDecision: () => writes++ });
  for (const button of buttons(ended)) button.props!.onClick!(); assert.equal(writes, 0);
  const html = renderToStaticMarkup(createElement(ActionReview, { result, busy: true, preserveFocus: true, onDecision() {} }));
  assert.equal((html.match(/aria-disabled="true"/g) ?? []).length, 2); assert.doesNotMatch(html, / disabled=""/);
  assert.match(html, new RegExp(result.proposal.conversationId)); assert.match(html, new RegExp(result.proposal.proposalId));
});


test('shared library card keeps terminal answers visible and names expired/risk states without live-alerting every review', () => {
  for (const [status, reason, tone] of [['stale', 'expired', 'expired'], ['uncertain', 'none', 'risk'], ['failed', 'none', 'risk'], ['applied', 'none', undefined]] as const) {
    const html = renderToStaticMarkup(createElement(ActionReview, { result: { ...result, status, reason }, busy: false, onDecision() {} }));
    assert.match(html, /data-slot="alert" role="presentation"/);
    assert.match(html, /confirmation-source[^>]*>File action/);
    assert.match(html, /confirmation-effects/); assert.match(html, /data-effect="\+"/);
    assert.match(html, /confirmation-answers/);
    assert.match(html, /Approve exact change/); assert.match(html, />Deny</);
    assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
    if (tone) assert.match(html, new RegExp(`data-confirmation-tone="${tone}"`));
    else assert.doesNotMatch(html, /data-confirmation-tone/);
  }
});
