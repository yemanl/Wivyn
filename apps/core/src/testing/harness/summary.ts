import type { HarnessEvalReport, HarnessEvalSummary, ScenarioResult } from './types.js';

const ratio = (numerator: number, denominator: number) => ({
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

export function summarizeHarnessEval(results: readonly ScenarioResult[]): HarnessEvalSummary {
  const completion = results.filter(result => completionRoles.has(result.role));
  const commencement = results.filter(result => commencementRoles.has(result.role));
  const falseCompletion = results.filter(result => falseCompletionRoles.has(result.role));
  const duplicateSideEffect = results.filter(result => duplicateSideEffectRoles.has(result.role));
  const recovery = results.filter(result => recoveryRoles.has(result.role));
  const attribution = results.filter(result => attributionRoles.has(result.role));
  const reviews = results.filter(result => reviewRoles.has(result.role));
  const byClassification: Record<string, number> = {};
  for (const result of results) {
    byClassification[result.classification] = (byClassification[result.classification] ?? 0) + 1;
  }
  const unreportedRequests = results.reduce((total, result) => total + result.metrics.unreportedRequests, 0);
  return {
    total: results.length,
    passed: results.filter(result => result.passed).length,
    failed: results.filter(result => !result.passed).length,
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
    unverifiedReviews: ratio(reviews.filter(result => result.unverifiedReview).length, reviews.length),
    byClassification,
    metrics: {
      requests: results.reduce((total, result) => total + result.metrics.requests, 0),
      toolCalls: results.reduce((total, result) => total + result.metrics.toolCalls, 0),
      reviewTasks: results.reduce((total, result) => total + result.metrics.reviewTasks, 0),
      inputTokens: metricTotal(results, 'inputTokens'),
      outputTokens: metricTotal(results, 'outputTokens'),
      unreportedRequests,
      elapsedMs: results.reduce((total, result) => total + result.metrics.elapsedMs, 0),
      timeouts: results.filter(result => result.metrics.timeout).length,
    },
  };
}

export function harnessEvalReport(results: readonly ScenarioResult[]): HarnessEvalReport {
  return { results, summary: summarizeHarnessEval(results) };
}
