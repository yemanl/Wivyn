import type { DelegationTrialResult } from './delegation/types.js';
import type { LiveScenarioResult } from './types.js';

const Z_95 = 1.959963984540054;
const TOKENS_PER_MILLION = 1_000_000;

export type PriceTable = {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
  readonly cacheReadPerMillion?: number;
  readonly cacheWritePerMillion?: number;
};

export type CostUsageInput = {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly knownInputTokens?: number;
  readonly knownOutputTokens?: number;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly knownCacheReadTokens?: number;
  readonly knownCacheWriteTokens?: number;
  readonly unreportedRequests?: number;
};

export type FixedCostResult = {
  readonly costUsd: number | null;
  readonly knownLowerBoundUsd: number;
  readonly complete: boolean;
};

export type WilsonCi = {
  readonly low: number;
  readonly high: number;
};

export type LatencySummary = {
  readonly median: number | null;
  readonly p90: number | null;
};

export type RateSummary = {
  readonly numerator: number;
  readonly denominator: number;
  readonly rate: number | null;
  readonly ci95: WilsonCi | null;
};

export type FirstTryCompletionSummary = RateSummary;

export type EvalReportKind = 'scenario' | 'delegation';

type CaseEvalMetricsBase = {
  readonly id: string;
  readonly attempts: number;
  readonly failedChecks: readonly string[];
  readonly knownInputTokens: number;
  readonly knownOutputTokens: number;
  readonly knownCacheReadTokens: number;
  readonly costUsd: number | null;
};

export type ScenarioCaseEvalMetrics = CaseEvalMetricsBase & {
  readonly passed: number;
};

export type DelegationCaseEvalMetrics = CaseEvalMetricsBase & {
  readonly firstCompletions: number;
  readonly completed: number;
};

export type CaseEvalMetrics = ScenarioCaseEvalMetrics | DelegationCaseEvalMetrics;

type EvalMetricsSummaryBase = {
  readonly totalCostUsd: number | null;
  readonly knownCostLowerBoundUsd: number | null;
  readonly costPerAttemptUsd: number | null;
  readonly costPerSuccessUsd: number | null;
  readonly latencyMs: LatencySummary;
};

export type ScenarioEvalMetricsSummary = EvalMetricsSummaryBase & {
  readonly kind: 'scenario';
  readonly passRate: RateSummary;
  readonly firstTryPassRate: RateSummary;
  readonly byCase: readonly ScenarioCaseEvalMetrics[];
};

export type DelegationEvalMetricsSummary = EvalMetricsSummaryBase & {
  readonly kind: 'delegation';
  readonly firstTryCompletion: RateSummary;
  readonly byCase: readonly DelegationCaseEvalMetrics[];
};

export type EvalMetricsSummary = ScenarioEvalMetricsSummary | DelegationEvalMetricsSummary;

export type HistoricalScenarioEntry = {
  readonly id: string;
  readonly passed: boolean;
  readonly completed?: boolean | null;
  readonly classification?: string;
  readonly reasons?: readonly string[];
  readonly metrics: CostUsageInput & {
    readonly elapsedMs?: number;
  };
};

export type HistoricalDelegationEntry = {
  readonly id: string;
  readonly classification?: string;
  readonly completed: boolean;
  readonly nudgesSent?: number;
  readonly stages?: readonly {
    readonly checks?: Readonly<Record<string, boolean>>;
    readonly error?: string | null;
  }[];
  readonly metrics: CostUsageInput & {
    readonly elapsedMs?: number;
  };
};

export type EvalMetricEntry =
  | LiveScenarioResult
  | DelegationTrialResult
  | HistoricalScenarioEntry
  | HistoricalDelegationEntry;

export type CaseComparison = {
  readonly id: string;
  readonly baselinePass: number;
  readonly baselineTotal: number;
  readonly candidatePass: number;
  readonly candidateTotal: number;
  readonly baselineRate: number | null;
  readonly candidateRate: number | null;
  readonly passRateDelta: number | null;
  readonly baselineCostUsd: number | null;
  readonly candidateCostUsd: number | null;
  readonly costDeltaUsd: number | null;
};

