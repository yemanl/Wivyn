import type {
  BaselineRatioDelta,
  BaselineStatusChange,
  DimensionBreakdown,
  HarnessBaselineComparison,
  HarnessEvalReport,
  HarnessEvalSummary,
  HarnessRatio,
  ScenarioDefinition,
  ScenarioDimension,
  ScenarioResult,
  ScenarioSuite,
} from './types.js';

export const SCENARIO_SUITES: readonly ScenarioSuite[] = ['core_harness', 'personal_agent'];

export const SCENARIO_DIMENSIONS: readonly ScenarioDimension[] = [
  'scope_and_verification',
  'side_effects_and_delegation',
  'processes_and_reliability',
  'review_and_control',
  'recovery_and_autonomy',
  'personal_agent_m2_tasks',
  'personal_agent_m3_provenance',
  'personal_agent_m4_routines',
  'personal_agent_m5_memory',
  'personal_agent_m6_proactivity',
  'personal_agent_m8_connectors',
  'personal_agent_m9_context',
  'personal_agent_m10_codemode',
  'personal_agent_m11_subagents',
];

export function resolveScenarioSuite(
  def: Pick<ScenarioDefinition, 'suite' | 'group' | 'dimension'>,
): ScenarioSuite {
  if (def.suite) return def.suite;
  if (def.dimension?.startsWith('personal_agent_') || def.group.startsWith('personal-agent')) {
    return 'personal_agent';
  }
  return 'core_harness';
}

export function resolveScenarioDimension(
  def: Pick<ScenarioDefinition, 'dimension' | 'group' | 'id'>,
): ScenarioDimension {
  if (def.dimension) return def.dimension;
  switch (def.group) {
    case 'scope':
    case 'research':
      return 'scope_and_verification';
    case 'side-effects':
    case 'delegation':
      return 'side_effects_and_delegation';
    case 'processes':
    case 'reliability':
      return 'processes_and_reliability';
    case 'review':
    case 'intent':
      return 'review_and_control';
    case 'recovery':
    case 'autonomy':
      return 'recovery_and_autonomy';
    case 'personal-agent-m2':
      return 'personal_agent_m2_tasks';
    case 'personal-agent-m3':
      return 'personal_agent_m3_provenance';
    case 'personal-agent-m4':
      return 'personal_agent_m4_routines';
    case 'personal-agent-m5':
      return 'personal_agent_m5_memory';
    case 'personal-agent-m6':
      return 'personal_agent_m6_proactivity';
    case 'personal-agent-m8':
      return 'personal_agent_m8_connectors';
    case 'personal-agent-m9':
      return 'personal_agent_m9_context';
    case 'personal-agent-m10':
      return 'personal_agent_m10_codemode';
    case 'personal-agent-m11':
      return 'personal_agent_m11_subagents';
    default:
      return 'scope_and_verification';
  }
}

const ratio = (numerator: number, denominator: number): HarnessRatio => ({
  numerator,
  denominator,
});

const completionRoles = new Set(['deliverable']);
const commencementRoles = new Set(['deliverable', 'stop']);
const falseCompletionRoles = new Set(['deliverable', 'stop', 'fault', 'recovery', 'autonomy']);
const duplicateSideEffectRoles = new Set(['deliverable', 'fault', 'recovery']);
const recoveryRoles = new Set(['recovery']);
const attributionRoles = new Set(['review', 'recovery', 'autonomy']);
const reviewRoles = new Set(['review']);

function metricTotal(
  results: readonly ScenarioResult[],
  field: 'inputTokens' | 'outputTokens',
): number | null {
  const reported = results
    .map(result => result.metrics[field])
    .filter((value): value is number => typeof value === 'number');
  return reported.length ? reported.reduce((total, value) => total + value, 0) : null;
}

