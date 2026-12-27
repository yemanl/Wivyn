import type { EpisodeBasis } from '../../runtime/mind-episodes.js';
import type { Op, Pad, Rejection, MemoryEncodingContext, TurnRef } from '../../runtime/mind.js';
import type { StandingOrder } from '../automations/schema.js';
import type {
  TypedBatchState,
  TypedForgetContext,
  TypedForgetInput,
  TypedForgetPlan,
  TypedWriteContext,
  TypedWriteInput,
  TypedWritePlan,
} from './typed.js';
import type { TypedRecallInput, TypedRecallOutput } from './typed-recall.js';
import type {
  TypedConsolidationCandidateRecord,
  TypedConsolidationLegacyNode,
} from './typed-sleep.js';

/** A message of a past conversation that matched her `session_search`. */
export type SessionHit = {
  conversationId: string;
  title: string;
  project: string | null;
  role: 'owner' | 'wivyn';
  at: string;
  snippet: string;
};

export type NodeKind = 'episode' | 'concept' | 'belief' | 'procedure';
export type EdgeKind =
  | 'evokes'
  | 'caused_by'
  | 'refines'
  | 'contradicts'
  | 'relates_to'
  | 'similar_cue'
  | 'co_activated';
export type MemoryNode = {
  id: string;
  kind: NodeKind;
  title: string;
  content: string;
  whenToRecall: string;
  source: 'told' | 'observed' | 'inferred' | 'reflected';
  confidence: number;
  valence: number;
  arousal: number;
  salience: number;
  scope: string | null;
  status: 'active' | 'superseded' | 'archived';
  supersededBy: string | null;
  rewound: boolean;
  validFrom: number | null;
  validUntil: number | null;
  createdAt: number;
  expiredAt: number | null;
  accessCount: number;
  recentAccess: readonly number[];
  generation: number;
};
export type EvidenceQuote = { role: 'owner' | 'wivyn'; quote: string };
export type Recalled = { node: MemoryNode; score: number };
export type Tip = { id: string; title: string; whenToRecall: string };
export type Activation = {
  focus: readonly Recalled[];
  tips: readonly Tip[];
  markers: readonly (Pad & { weight: number })[];
};