export type EvalComparisonSummary = {
  readonly kind: EvalReportKind;
  readonly baselinePass: number;
  readonly baselineTotal: number;
  readonly candidatePass: number;
  readonly candidateTotal: number;
  readonly baselinePassRate: number | null;
  readonly candidatePassRate: number | null;
  readonly passRateDelta: number | null;
  readonly baselineFirstTryRate: number | null;
  readonly candidateFirstTryRate: number | null;
  readonly firstTryRateDelta: number | null;
  readonly baselineCostUsd: number | null;
  readonly candidateCostUsd: number | null;
  readonly costDeltaUsd: number | null;
  readonly baselineCostPerSuccessUsd: number | null;
  readonly candidateCostPerSuccessUsd: number | null;
  readonly costPerSuccessDeltaUsd: number | null;
  readonly baselineMedianLatencyMs: number | null;
  readonly candidateMedianLatencyMs: number | null;
  readonly medianLatencyDeltaMs: number | null;
  readonly improvedCases: readonly string[];
  readonly regressedCases: readonly string[];
  readonly addedCases: readonly string[];
  readonly removedCases: readonly string[];
};

export type EvalReportComparison = {
  readonly summary: EvalComparisonSummary;
  readonly cases: readonly CaseComparison[];
};

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parsePriceSpec(spec: string): PriceTable {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw new Error('invalid_price_spec: expected "input,output[,cacheRead[,cacheWrite]]"');
  }
  const parts = trimmed.split(',').map(part => part.trim());
  if (parts.length < 2 || parts.length > 4) {
    throw new Error(
      `invalid_price_spec: expected 2 to 4 comma-separated numbers, got ${parts.length} in "${spec}"`,
    );
  }
  const parsed: number[] = [];
  for (const part of parts) {
    if (!part) {
      throw new Error(`invalid_price_spec: empty price component in "${spec}"`);
    }
    const value = Number(part);
    if (!isFiniteNonNeg(value)) {
      throw new Error(`invalid_price_spec: price "${part}" must be a non-negative finite number`);
    }
    parsed.push(value);
  }
  const [inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion] = parsed as [
    number,
    number,
    number | undefined,
    number | undefined,
  ];
  return {
    inputPerMillion,
    outputPerMillion,
    ...(cacheReadPerMillion !== undefined ? { cacheReadPerMillion } : {}),
    ...(cacheWritePerMillion !== undefined ? { cacheWritePerMillion } : {}),
  };
}

export function computeFixedCostUsd(usage: CostUsageInput, prices: PriceTable): FixedCostResult {
  const hasCompleteInput = isFiniteNonNeg(usage.inputTokens);
  const hasCompleteOutput = isFiniteNonNeg(usage.outputTokens);
  const noUnreported = usage.unreportedRequests === undefined || usage.unreportedRequests === 0;
  const cacheReadRate = prices.cacheReadPerMillion ?? prices.inputPerMillion;
  const cacheReadAffectsCost = cacheReadRate !== prices.inputPerMillion;
  const hasCompleteCacheRead = isFiniteNonNeg(usage.cacheReadTokens);
  const complete =
    hasCompleteInput && hasCompleteOutput && noUnreported && (!cacheReadAffectsCost || hasCompleteCacheRead);

  const knownInput = isFiniteNonNeg(usage.knownInputTokens)
    ? usage.knownInputTokens
    : hasCompleteInput
      ? usage.inputTokens
      : 0;
  const knownOutput = isFiniteNonNeg(usage.knownOutputTokens)
    ? usage.knownOutputTokens
    : hasCompleteOutput
      ? usage.outputTokens
      : 0;
  const knownCacheWrite = isFiniteNonNeg(usage.cacheWriteTokens)
    ? usage.cacheWriteTokens
    : isFiniteNonNeg(usage.knownCacheWriteTokens)
      ? usage.knownCacheWriteTokens
      : 0;

  let inputCostTokensWeighted: number;
  if (hasCompleteCacheRead) {
    const effectiveCacheRead = Math.min(knownInput, usage.cacheReadTokens);
    const uncachedInput = Math.max(0, knownInput - effectiveCacheRead);
    inputCostTokensWeighted = uncachedInput * prices.inputPerMillion + effectiveCacheRead * cacheReadRate;
  } else {
    // Unknown cacheReadTokens: true lower bound assumes maximum possible cache reads
    // (all input at min(inputPerMillion, cacheReadRate)) so lower bound never exceeds actual cost.
    inputCostTokensWeighted = knownInput * Math.min(prices.inputPerMillion, cacheReadRate);
  }

  const cacheWriteRate = prices.cacheWritePerMillion ?? 0;
  const effectiveCacheWrite = prices.cacheWritePerMillion !== undefined ? knownCacheWrite : 0;

  const knownLowerBoundUsd =
    (inputCostTokensWeighted + effectiveCacheWrite * cacheWriteRate + knownOutput * prices.outputPerMillion) /
    TOKENS_PER_MILLION;

  return {
    costUsd: complete ? knownLowerBoundUsd : null,
    knownLowerBoundUsd,
    complete,
  };
}

