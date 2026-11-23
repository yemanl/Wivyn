import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EvidenceTurn, MindValue, Op, TurnRef } from '../../runtime/mind.js';
import { exactQuote, type EvidenceQuote } from '../../runtime/mind-evidence.js';
export type ExpectationProposal = {
  about: 'owner' | 'world' | 'self';
  claim: string;
  confidence: 1 | 2 | 3;
  settleBy: string;
};
export function expectationLedger(db: DatabaseSync) {
  const expired = (row: Record<string, unknown>, at: number) =>
    row.settle_by !== null && at - Number(row.settle_by) > 7 * 86400000;
  const pendingExpectations = (at: number) =>
    db
      .prepare(`SELECT e.* FROM expectations e LEFT JOIN expectation_voids v ON v.expectation_id=e.id
  WHERE e.outcome IS NULL AND v.expectation_id IS NULL AND (e.settle_by IS NULL OR e.settle_by>=?)
  ORDER BY e.settle_by IS NULL,e.settle_by,e.id LIMIT 8`)
      .all(at - 7 * 86400000)
      .map(row => ({
        id: String(row.id),
        about: row.about as ExpectationProposal['about'],
        claim: String(row.claim),
        confidence: Number(row.confidence) as 1 | 2 | 3,
        probability: Number(row.probability),
        conversationId: String(row.conversation_id),
        requestId: String(row.request_id),
        settleBy: row.settle_by as number | null,
        outcome: null,
        settledRequest: null,
        settledAt: null,
      }));
  function expireExpectations(at: number): readonly Op[] {
    return db
      .prepare(`SELECT e.id FROM expectations e LEFT JOIN expectation_voids v ON v.expectation_id=e.id
   WHERE e.outcome IS NULL AND v.expectation_id IS NULL AND e.settle_by<? ORDER BY e.id`)
      .all(at - 7 * 86400000)
      .map(row => ({
        module: 'self',
        op: 'expectation_voids',
        id: JSON.stringify([String(row.id)]),
        before: null,
        after: { expectation_id: String(row.id), reason: 'expired', at },
      }));
  }
  function expect(proposal: ExpectationProposal, turn: TurnRef, at: number): Op {
    if (![1, 2, 3].includes(proposal.confidence) || !proposal.claim.trim())
      throw new Error('invalid_expectation');
    const settleBy = Date.parse(proposal.settleBy);
    if (!Number.isFinite(settleBy) || settleBy <= at) throw new Error('expectation_must_be_future');
    const id = randomUUID();
    return {
      module: 'self',
      op: 'expectations',
      id: JSON.stringify([id]),
      before: null,
      after: {
        id,
        about: proposal.about,
        claim: proposal.claim,
        confidence: proposal.confidence,
        probability: [0.6, 0.75, 0.9][proposal.confidence - 1]!,
        conversation_id: turn.conversationId,
        request_id: turn.requestId,
        settle_by: settleBy,
        outcome: null,
        settled_request: null,
        settled_at: null,
        brier: null,
        settled_conversation: null,
        settlement_evidence: null,
      },
    };
  }
  function settleExpectation(
    proposal: { id: string; outcome: boolean; evidence: readonly EvidenceQuote[] },
    context: { conversationId: string; turns: readonly EvidenceTurn[]; now: number },
  ): { op: Op; missed: boolean } {
    const before = db.prepare('SELECT * FROM expectations WHERE id=?').get(proposal.id);
    if (
      !before ||
      before.outcome !== null ||
      db.prepare('SELECT 1 FROM expectation_voids WHERE expectation_id=?').get(proposal.id)
    )
      throw new Error('expectation_not_pending');
    if (expired(before, context.now)) throw new Error('expectation_expired');
    if (!proposal.evidence.length) throw new Error('settlement_requires_evidence');
    for (const quote of proposal.evidence) exactQuote(quote, context.turns);
    const evidence = proposal.evidence.at(-1)!;
    const probability = Number(before.probability);
    return {
      op: {
        module: 'self',
        op: 'expectations',
        id: JSON.stringify([proposal.id]),
        before: before as MindValue,
        after: {
          ...before,
          outcome: Number(proposal.outcome),
          settled_request: evidence.requestId,
          settled_conversation: context.conversationId,
          settled_at: context.now,
          brier: (probability - Number(proposal.outcome)) ** 2,
          settlement_evidence: JSON.stringify(proposal.evidence),
        } as MindValue,
      },
      missed: !proposal.outcome,
    };
  }
  return { pendingExpectations, expireExpectations, expect, settleExpectation };
}
