import type { ChangesetKind } from '@wivyn/protocol';

export type MindModule = 'memory' | 'emotion' | 'self' | 'pulse';
export type Pad = { valence: number; arousal: number; dominance: number };
export type Ord = -2 | -1 | 0 | 1 | 2;
export type TurnRef = { conversationId: string; requestId: string };
export type ChangesetOrigin = 'turn' | 'sleep' | 'tool' | 'owner' | 'rewind' | 'explore';
export type MindValue = null | boolean | number | string | readonly MindValue[] | { readonly [key: string]: MindValue };
export type Op = {
  group?:string;
  turn?:TurnRef;
  module: MindModule;
  op: string;
  id: string;
  before: MindValue;
  after: MindValue;
};
export type Rejection = { op: Op; reason: string };
export type ChangesetDraft = {
  origin: ChangesetOrigin;
  kind: ChangesetKind;
  id?:string;
  sleep?: { id:string; phase:number; data?:MindValue };
  turn?: TurnRef;
  summary: string;
  ops: readonly Op[];
  rejected?: readonly Rejection[];
  reverts?: string;
  /** Optional sanitized tool receipt persisted atomically inside the journal append transaction (not hashed). */
  toolReceipt?: { summary: string; build: (changesetId: string, rejected: readonly Rejection[]) => string } | undefined;
};
// Changesets journaled before kinds existed carry none, and their hash was taken without one.
export type ChangesetRecord = Omit<ChangesetDraft, 'kind' | 'toolReceipt'> & {
  kind?: ChangesetKind;
  id: string;
  seq: number;
  createdAt: number;
  rejected: readonly Rejection[];
  prevHash: Uint8Array;
  hash: Uint8Array;
};
export type ValidationContext = {
  origin: ChangesetOrigin;
  id?:string;
  sleep?: { id:string; phase:number; data?:MindValue };
  turn?: TurnRef;
  now: number;
  injected: ReadonlySet<string>;
  forgetting?:boolean;
};

export type DigestMismatch={seq:number;expected:Uint8Array;actual:Uint8Array};
export interface MindParticipant {
  checkDigest?(initial?:boolean):Promise<DigestMismatch|null>;
  readonly name: MindModule;
  validate(ops: readonly Op[], context: ValidationContext): readonly Rejection[];
  apply(changeset: ChangesetRecord): void;
  conflicts(changeset: ChangesetRecord): readonly Rejection[];
  appliedThrough(): number;
  digest(): Uint8Array;
  revertEffects?(record:ChangesetRecord,now:number):readonly Op[];
  onRewind?(turns: readonly TurnRef[], mode: 'remember' | 'erase'): readonly Op[];
}

declare module './module.js' {
  interface ContributionPoints { 'pulse.participant': MindParticipant }
}

export type EvidenceTurn = { requestId: string; entry: number; owner: string; wivyn: string };
export type MemoryEncodingContext = {
  conversationId: string; turns: readonly EvidenceTurn[];
  now: number; scope: string | null; valence: number; arousal: number; salience: number;
};
