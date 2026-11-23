import type { selfReview, ReviewContext } from './review.js';
import type { EpisodeBasis } from '../../runtime/mind-episodes.js';
import type { StanceProposal } from './stances.js';
import type { EvidenceQuote } from '../../runtime/mind-evidence.js';
import type { ExpectationProposal } from './expectations.js';
import type { EvidenceTurn, Op, Ord, TurnRef } from '../../runtime/mind.js';

export type OwnerMode = 'exploring' | 'delivering' | 'venting' | 'chatting' | 'unknown';
export type OwnerState = TurnRef & { energy: Ord; load: Ord; mode: OwnerMode; note: string; at: number };
export type Expectation = TurnRef & {
  id: string;
  about: 'owner' | 'world' | 'self';
  claim: string;
  confidence: 1 | 2 | 3;
  probability: number;
  settleBy: number | null;
  outcome: boolean | null;
  settledRequest: string | null;
  settledAt: number | null;
};
export type Stance = {
  id: string;
  topic: string;
  position: string;
  basis: readonly string[];
  confidence: number;
  status: 'held' | 'revised' | 'withdrawn';
  createdAt: number;
  updatedAt: number;
};
export interface SelfApi {
  reviewState(
    reviewed?: Readonly<Record<string, number>>,
  ): ReturnType<ReturnType<typeof selfReview>['state']>;
  reviewPlan(raw: unknown, context: ReviewContext): ReturnType<ReturnType<typeof selfReview>['plan']>;
  forgetEpisodes(ids: readonly string[], remaining: readonly EpisodeBasis[], now: number): readonly Op[];
  ownerState(now: number): OwnerState | null;
  proposeOwnerState(state: Omit<OwnerState, keyof TurnRef | 'at'>, turn: TurnRef, now: number): Op;
  heldStances(nodeIds?: readonly string[]): readonly Stance[];
  stancesOn(nodeIds: readonly string[]): readonly Stance[];
  pressureCount(stanceId: string): number;
  proposeStance(
    proposal: StanceProposal,
    context: {
      conversationId: string;
      turns: readonly EvidenceTurn[];
      now: number;
      basis: readonly string[];
    },
  ): { ops: readonly Op[]; rejection: string | null };
  pendingExpectations(now: number): readonly Expectation[];
  expireExpectations(now: number): readonly Op[];
  expect(proposal: ExpectationProposal, turn: TurnRef, now: number): Op;
  settleExpectation(
    proposal: { id: string; outcome: boolean; evidence: readonly EvidenceQuote[] },
    context: { conversationId: string; turns: readonly EvidenceTurn[]; now: number },
  ): { op: Op; missed: boolean };
  ground(
    now: number,
    conversationCreatedAt?: number,
  ): { base: string; narrative: string; relationship: string };
  heldDispositions(
    now: number,
    conversationCreatedAt?: number,
  ): readonly { kind: string; statement: string }[];
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    self: SelfApi;
  }
}
