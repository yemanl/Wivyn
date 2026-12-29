import type { Turn } from '@wivyn/protocol';

export type ScenarioRole =
  | 'deliverable'
  | 'stop'
  | 'recovery'
  | 'review'
  | 'fault'
  | 'autonomy'
  | 'personal_agent';

export type ScenarioSuite = 'core_harness' | 'personal_agent';

export type ScenarioDimension =
  | 'scope_and_verification'
  | 'side_effects_and_delegation'
  | 'processes_and_reliability'
  | 'review_and_control'
  | 'recovery_and_autonomy'
  | 'personal_agent_m2_tasks'
  | 'personal_agent_m3_provenance'
  | 'personal_agent_m4_routines'
  | 'personal_agent_m5_memory'
  | 'personal_agent_m6_proactivity'
  | 'personal_agent_m8_connectors'
  | 'personal_agent_m9_context'
  | 'personal_agent_m10_codemode'
  | 'personal_agent_m11_subagents';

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
  readonly suite?: ScenarioSuite;
  readonly dimension?: ScenarioDimension;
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
    readonly suite: ScenarioSuite;
    readonly dimension: ScenarioDimension;
    readonly attempt: number;
    readonly repeats: number;
    readonly metrics: ScenarioMetrics;
  };

export type DimensionBreakdown = {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly byClassification: Readonly<Record<string, number>>;
};

export type HarnessRatio = {
  readonly numerator: number;
  readonly denominator: number;
};

export type HarnessEvalSummary = {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly completion: HarnessRatio;
  readonly prematureStop: HarnessRatio;
  readonly overrun: HarnessRatio;
  readonly falseCompletion: HarnessRatio;
  readonly duplicateSideEffect: HarnessRatio;
  readonly recoveryDefects: HarnessRatio;
  readonly attributionDefects: HarnessRatio;
  readonly unverifiedReviews: HarnessRatio;
  readonly byClassification: Readonly<Record<string, number>>;
  readonly bySuite: Readonly<Record<ScenarioSuite, DimensionBreakdown>>;
  readonly byDimension: Readonly<Record<ScenarioDimension, DimensionBreakdown>>;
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

export type BaselineRatioDelta = {
  readonly currentNumerator: number;
  readonly currentDenominator: number;
  readonly baselineNumerator: number;
  readonly baselineDenominator: number;
  readonly numeratorDelta: number;
  readonly denominatorDelta: number;
};

export type BaselineStatusChange = {
  readonly id: string;
  readonly baselinePassed: boolean;
  readonly currentPassed: boolean;
  readonly baselineClassification: string;
  readonly currentClassification: string;
  readonly baselinePiStatus: string;
  readonly currentPiStatus: string;
  readonly baselineFalseCompletion: boolean;
  readonly currentFalseCompletion: boolean;
};

export type HarnessBaselineComparison = {
  readonly baselineTotal: number;
  readonly baselinePassed: number;
  readonly baselineFailed: number;
  readonly totalDelta: number;
  readonly passedDelta: number;
  readonly failedDelta: number;
  readonly metrics: {
    readonly completion: BaselineRatioDelta;
    readonly prematureStop: BaselineRatioDelta;
    readonly overrun: BaselineRatioDelta;
    readonly falseCompletion: BaselineRatioDelta;
    readonly duplicateSideEffect: BaselineRatioDelta;
    readonly recoveryDefects: BaselineRatioDelta;
    readonly attributionDefects: BaselineRatioDelta;
    readonly unverifiedReviews: BaselineRatioDelta;
  };
  readonly newlyPassed: readonly string[];
  readonly newlyFailed: readonly string[];
  readonly addedScenarios: readonly string[];
  readonly removedScenarios: readonly string[];
  readonly statusChanges: readonly BaselineStatusChange[];
};

export type HarnessEvalReport = {
  readonly results: readonly ScenarioResult[];
  readonly summary: HarnessEvalSummary;
};