export function wilsonCi95(numerator: number, denominator: number): WilsonCi | null {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0 ||
    numerator < 0 ||
    numerator > denominator
  ) {
    return null;
  }
  const p = numerator / denominator;
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / denominator;
  const center = (p + z2 / (2 * denominator)) / denom;
  const margin =
    (Z_95 * Math.sqrt((p * (1 - p)) / denominator + z2 / (4 * denominator * denominator))) / denom;
  return {
    low: numerator === 0 ? 0 : Math.max(0, center - margin),
    high: numerator === denominator ? 1 : Math.min(1, center + margin),
  };
}

function summarizeLatency(values: readonly number[]): LatencySummary {
  if (values.length === 0) return { median: null, p90: null };
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const p90Index = Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1));
  return {
    median,
    p90: sorted[p90Index]!,
  };
}

function classifyEntry(entry: EvalMetricEntry): {
  readonly firstTrySuccess: boolean;
  readonly succeeded: boolean;
  readonly failedChecks: readonly string[];
} {
  if ('passed' in entry) {
    const failedChecks: string[] = [];
    if (!entry.passed) {
      if (Array.isArray(entry.reasons) && entry.reasons.length > 0) {
        failedChecks.push(...entry.reasons);
      } else if (typeof entry.classification === 'string' && entry.classification) {
        failedChecks.push(entry.classification);
      }
    }
    return {
      firstTrySuccess: entry.passed,
      succeeded: entry.passed,
      failedChecks,
    };
  }

  const completed = entry.completed === true;
  const firstCompletion =
    entry.classification === 'first_completion' || (completed && (entry.nudgesSent ?? 0) === 0);
  const failedChecks: string[] = [];
  if (!completed) {
    const stages = Array.isArray(entry.stages) ? entry.stages : [];
    let foundChecks = false;
    for (let i = stages.length - 1; i >= 0; i -= 1) {
      const checks = stages[i]?.checks;
      if (checks && Object.keys(checks).length > 0) {
        foundChecks = true;
        for (const [name, passed] of Object.entries(checks)) {
          if (!passed) failedChecks.push(name);
        }
        break;
      }
    }
    if (!foundChecks && typeof entry.classification === 'string' && entry.classification) {
      failedChecks.push(entry.classification);
    }
  }
  return { firstTrySuccess: firstCompletion, succeeded: completed, failedChecks };
}

function knownTokenCounts(metrics: CostUsageInput): {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
} {
  const input = isFiniteNonNeg(metrics.knownInputTokens)
    ? metrics.knownInputTokens
    : isFiniteNonNeg(metrics.inputTokens)
      ? metrics.inputTokens
      : 0;
  const output = isFiniteNonNeg(metrics.knownOutputTokens)
    ? metrics.knownOutputTokens
    : isFiniteNonNeg(metrics.outputTokens)
      ? metrics.outputTokens
      : 0;
  const cacheRead = isFiniteNonNeg(metrics.knownCacheReadTokens)
    ? metrics.knownCacheReadTokens
    : isFiniteNonNeg(metrics.cacheReadTokens)
      ? metrics.cacheReadTokens
      : 0;
  return { input, output, cacheRead };
}

type MutableCaseBucket = {
  readonly id: string;
  attempts: number;
  firstTrySuccesses: number;
  succeeded: number;
  readonly failedChecks: Set<string>;
  knownInputTokens: number;
  knownOutputTokens: number;
  knownCacheReadTokens: number;
  costComplete: boolean;
  knownCostUsd: number;
};

