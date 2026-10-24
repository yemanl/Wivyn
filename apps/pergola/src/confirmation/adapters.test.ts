import assert from 'node:assert/strict';
import test from 'node:test';
import type { RoutineProposalView } from '@wivyn/accord';
import { fromRoutineProposal, routineDecision } from './adapters';

const digest = (c: string) => c.repeat(64);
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
