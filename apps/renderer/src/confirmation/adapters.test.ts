import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionResult } from '@wivyn/contracts';
import { actionDecision, fromActionResult } from './adapters';

const digest = (c: string) => c.repeat(64);
const action = (operation: 'create_text' | 'replace_text', status: ActionResult['status'] = 'proposed', reason: ActionResult['reason'] = 'none'): ActionResult => ({
  status, reason,
  proposal: {
    schemaVersion: 1, proposalId: '00000000-0000-4000-8000-000000000001', conversationId: '00000000-0000-4000-8000-000000000002',
    operation, workspaceIdentity: 'w', path: 'notes.md', parentIdentity: 'p', baseline: null, content: 'b\n', proposedDigest: digest('a'),
    preview: { before: operation === 'replace_text' ? 'a\n' : null, after: 'b\n', diff: '' }, previewDigest: digest('b'),
    createdAt: 0, expiresAt: 600_000, proposalDigest: digest('c'),
  },
});

test('replacing a file needs a hold; creating one does not', () => {
  assert.equal(fromActionResult(action('replace_text')).irreversible, true);
  assert.equal(fromActionResult(action('create_text')).irreversible, false);
});

test('the decision binds the exact proposal digest, identical on every retry', () => {
  const result = action('replace_text');
  const first = actionDecision(result, 'approve');
  assert.deepEqual(first, actionDecision(result, 'approve'));
  assert.equal(first.proposalDigest, result.proposal.proposalDigest);
});

test('only a proposed Action is open for an answer', () => {
  assert.equal(fromActionResult(action('create_text')).status, 'pending');
  assert.equal(fromActionResult(action('create_text', 'stale', 'expired')).status, 'expired');
  assert.equal(fromActionResult(action('create_text', 'stale', 'target_changed')).status, 'stale');
  assert.equal(fromActionResult(action('create_text', 'applied')).status, 'done');
});