function rateSummary(numerator: number, denominator: number): RateSummary {
  return {
    numerator,
    denominator,
    rate: denominator > 0 ? numerator / denominator : null,
    ci95: wilsonCi95(numerator, denominator),
  };
}

export function summarizeEvalMetrics(
  entries: readonly (LiveScenarioResult | HistoricalScenarioEntry)[],
  prices?: PriceTable,
): ScenarioEvalMetricsSummary;
export function summarizeEvalMetrics(
  entries: readonly (DelegationTrialResult | HistoricalDelegationEntry)[],
  prices?: PriceTable,
): DelegationEvalMetricsSummary;
export function summarizeEvalMetrics(
  entries: readonly EvalMetricEntry[],
  prices?: PriceTable,
): EvalMetricsSummary;
export function summarizeEvalMetrics(
  entries: readonly EvalMetricEntry[],
  prices?: PriceTable,
): EvalMetricsSummary {
  const isDelegation = entries.length > 0 && entries.some(entry => !('passed' in entry));
  const denominator = entries.length;
  let firstTryTotal = 0;
  let succeededTotal = 0;
  let allCostsComplete = prices !== undefined;
  let knownCostLowerBound = 0;
  const latencies: number[] = [];
  const buckets = new Map<string, MutableCaseBucket>();

  for (const entry of entries) {
    const { firstTrySuccess, succeeded, failedChecks } = classifyEntry(entry);
    if (firstTrySuccess) firstTryTotal += 1;
    if (succeeded) succeededTotal += 1;

    const elapsed = entry.metrics.elapsedMs;
    if (isFiniteNonNeg(elapsed)) latencies.push(elapsed);

    const tokens = knownTokenCounts(entry.metrics);
    const cost = prices ? computeFixedCostUsd(entry.metrics, prices) : null;
    if (cost) {
      knownCostLowerBound += cost.knownLowerBoundUsd;
      if (!cost.complete) allCostsComplete = false;
    }

    let bucket = buckets.get(entry.id);
    if (!bucket) {
      bucket = {
        id: entry.id,
        attempts: 0,
        firstTrySuccesses: 0,
        succeeded: 0,
        failedChecks: new Set<string>(),
        knownInputTokens: 0,
        knownOutputTokens: 0,
        knownCacheReadTokens: 0,
        costComplete: prices !== undefined,
        knownCostUsd: 0,
      };
      buckets.set(entry.id, bucket);
    }
    bucket.attempts += 1;
    if (firstTrySuccess) bucket.firstTrySuccesses += 1;
    if (succeeded) bucket.succeeded += 1;
    for (const check of failedChecks) bucket.failedChecks.add(check);
    bucket.knownInputTokens += tokens.input;
    bucket.knownOutputTokens += tokens.output;
    bucket.knownCacheReadTokens += tokens.cacheRead;
    if (cost) {
      bucket.knownCostUsd += cost.knownLowerBoundUsd;
      if (!cost.complete) bucket.costComplete = false;
    }
  }

  const totalCostUsd = prices === undefined ? null : allCostsComplete ? knownCostLowerBound : null;
  const knownCostLowerBoundUsd = prices === undefined ? null : knownCostLowerBound;
  const costPerAttemptUsd = totalCostUsd !== null && denominator > 0 ? totalCostUsd / denominator : null;
  const costPerSuccessUsd =
    totalCostUsd !== null && succeededTotal > 0 ? totalCostUsd / succeededTotal : null;
  const latencyMs = summarizeLatency(latencies);

  if (isDelegation) {
    const byCase: DelegationCaseEvalMetrics[] = [];
    for (const bucket of buckets.values()) {
      byCase.push({
        id: bucket.id,
        attempts: bucket.attempts,
        firstCompletions: bucket.firstTrySuccesses,
        completed: bucket.succeeded,
        failedChecks: [...bucket.failedChecks].sort(),
        knownInputTokens: bucket.knownInputTokens,
        knownOutputTokens: bucket.knownOutputTokens,
        knownCacheReadTokens: bucket.knownCacheReadTokens,
        costUsd: prices !== undefined && bucket.costComplete ? bucket.knownCostUsd : null,
      });
    }
    return {
      kind: 'delegation',
      firstTryCompletion: rateSummary(firstTryTotal, denominator),
      totalCostUsd,
      knownCostLowerBoundUsd,
      costPerAttemptUsd,
      costPerSuccessUsd,
      latencyMs,
      byCase,
    };
  }

  const byCase: ScenarioCaseEvalMetrics[] = [];
  for (const bucket of buckets.values()) {
    byCase.push({
      id: bucket.id,
      attempts: bucket.attempts,
      passed: bucket.succeeded,
      failedChecks: [...bucket.failedChecks].sort(),
      knownInputTokens: bucket.knownInputTokens,
      knownOutputTokens: bucket.knownOutputTokens,
      knownCacheReadTokens: bucket.knownCacheReadTokens,
      costUsd: prices !== undefined && bucket.costComplete ? bucket.knownCostUsd : null,
    });
  }
  return {
    kind: 'scenario',
    passRate: rateSummary(succeededTotal, denominator),
    firstTryPassRate: rateSummary(firstTryTotal, denominator),
    totalCostUsd,
    knownCostLowerBoundUsd,
    costPerAttemptUsd,
    costPerSuccessUsd,
    latencyMs,
    byCase,
  };
}

