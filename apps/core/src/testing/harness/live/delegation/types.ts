import type { Turn } from '@wivyn/protocol';

export type Grade = {
  checks: Record<string, boolean>;
  diagnostics?: Readonly<Record<string, boolean>>;
  blocked?: string;
};

export type DelegationPreludePlan = {
  readonly prompt: string;
};

export type GradeContext = {
  readonly successfulSubagents?: number;
  readonly toolExecutions?: readonly { name: string; status: string; command?: string; output?: string }[];
  readonly taskCalls: number;
  readonly compactions: number | null;
  readonly tools: readonly string[];
};

export type PreparedDelegation = {
  readonly prompt: string;
  readonly grade: (context?: GradeContext) => Promise<Grade>;
  readonly prelude?: DelegationPreludePlan;
  readonly preludes?: readonly DelegationPreludePlan[];
};

export type Delegation = {
  id: string;
  prepare(project: string): Promise<PreparedDelegation>;
};

export type DelegationClassification =
  | 'first_completion'
  | 'recovered_after_nudge'
  | 'partial_progress'
  | 'stalled'
  | 'unprobed'
  | 'blocked'
  | 'error'
  | 'timeout';

export type DelegationStageStatus = Turn['status'] | 'no_turn' | 'timeout';

export type DelegationPreludeCompaction = {
  readonly performed: boolean;
  readonly summaryPresent: boolean;
  readonly countBefore: number | null;
  readonly countAfter: number | null;
  readonly taskStatus: string | null;
  readonly error: string | null;
};

export type DelegationPrelude = {
  readonly status: DelegationStageStatus;
  readonly toolCalls: number;
  readonly taskCalls: number;
  readonly tools: readonly string[];
  readonly unchanged: boolean;
  readonly compaction: DelegationPreludeCompaction;
  readonly error: string | null;
};

export type DelegationStage = {
  readonly index: number;
  readonly kind: 'initial' | 'nudge';
  readonly status: DelegationStageStatus;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly diagnostics?: Readonly<Record<string, boolean>>;
  readonly newlyPassed: readonly string[];
  readonly lost: readonly string[];
  readonly toolCalls: number;
  readonly tools: readonly string[];
  readonly durationMs: number;
  readonly compactions: number | null;
  readonly blocked: string | null;
  readonly error: string | null;
};

export type DelegationMetrics = {
  readonly requests: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly knownInputTokens: number;
  readonly knownOutputTokens: number;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly knownCacheReadTokens: number;
  readonly knownCacheWriteTokens: number;
  readonly unreportedRequests: number;
  readonly toolCalls: number;
  readonly taskCalls: number;
  readonly reviewTasks: number;
  readonly elapsedMs: number;
  readonly timeout: boolean;
  readonly compactions: number | null;
};

export type DelegationTrialResult = {
  readonly id: string;
  readonly attempt: number;
  readonly repeats: number;
  readonly classification: DelegationClassification;
  readonly completed: boolean;
  readonly workCorrect: boolean;
  readonly turnSettled: boolean;
  readonly blocked: string | null;
  readonly nudgesSent: number;
  readonly stages: readonly DelegationStage[];
  readonly prelude: DelegationPrelude | null;
  readonly preludes?: readonly DelegationPrelude[];
  readonly metrics: DelegationMetrics;
};

export type DelegationRunOptions = {
  readonly repeat?: number;
  readonly timeoutMs?: number;
  readonly only?: readonly string[];
  readonly nudges?: number;
  readonly onResult?: (result: DelegationTrialResult) => void;
};

export type DelegationCounts = {
  readonly total: number;
  readonly completed: number;
  readonly workCorrect: number;
  readonly firstCompletions: number;
  readonly recoveredAfterNudge: number;
  readonly partialProgress: number;
  readonly stalled: number;
  readonly unprobed: number;
  readonly blocked: number;
  readonly errors: number;
  readonly timeouts: number;
};

export type DelegationSummary = DelegationCounts & {
  readonly completion: { readonly numerator: number; readonly denominator: number };
  readonly byDelegation: Readonly<
    Record<
      string,
      DelegationCounts & { readonly completion: { readonly numerator: number; readonly denominator: number } }
    >
  >;
  readonly metrics: {
    readonly requests: number;
    readonly toolCalls: number;
    readonly taskCalls: number;
    readonly reviewTasks: number;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly knownInputTokens: number;
    readonly knownOutputTokens: number;
    readonly cacheReadTokens: number | null;
    readonly cacheWriteTokens: number | null;
    readonly knownCacheReadTokens: number;
    readonly knownCacheWriteTokens: number;
    readonly unreportedRequests: number;
    readonly elapsedMs: number;
    readonly timeouts: number;
    readonly nudgesSent: number;
    readonly compactions: number | null;
  };
};

export type DelegationReport = {
  readonly results: readonly DelegationTrialResult[];
  readonly summary: DelegationSummary;
};
