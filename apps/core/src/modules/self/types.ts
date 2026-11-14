import type { Ord, TurnRef } from '../../runtime/mind.js';

export type OwnerMode = 'exploring' | 'delivering' | 'venting' | 'chatting' | 'unknown';
export type OwnerState = TurnRef & { energy: Ord; load: Ord; mode: OwnerMode; note: string; at: number };
export type Expectation = TurnRef & {
  id: string; about: 'owner' | 'world' | 'self'; claim: string; confidence: 1 | 2 | 3;
  settleBy: number | null; outcome: boolean | null; settledRequest: string | null; settledAt: number | null;
};
export type Stance = {
  id: string; topic: string; position: string; basis: readonly string[]; confidence: number;
  status: 'held' | 'revised' | 'withdrawn'; createdAt: number; updatedAt: number;
};
export interface SelfApi {
  ground(now: number): { base: string; narrative: string; relationship: string };
  ownerState(now: number): OwnerState | null;
  pendingExpectations(conversationId: string): readonly Expectation[];
  stancesOn(nodeIds: readonly string[]): readonly Stance[];
}

declare module '../../runtime/module.js' {
  interface ModuleApis { self: SelfApi }
}