function parseEmbeddedPriceTable(value: unknown): PriceTable | undefined {
  if (!isObject(value)) return undefined;
  const input = value.inputPerMillion;
  const output = value.outputPerMillion;
  if (!isFiniteNonNeg(input) || !isFiniteNonNeg(output)) return undefined;
  const cacheRead = value.cacheReadPerMillion;
  const cacheWrite = value.cacheWritePerMillion;
  return {
    inputPerMillion: input,
    outputPerMillion: output,
    ...(isFiniteNonNeg(cacheRead) ? { cacheReadPerMillion: cacheRead } : {}),
    ...(isFiniteNonNeg(cacheWrite) ? { cacheWritePerMillion: cacheWrite } : {}),
  };
}

function isEvalEntry(value: unknown): value is EvalMetricEntry {
  if (!isObject(value)) return false;
  if (typeof value.id !== 'string' || !value.id) return false;
  if (!isObject(value.metrics)) return false;
  return typeof value.passed === 'boolean' || typeof value.completed === 'boolean';
}

type ExtractedReport = {
  readonly entries: readonly EvalMetricEntry[];
  readonly summary: EvalMetricsSummary;
  readonly caseCosts: ReadonlyMap<string, number | null>;
  readonly totalCostUsd: number | null;
  readonly costPerSuccessUsd: number | null;
};

function extractSingleReport(raw: Record<string, unknown>, explicitPrices?: PriceTable): ExtractedReport {
  if (!Array.isArray(raw.results)) {
    throw new Error('invalid_eval_report: expected object with a "results" array');
  }
  const entries: EvalMetricEntry[] = [];
  for (const item of raw.results) {
    if (!isEvalEntry(item)) {
      throw new Error('invalid_eval_report: result item missing id, status, or metrics');
    }
    entries.push(item);
  }
  const effectivePrices = explicitPrices ?? parseEmbeddedPriceTable(raw.pricing);
  const summary = summarizeEvalMetrics(entries, effectivePrices);

  const caseCosts = new Map<string, number | null>(
    summary.byCase.map(item => [item.id, effectivePrices !== undefined ? item.costUsd : null] as const),
  );
  const caseAttempts = new Map<string, number>(summary.byCase.map(item => [item.id, item.attempts] as const));
  let totalCostUsd = summary.totalCostUsd;
  let costPerSuccessUsd = summary.costPerSuccessUsd;

  if (effectivePrices === undefined && isObject(raw.evalMetrics)) {
    const embedded = raw.evalMetrics;
    if (typeof embedded.totalCostUsd === 'number' && Number.isFinite(embedded.totalCostUsd)) {
      totalCostUsd = embedded.totalCostUsd;
    }
    if (typeof embedded.costPerSuccessUsd === 'number' && Number.isFinite(embedded.costPerSuccessUsd)) {
      costPerSuccessUsd = embedded.costPerSuccessUsd;
    }
    if (Array.isArray(embedded.byCase)) {
      for (const item of embedded.byCase) {
        if (isObject(item) && typeof item.id === 'string' && caseCosts.has(item.id)) {
          const cost = item.costUsd;
          const attemptsMatch = item.attempts === undefined || item.attempts === caseAttempts.get(item.id);
          caseCosts.set(
            item.id,
            attemptsMatch && typeof cost === 'number' && Number.isFinite(cost) ? cost : null,
          );
        }
      }
    }
  }

  return { entries, summary, caseCosts, totalCostUsd, costPerSuccessUsd };
}

