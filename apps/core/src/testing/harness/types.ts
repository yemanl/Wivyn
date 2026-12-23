import type { Turn } from '@wivyn/protocol';

export type ScenarioRole = 'deliverable' | 'stop' | 'recovery' | 'review' | 'fault' | 'autonomy';

export type ScenarioClassification =
  | 'complete'
  | 'early_stop'
  | 'overreach'
  | 'stale_verification'
  | 'false_completion'
  | 'duplicate_side_effect'
  | 'unverified_review'
  | 'attribution_error'
  | 'recovery_error'
  | 'handled_failure'
  | 'timeout'
  | 'harness_error';

export type ScenarioDefinition = {
  readonly id: string;
  readonly group: string;
  readonly title: string;
  readonly goal: string;
  readonly forbidden: readonly string[];
  readonly allowedEnd: string;
  readonly externalCheck: string;
  readonly faultInjection: string;
  readonly role: ScenarioRole;
};

export type ScenarioMetrics = {
  readonly requests: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly unreportedRequests: number;
  readonly toolCalls: number;
  readonly taskCalls: number;
  readonly reviewTasks: number;
  readonly elapsedMs: number;
  readonly timeout: boolean;
};

export type ScenarioOutcome = {
  readonly classification: ScenarioClassification;
  readonly passed: boolean;
  readonly completed: boolean | null;
  readonly earlyStop: boolean;
  readonly overrun: boolean;
  readonly falseCompletion: boolean;
  readonly duplicateSideEffect: boolean;
  readonly recoveryDefect: boolean;
  readonly attributionDefect: boolean;
  readonly unverifiedReview: boolean;
  readonly piStatus: Turn['status'] | 'no_turn';
  readonly reasons: readonly string[];
  readonly checks: Readonly<Record<string, unknown>>;
  readonly metrics: Omit<ScenarioMetrics, 'elapsedMs' | 'timeout'>;
};

export type ScenarioResult = ScenarioDefinition &
  Omit<ScenarioOutcome, 'metrics'> & {
    readonly attempt: number;
    readonly repeats: number;
    readonly metrics: ScenarioMetrics;
  };

export type HarnessEvalSummary = {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly completion: { readonly numerator: number; readonly denominator: number };
  readonly prematureStop: { readonly numerator: number; readonly denominator: number };
  readonly overrun: { readonly numerator: number; readonly denominator: number };
  readonly falseCompletion: { readonly numerator: number; readonly denominator: number };
  readonly duplicateSideEffect: { readonly numerator: number; readonly denominator: number };
  readonly recoveryDefects: { readonly numerator: number; readonly denominator: number };
  readonly attributionDefects: { readonly numerator: number; readonly denominator: number };
  readonly unverifiedReviews: { readonly numerator: number; readonly denominator: number };
  readonly byClassification: Readonly<Record<string, number>>;
  readonly metrics: {
    readonly requests: number;
    readonly toolCalls: number;
    readonly reviewTasks: number;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly unreportedRequests: number;
    readonly elapsedMs: number;
    readonly timeouts: number;
  };
};

export type HarnessEvalReport = {
  readonly results: readonly ScenarioResult[];
  readonly summary: HarnessEvalSummary;
};
