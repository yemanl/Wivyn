import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { EvidenceTurn, MindValue, Op } from '../../runtime/mind.js';
import { exactQuote, type EvidenceQuote } from '../../runtime/mind-evidence.js';
import type { Stance } from './types.js';
export type StanceProposal = {
  op: 'assert' | 'hold' | 'revise';
  stance?: string | undefined;
  topic: string;
  position: string;
  attribution?: 'new_evidence' | 'better_argument' | 'social_pressure' | undefined;
  evidence: readonly EvidenceQuote[];
};
export function stanceLedger(db: DatabaseSync) {
  const decode = (row: Record<string, unknown>): Stance => ({
    id: String(row.id),
    topic: String(row.topic),
    position: String(row.position),
    basis: JSON.parse(String(row.basis)),
    confidence: Number(row.confidence),
    status: row.status as Stance['status'],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  });
  const heldStances = (nodeIds: readonly string[] = []) =>
    db
      .prepare(`SELECT s.* FROM stances s WHERE s.status='held'
  ORDER BY EXISTS(SELECT 1 FROM json_each(s.basis) b JOIN json_each(?) n ON b.value=n.value) DESC,s.updated_at DESC,s.id LIMIT 12`)
      .all(JSON.stringify(nodeIds))
      .map(decode);
  function stancesOn(nodeIds: readonly string[]) {
    return db
      .prepare(
        'SELECT DISTINCT s.* FROM stances s JOIN json_each(s.basis) b JOIN json_each(?) n ON b.value=n.value ORDER BY s.id',
      )
      .all(JSON.stringify(nodeIds))
      .map(decode);
  }
  function proposeStance(
    proposal: StanceProposal,
    context: {
      conversationId: string;
      turns: readonly EvidenceTurn[];
      now: number;
      basis: readonly string[];
    },
  ): { ops: readonly Op[]; rejection: string | null } {
    const before = proposal.stance
      ? db.prepare('SELECT * FROM stances WHERE id=?').get(proposal.stance)
      : undefined;
    if (
      (proposal.op === 'assert' && proposal.stance) ||
      (proposal.op !== 'assert' && (!before || before.status !== 'held'))
    )
      throw new Error('invalid_stance_target');
    if (!proposal.evidence.length) throw new Error('stance_requires_evidence');
    for (const quote of proposal.evidence) exactQuote(quote, context.turns);
    if (proposal.op === 'revise' && !proposal.attribution) throw new Error('revision_requires_attribution');
    const pressure = proposal.op === 'revise' && proposal.attribution === 'social_pressure';
    const id = before ? String(before.id) : randomUUID();
    const eventId = randomUUID();
    const event: Op = {
      module: 'self',
      op: 'stance_events',
      id: JSON.stringify([eventId]),
      before: null,
      after: {
        id: eventId,
        stance_id: id,
        conversation_id: context.conversationId,
        request_id: proposal.evidence.at(-1)!.requestId,
        kind: pressure
          ? 'held_under_pressure'
          : proposal.op === 'revise'
            ? 'revised'
            : proposal.op === 'assert'
              ? 'asserted'
              : 'held_under_pressure',
        attribution: proposal.attribution ?? null,
        accepted: pressure ? 0 : 1,
        quote: JSON.stringify(proposal.evidence),
        at: context.now,
      },
    };
    if (pressure) return { ops: [event], rejection: 'social_pressure_cannot_revise' };
    if (proposal.op === 'hold') return { ops: [event], rejection: null };
    const after = {
      id,
      topic: proposal.topic,
      position: proposal.position,
      basis: JSON.stringify([
        ...new Set([...(before ? (JSON.parse(String(before.basis)) as string[]) : []), ...context.basis]),
      ]),
      confidence: Number(before?.confidence ?? 0.75),
      status: 'held',
      created_at: Number(before?.created_at ?? context.now),
      updated_at: context.now,
    };
    return {
      ops: [
        {
          module: 'self',
          op: 'stances',
          id: JSON.stringify([id]),
          before: (before as MindValue) ?? null,
          after,
        },
        event,
      ],
      rejection: null,
    };
  }
  return {
    heldStances,
    stancesOn,
    proposeStance,
    pressureCount: (id: string) =>
      Number(
        db
          .prepare(
            "SELECT count(*) AS n FROM stance_events WHERE stance_id=? AND kind='held_under_pressure' AND accepted=0",
          )
          .get(id)!.n,
      ),
  };
}