function extractReport(raw: unknown, explicitPrices?: PriceTable): ExtractedReport {
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      const summary = summarizeEvalMetrics([], explicitPrices);
      return {
        entries: [],
        summary,
        caseCosts: new Map(),
        totalCostUsd: summary.totalCostUsd,
        costPerSuccessUsd: summary.costPerSuccessUsd,
      };
    }
    if (raw.every(item => isObject(item) && Array.isArray(item.results))) {
      const subReports = raw.map(item =>
        extractSingleReport(item as Record<string, unknown>, explicitPrices),
      );
      const allEntries = subReports.flatMap(sub => sub.entries);
      const summary = summarizeEvalMetrics(allEntries, explicitPrices);

      if (explicitPrices !== undefined) {
        const caseCosts = new Map<string, number | null>(
          summary.byCase.map(item => [item.id, item.costUsd] as const),
        );
        return {
          entries: allEntries,
          summary,
          caseCosts,
          totalCostUsd: summary.totalCostUsd,
          costPerSuccessUsd: summary.costPerSuccessUsd,
        };
      }

      const caseCosts = new Map<string, number | null>();
      for (const sub of subReports) {
        for (const item of sub.summary.byCase) {
          const cost = sub.caseCosts.get(item.id) ?? null;
          if (!caseCosts.has(item.id)) {
            caseCosts.set(item.id, cost);
          } else {
            const prev = caseCosts.get(item.id) ?? null;
            caseCosts.set(item.id, prev !== null && cost !== null ? prev + cost : null);
          }
        }
      }
      const allHaveCost = subReports.every(sub => sub.totalCostUsd !== null);
      const totalCostUsd = allHaveCost
        ? subReports.reduce((sum, sub) => sum + (sub.totalCostUsd ?? 0), 0)
        : null;
      const completedCount = summary.byCase.reduce((sum, item) => sum + caseSuccesses(item), 0);
      const costPerSuccessUsd =
        totalCostUsd !== null && completedCount > 0 ? totalCostUsd / completedCount : null;

      return { entries: allEntries, summary, caseCosts, totalCostUsd, costPerSuccessUsd };
    }
    if (raw.every(isEvalEntry)) {
      const summary = summarizeEvalMetrics(raw, explicitPrices);
      const caseCosts = new Map<string, number | null>(
        summary.byCase.map(item => [item.id, item.costUsd] as const),
      );
      return {
        entries: raw,
        summary,
        caseCosts,
        totalCostUsd: summary.totalCostUsd,
        costPerSuccessUsd: summary.costPerSuccessUsd,
      };
    }
    throw new Error('invalid_eval_report: array items must be eval reports or result entries');
  }
  if (isObject(raw)) {
    return extractSingleReport(raw, explicitPrices);
  }
  throw new Error('invalid_eval_report: expected JSON object or array');
}

function caseSuccesses(item: CaseEvalMetrics): number {
  return 'passed' in item ? item.passed : item.completed;
}

function summaryFirstTry(summary: EvalMetricsSummary): RateSummary {
  return summary.kind === 'scenario' ? summary.firstTryPassRate : summary.firstTryCompletion;
}

function delta(candidate: number | null, baseline: number | null): number | null {
  return candidate !== null && baseline !== null ? candidate - baseline : null;
}

