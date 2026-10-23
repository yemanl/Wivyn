import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionResult, RoutineProposalView } from '@wivyn/contracts';
import { actionDecision, fromActionResult, fromRoutineProposal, routineDecision } from './adapters';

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

const proposal = (state: RoutineProposalView['state'], expectedRevision = 0): RoutineProposalView => ({
  state,
  proposal: {
    proposalId: '00000000-0000-4000-8000-000000000003', routineId: '00000000-0000-4000-8000-000000000004',
    conversationId: '00000000-0000-4000-8000-000000000002', expectedRevision, digest: digest('d'),
    expiresAt: '2026-10-23T10:15:00.000Z', title: '每日摘要', content: '整理昨天的文章。',
    schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' }, capabilities: [], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600_000 },
  },
});

test('only a pending Routine proposal is open, and it expires on the Engine expiry', () => {
  const model = fromRoutineProposal(proposal('pending'));
  assert.equal(model.status, 'pending');
  assert.equal(model.expiresAt, Date.parse('2026-10-23T10:15:00.000Z'));
  assert.equal(fromRoutineProposal(proposal('expired')).status, 'expired');
  assert.equal(fromRoutineProposal(proposal('superseded')).status, 'stale');
  assert.equal(fromRoutineProposal(proposal('confirmed')).status, 'done');
});

test('a Routine confirmation binds the exact digest and revision of the preview', () => {
  const view = proposal('pending', 3);
  assert.deepEqual(routineDecision(view), { proposalId: view.proposal.proposalId, digest: digest('d'), expectedRevision: 3 });
});