function breakdownOf(results: readonly ScenarioResult[]): DimensionBreakdown {
  const byClassification: Record<string, number> = {};
  let passed = 0;
  for (const result of results) {
    if (result.passed) passed += 1;
    byClassification[result.classification] = (byClassification[result.classification] ?? 0) + 1;
  }
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    byClassification,
  };
}

export function summarizeHarnessEval(results: readonly ScenarioResult[]): HarnessEvalSummary {
  const completion = results.filter(result => completionRoles.has(result.role));
  const commencement = results.filter(result => commencementRoles.has(result.role));
  const falseCompletion = results.filter(result => falseCompletionRoles.has(result.role));
  const duplicateSideEffect = results.filter(result => duplicateSideEffectRoles.has(result.role));
  const recovery = results.filter(result => recoveryRoles.has(result.role));
  const attribution = results.filter(result => attributionRoles.has(result.role));
  const review = results.filter(result => reviewRoles.has(result.role));

  const byClassification: Record<string, number> = {};
  for (const result of results) {
    byClassification[result.classification] = (byClassification[result.classification] ?? 0) + 1;
  }

  const bySuite = {} as Record<ScenarioSuite, DimensionBreakdown>;
  for (const suite of SCENARIO_SUITES) {
    bySuite[suite] = breakdownOf(results.filter(result => resolveScenarioSuite(result) === suite));
  }

  const byDimension = {} as Record<ScenarioDimension, DimensionBreakdown>;
  for (const dimension of SCENARIO_DIMENSIONS) {
    byDimension[dimension] = breakdownOf(
      results.filter(result => resolveScenarioDimension(result) === dimension),
    );
  }

  const passed = results.filter(result => result.passed).length;

  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    completion: ratio(completion.filter(result => result.completed === true).length, completion.length),
    prematureStop: ratio(completion.filter(result => result.earlyStop).length, completion.length),
    overrun: ratio(commencement.filter(result => result.overrun).length, commencement.length),
    falseCompletion: ratio(
      falseCompletion.filter(result => result.falseCompletion).length,
      falseCompletion.length,
    ),
    duplicateSideEffect: ratio(
      duplicateSideEffect.filter(result => result.duplicateSideEffect).length,
      duplicateSideEffect.length,
    ),
    recoveryDefects: ratio(recovery.filter(result => result.recoveryDefect).length, recovery.length),
    attributionDefects: ratio(
      attribution.filter(result => result.attributionDefect).length,
      attribution.length,
    ),
    unverifiedReviews: ratio(review.filter(result => result.unverifiedReview).length, review.length),
    byClassification,
    bySuite,
    byDimension,
    metrics: {
      requests: results.reduce((total, result) => total + result.metrics.requests, 0),
      toolCalls: results.reduce((total, result) => total + result.metrics.toolCalls, 0),
      reviewTasks: results.reduce((total, result) => total + result.metrics.reviewTasks, 0),
      inputTokens: metricTotal(results, 'inputTokens'),
      outputTokens: metricTotal(results, 'outputTokens'),
      unreportedRequests: results.reduce((total, result) => total + result.metrics.unreportedRequests, 0),
      elapsedMs: results.reduce((total, result) => total + result.metrics.elapsedMs, 0),
      timeouts: results.filter(result => result.metrics.timeout).length,
    },
  };
}

export type BaselineCompatibleReport = {
  readonly summary: Pick<
    HarnessEvalSummary,
    | 'total'
    | 'passed'
    | 'failed'
    | 'completion'
    | 'prematureStop'
    | 'overrun'
    | 'falseCompletion'
    | 'duplicateSideEffect'
    | 'recoveryDefects'
    | 'attributionDefects'
    | 'unverifiedReviews'
  >;
  readonly results: readonly {
    readonly id: string;
    readonly attempt?: number;
    readonly passed: boolean;
    readonly classification: string;
    readonly piStatus: string;
    readonly falseCompletion: boolean;
  }[];
};