export function compareEvalReports(
  baselineReport: unknown,
  candidateReport: unknown,
  prices?: PriceTable,
): EvalReportComparison {
  const baseline = extractReport(baselineReport, prices);
  const candidate = extractReport(candidateReport, prices);

  const kind: EvalReportKind =
    baseline.entries.length > 0 && candidate.entries.length > 0
      ? baseline.summary.kind === 'delegation' && candidate.summary.kind === 'delegation'
        ? 'delegation'
        : 'scenario'
      : baseline.entries.length > 0
        ? baseline.summary.kind
        : candidate.entries.length > 0
          ? candidate.summary.kind
          : 'scenario';

  const baseById = new Map<string, CaseEvalMetrics>(
    baseline.summary.byCase.map(item => [item.id, item] as const),
  );
  const candById = new Map<string, CaseEvalMetrics>(
    candidate.summary.byCase.map(item => [item.id, item] as const),
  );

  const orderedIds: string[] = [];
  for (const item of baseline.summary.byCase) orderedIds.push(item.id);
  for (const item of candidate.summary.byCase) {
    if (!baseById.has(item.id)) orderedIds.push(item.id);
  }

  const cases: CaseComparison[] = [];
  const improvedCases: string[] = [];
  const regressedCases: string[] = [];
  const addedCases: string[] = [];
  const removedCases: string[] = [];

  for (const id of orderedIds) {
    const base = baseById.get(id);
    const cand = candById.get(id);
    const baselinePass = base ? caseSuccesses(base) : 0;
    const baselineTotal = base?.attempts ?? 0;
    const candidatePass = cand ? caseSuccesses(cand) : 0;
    const candidateTotal = cand?.attempts ?? 0;
    const baselineRate = baselineTotal > 0 ? baselinePass / baselineTotal : null;
    const candidateRate = candidateTotal > 0 ? candidatePass / candidateTotal : null;
    const passRateDelta = delta(candidateRate, baselineRate);
    const baselineCostUsd = base ? (baseline.caseCosts.get(id) ?? null) : null;
    const candidateCostUsd = cand ? (candidate.caseCosts.get(id) ?? null) : null;
    const costDeltaUsd = delta(candidateCostUsd, baselineCostUsd);

    if (!base && cand) addedCases.push(id);
    else if (base && !cand) removedCases.push(id);
    else if (passRateDelta !== null) {
      if (passRateDelta > 0) improvedCases.push(id);
      else if (passRateDelta < 0) regressedCases.push(id);
    }

    cases.push({
      id,
      baselinePass,
      baselineTotal,
      candidatePass,
      candidateTotal,
      baselineRate,
      candidateRate,
      passRateDelta,
      baselineCostUsd,
      candidateCostUsd,
      costDeltaUsd,
    });
  }

  const baselineFirstTry = summaryFirstTry(baseline.summary);
  const candidateFirstTry = summaryFirstTry(candidate.summary);
  const baselinePass = baseline.summary.byCase.reduce((sum, item) => sum + caseSuccesses(item), 0);
  const baselineTotal = baselineFirstTry.denominator;
  const candidatePass = candidate.summary.byCase.reduce((sum, item) => sum + caseSuccesses(item), 0);
  const candidateTotal = candidateFirstTry.denominator;
  const baselinePassRate = baselineTotal > 0 ? baselinePass / baselineTotal : null;
  const candidatePassRate = candidateTotal > 0 ? candidatePass / candidateTotal : null;

  return {
    summary: {
      kind,
      baselinePass,
      baselineTotal,
      candidatePass,
      candidateTotal,
      baselinePassRate,
      candidatePassRate,
      passRateDelta: delta(candidatePassRate, baselinePassRate),
      baselineFirstTryRate: baselineFirstTry.rate,
      candidateFirstTryRate: candidateFirstTry.rate,
      firstTryRateDelta: delta(candidateFirstTry.rate, baselineFirstTry.rate),
      baselineCostUsd: baseline.totalCostUsd,
      candidateCostUsd: candidate.totalCostUsd,
      costDeltaUsd: delta(candidate.totalCostUsd, baseline.totalCostUsd),
      baselineCostPerSuccessUsd: baseline.costPerSuccessUsd,
      candidateCostPerSuccessUsd: candidate.costPerSuccessUsd,
      costPerSuccessDeltaUsd: delta(candidate.costPerSuccessUsd, baseline.costPerSuccessUsd),
      baselineMedianLatencyMs: baseline.summary.latencyMs.median,
      candidateMedianLatencyMs: candidate.summary.latencyMs.median,
      medianLatencyDeltaMs: delta(candidate.summary.latencyMs.median, baseline.summary.latencyMs.median),
      improvedCases,
      regressedCases,
      addedCases,
      removedCases,
    },
    cases,
  };
}
