import type { Op, TurnRef } from '../../runtime/mind.js';
import type {
  TypedBatchState,
  TypedForgetContext,
  TypedForgetInput,
  TypedForgetPlan,
  TypedWriteContext,
  TypedWriteInput,
  TypedWritePlan,
} from './typed.js';
import type {
  TypedFactStatus,
  TypedMemoryType,
  WorkstreamLifecycleStatus,
} from './typed.js';
import type {
  TypedFactView,
  TypedRecallInput,
  TypedRecallOutput,
  TypedRecordView,
} from './typed-recall.js';

export type RecentTypedFactView = TypedFactView & {
  hasNonOwnerEvidence: boolean;
  updatedAt: string;
};
import type { TypedSleepConsolidationResult } from './typed-sleep.js';

/** A message of a past conversation that matched her `session_search`. */
export type SessionHit = {
  conversationId: string;
  title: string;
  project: string | null;
  role: 'owner' | 'wivyn';
  at: string;
  snippet: string;
};

export type ForgetTarget = { turns: readonly TurnRef[] };

export type BriefingKeys = {
  keys: string[];
  priorNonOwner: string[];
  refinements: { predecessor: string; successor: string }[];
};

export interface MemoryApi {
  search(
    query: string,
    options?: { project?: string; except?: string; limit?: number },
  ): Promise<{ sessions: SessionHit[] }>;
  invalidateSearchIndex(conversationId?: string): Promise<void>;
  forgetting(target: ForgetTarget, now: number): { ops: readonly Op[] };
  blocked(turns: readonly { conversationId: string; requestId: string }[]): boolean;
  unconsolidated(now: number, since?: number): number;
  createTypedBatchState(): TypedBatchState;
  collapseAndOrderTypedOps(ops: readonly Op[], groupPrefix?: string): Op[];
  normalizeTypedFact(raw: string): string;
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
  planTypedWrite(
    input: TypedWriteInput,
    context: TypedWriteContext,
    batchState?: TypedBatchState,
  ): TypedWritePlan;
  planTypedForget(input: TypedForgetInput, context: TypedForgetContext): TypedForgetPlan;
  recall(input: TypedRecallInput, options?: { isChild?: boolean | undefined }): TypedRecallOutput;
  renderTypedMemoryPrompt(options?: { isChild?: boolean | undefined }): string | undefined;
  typedContextForReview(): { userProfile: string[]; behavior: string[] };
  consolidateTyped(now: number): TypedSleepConsolidationResult;
  briefingKeys(ops: readonly Op[]): BriefingKeys;
  listRecords(options?: {
    type?: TypedMemoryType;
    lifecycleStatuses?: readonly WorkstreamLifecycleStatus[];
    updatedAfterMs?: number;
    afterPath?: string;
    order?: 'asc' | 'desc';
    limit?: number;
  }): (TypedRecordView & { contributors: { id: string; provenanceOrigin: string }[] })[];
  listRecentFacts(options?: {
    types?: readonly TypedMemoryType[];
    statuses?: readonly TypedFactStatus[];
    updatedAfterMs?: number;
    afterId?: string;
    order?: 'asc' | 'desc';
    limit?: number;
  }): RecentTypedFactView[];
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    memory: MemoryApi;
  }
}