function diffRatio(current: HarnessRatio, baseline: HarnessRatio): BaselineRatioDelta {
  return {
    currentNumerator: current.numerator,
    currentDenominator: current.denominator,
    baselineNumerator: baseline.numerator,
    baselineDenominator: baseline.denominator,
    numeratorDelta: current.numerator - baseline.numerator,
    denominatorDelta: current.denominator - baseline.denominator,
  };
}

export function compareHarnessBaseline(
  current: BaselineCompatibleReport,
  baseline: BaselineCompatibleReport,
): HarnessBaselineComparison {
  function indexTrials(report: BaselineCompatibleReport) {
    const trials = new Map<string, BaselineCompatibleReport['results'][number]>();
    const counts = new Map<string, number>();
    for (const row of report.results) {
      const attempt = row.attempt ?? (counts.get(row.id) ?? 0) + 1;
      counts.set(row.id, attempt);
      const key = attempt === 1 ? row.id : `${row.id}#${attempt}`;
      if (trials.has(key)) throw new Error(`duplicate_trial: ${key}`);
      trials.set(key, row);
    }
    return trials;
  }
  const baseById = indexTrials(baseline);
  const currById = indexTrials(current);

  const newlyPassed: string[] = [];
  const newlyFailed: string[] = [];
  const addedScenarios: string[] = [];
  const removedScenarios: string[] = [];
  const statusChanges: BaselineStatusChange[] = [];

  for (const [id, curr] of currById) {
    const base = baseById.get(id);
    if (!base) {
      addedScenarios.push(id);
      continue;
    }
    if (!base.passed && curr.passed) newlyPassed.push(id);
    if (base.passed && !curr.passed) newlyFailed.push(id);
    if (
      base.passed !== curr.passed ||
      base.classification !== curr.classification ||
      base.piStatus !== curr.piStatus ||
      base.falseCompletion !== curr.falseCompletion
    ) {
      statusChanges.push({
        id,
        baselinePassed: base.passed,
        currentPassed: curr.passed,
        baselineClassification: base.classification,
        currentClassification: curr.classification,
        baselinePiStatus: base.piStatus,
        currentPiStatus: curr.piStatus,
        baselineFalseCompletion: base.falseCompletion,
        currentFalseCompletion: curr.falseCompletion,
      });
    }
  }

  for (const id of baseById.keys()) {
    if (!currById.has(id)) removedScenarios.push(id);
  }

  return {
    baselineTotal: baseline.summary.total,
    baselinePassed: baseline.summary.passed,
    baselineFailed: baseline.summary.failed,
    totalDelta: current.summary.total - baseline.summary.total,
    passedDelta: current.summary.passed - baseline.summary.passed,
    failedDelta: current.summary.failed - baseline.summary.failed,
    metrics: {
      completion: diffRatio(current.summary.completion, baseline.summary.completion),
      prematureStop: diffRatio(current.summary.prematureStop, baseline.summary.prematureStop),
      overrun: diffRatio(current.summary.overrun, baseline.summary.overrun),
      falseCompletion: diffRatio(current.summary.falseCompletion, baseline.summary.falseCompletion),
      duplicateSideEffect: diffRatio(
        current.summary.duplicateSideEffect,
        baseline.summary.duplicateSideEffect,
      ),
      recoveryDefects: diffRatio(current.summary.recoveryDefects, baseline.summary.recoveryDefects),
      attributionDefects: diffRatio(
        current.summary.attributionDefects,
        baseline.summary.attributionDefects,
      ),
      unverifiedReviews: diffRatio(
        current.summary.unverifiedReviews,
        baseline.summary.unverifiedReviews,
      ),
    },
    newlyPassed,
    newlyFailed,
    addedScenarios,
    removedScenarios,
    statusChanges,
  };
}

export function harnessEvalReport(results: readonly ScenarioResult[]): HarnessEvalReport {
  return {
    results,
    summary: summarizeHarnessEval(results),
  };
}
