import type { Op, Rejection, TurnRef } from '../../runtime/mind.js';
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
import type { TypedConsolidationCandidateRecord } from './typed-sleep.js';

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
  trimTypedCandidatesToBudget(
    candidates: {
      records: readonly TypedConsolidationCandidateRecord[];
      overflowRecordPaths?: readonly string[] | undefined;
      factHasMoreByPath?: Readonly<Record<string, boolean>> | undefined;
    },
    budgetTokens: number,
    formatInput: (batch: {
      typedRecords: readonly TypedConsolidationCandidateRecord[];
    }) => string,
    previousFactCursors?: Readonly<Record<string, { validFrom: number; id: string }>> | undefined,
  ): {
    records: TypedConsolidationCandidateRecord[];
    deferredPaths: string[];
    factCursors: Record<string, { validFrom: number; id: string }>;
  };
  planTypedWrite(
    input: TypedWriteInput,
    context: TypedWriteContext,
    batchState?: TypedBatchState,
  ): TypedWritePlan;
  planTypedForget(input: TypedForgetInput, context: TypedForgetContext): TypedForgetPlan;
  recall(input: TypedRecallInput, options?: { isChild?: boolean | undefined }): TypedRecallOutput;
  renderTypedMemoryPrompt(options?: { isChild?: boolean | undefined }): string | undefined;
  typedContextForReview(): { userProfile: string[]; behavior: string[] };
  typedConsolidationHygiene(now: number): readonly Op[];
  selectTypedConsolidationCandidates(
    since: number,
    now: number,
    options?: {
      deferredPaths?: readonly string[] | undefined;
      factCursors?: Readonly<Record<string, { validFrom: number; id: string }>> | undefined;
    },
  ): {
    records: TypedConsolidationCandidateRecord[];
    overflowRecordPaths: string[];
    factHasMoreByPath: Record<string, boolean>;
  };
  planTypedSleepConsolidation(
    raw: unknown,
    allowedRecordPaths: ReadonlySet<string>,
    now: number,
    priorOps?: readonly Op[],
  ): { ops: readonly Op[]; rejected: readonly Rejection[] };
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    memory: MemoryApi;
  }
}