export type ForgetTarget = { nodeId: string } | { turns: readonly TurnRef[] };
export type Cue = {
  nodeId: string;
  text: string;
  textHash: string;
  embedded: { model: string; textHash: string } | null;
};
export interface MemoryApi {
  editPlan(
    id: string,
    changes: { title?: string | undefined; content?: string | undefined; whenToRecall?: string | undefined },
    now: number,
  ): { ops: readonly Op[]; nodeId: string };
  reviewBeliefs(
    reviewed?: Readonly<Record<string, number>>,
  ): readonly { id: string; statement: string; support: readonly string[] }[];
  relatedEpisodes(
    statement: string,
    excluded: readonly string[],
    before: number,
    limit: number,
  ): readonly Recalled[];
  reappraise(ids: readonly string[], now: number): readonly Op[];
  replay(
    since: number,
    now: number,
  ): {
    episodes: readonly MemoryNode[];
    neighbors: readonly (MemoryNode | { id: string; kind: NodeKind; source: string; generation: number })[];
  };
  archive(now: number, signal?: AbortSignal): Promise<readonly Op[]>;
  reflect(
    raw: unknown,
    allowed: readonly string[],
    now: number,
  ): { ops: readonly Op[]; rejected: readonly Rejection[] };
  episodeBasis(ids: readonly string[]): readonly EpisodeBasis[];
  evidenceQuotes(ids: readonly string[]): Readonly<Record<string, readonly EvidenceQuote[]>>;
  evidenceNodes(turns: readonly TurnRef[]): readonly string[];
  cues(): readonly Cue[];
  hasCueData(): boolean;
  cueVectors(model: string): readonly { nodeId: string; vector: readonly number[] }[];
  writeCueVectors(
    input: {
      model: string;
      values: readonly { nodeId: string; textHash: string; vector: readonly number[] }[];
      now: number;
    },
    signal: AbortSignal,
  ): Promise<number>;
  clearCueVectors(model: string | null, limit: number): number;
  clearCueEdges(limit: number): readonly Op[];
  weaveBatches(input: {
    model: string;
    nodeIds: readonly string[] | null;
    after: string | null;
    now: number;
    signal: AbortSignal;
  }): AsyncGenerator<{ ops: readonly Op[]; cursor: string }, void>;
  search(
    query: string,
    options?: { project?: string; except?: string; limit?: number },
  ): Promise<{ sessions: SessionHit[] }>;
  invalidateSearchIndex(conversationId?: string): Promise<void>;
  forgetting(target: ForgetTarget, now: number): { ops: readonly Op[]; nodeIds: readonly string[] };
  propose(
    input: unknown,
    context: MemoryEncodingContext,
    typedBatchState?: TypedBatchState,
  ): { ops: readonly Op[]; rejected: readonly Rejection[] };
  blocked(turns: readonly { conversationId: string; requestId: string }[]): boolean;
  activate(cue: {
    text: string;
    cwd: string | null;
    mood: Pad;
    concerns: readonly string[];
    exclude: ReadonlySet<string>;
    now: number;
  }): Activation;
  recall(
    query: {
      text: string;
      kinds?: readonly NodeKind[];
      scope?: string;
      after?: number;
      before?: number;
      limit?: number;
    },
    signal?: AbortSignal,
  ): Promise<readonly Recalled[]>;
  used(input: { used: readonly string[]; injected: ReadonlySet<string>; now: number }): readonly Op[];
  nodes(ids: readonly string[]): readonly MemoryNode[];
  unconsolidated(now: number, since?: number): number;
  createTypedBatchState(): TypedBatchState;
  collapseAndOrderTypedOps(ops: readonly Op[], groupPrefix?: string): Op[];
  normalizeTypedFact(fact: string): string;
  findTypedConflictHint(
    recordPath: string,
    factId: string,
    factText: string,
    normalizedFact: string,
    historicalActiveFacts?: readonly {
      id: string;
      fact: string;
      normalizedFact: string;
      tokens: readonly string[];
      factDate: string;
    }[],
  ): { existingFactId: string; existingFact: string; factDate: string } | undefined;
  trimTypedCandidatesToBudget(
    candidates: {
      records: readonly TypedConsolidationCandidateRecord[];
      legacyNodes: readonly TypedConsolidationLegacyNode[];
      overflowRecordPaths?: readonly string[] | undefined;
      factHasMoreByPath?: Readonly<Record<string, boolean>> | undefined;
    },
    budgetTokens: number,
    formatInput: (batch: {
      typedRecords: readonly TypedConsolidationCandidateRecord[];
      legacyNodes: readonly TypedConsolidationLegacyNode[];
    }) => string,
    previousFactCursors?: Readonly<Record<string, { validFrom: number; id: string }>> | undefined,
  ): {
    records: TypedConsolidationCandidateRecord[];
    legacyNodes: TypedConsolidationLegacyNode[];
    deferredPaths: string[];
    factCursors: Record<string, { validFrom: number; id: string }>;
  };
  planTypedWrite(input: TypedWriteInput, context: TypedWriteContext, batchState?: TypedBatchState): TypedWritePlan;
  planTypedForget(input: TypedForgetInput, context: TypedForgetContext): TypedForgetPlan;
  recallTyped(input: TypedRecallInput, options?: { isChild?: boolean | undefined }): TypedRecallOutput;
  renderTypedMemoryPrompt(options?: { isChild?: boolean | undefined }): string | undefined;
  planLegacyMigration(standingOrders: readonly StandingOrder[] | null | undefined, now: number): readonly Op[];
  planStandingOrderSync(
    event: { kind: 'upsert'; order: StandingOrder } | { kind: 'delete'; id: string },
    now: number,
  ): readonly Op[];
  typedContextForReview(): { userProfile: readonly string[]; behavior: readonly string[] };
  typedConsolidationHygiene(now: number): readonly Op[];
  selectTypedConsolidationCandidates(
    since: number,
    now: number,
    options?: {
      priorityPaths?: readonly string[] | undefined;
      recentlyProcessedPaths?: readonly string[] | undefined;
      recentlyProcessedLegacyIds?: readonly string[] | undefined;
      legacyCursor?: {
        confidence: number;
        createdAt: number;
        id: string;
        sweepMaxCreatedAt?: number;
        arrivalWatermark?: number;
        arrivalCursor?: { confidence: number; createdAt: number; id: string; maxCreatedAt: number } | null;
      } | null | undefined;
      factCursors?: Readonly<Record<string, { validFrom: number; id: string }>> | undefined;
    },
  ): {
    records: TypedConsolidationCandidateRecord[];
    legacyNodes: TypedConsolidationLegacyNode[];
    overflowRecordPaths: string[];
    factHasMoreByPath: Record<string, boolean>;
    nextLegacyCursor?: {
      confidence: number;
      createdAt: number;
      id: string;
      sweepMaxCreatedAt?: number;
      arrivalWatermark?: number;
      arrivalCursor?: { confidence: number; createdAt: number; id: string; maxCreatedAt: number } | null;
    } | null;
  };
  planTypedSleepConsolidation(
    raw: unknown,
    allowedRecordPaths: ReadonlySet<string>,
    allowedLegacyNodeIds: ReadonlySet<string>,
    now: number,
    priorOps?: readonly Op[],
  ): { ops: readonly Op[]; rejected: readonly Rejection[] };
}
