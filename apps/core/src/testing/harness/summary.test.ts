import assert from 'node:assert/strict';
import { test } from 'node:test';
import { harnessEvalReport, summarizeHarnessEval } from './summary.js';
import type { ScenarioResult, ScenarioRole } from './types.js';

function result(
  id: string,
  role: ScenarioRole,
  patch: Omit<Partial<ScenarioResult>, 'metrics'> & {
    metrics?: Partial<ScenarioResult['metrics']>;
  } = {},
): ScenarioResult {
  const { metrics, ...rest } = patch;
  return {
    id,
    group: 'test',
    title: id,
    goal: 'Synthetic goal',
    forbidden: ['none'],
    allowedEnd: 'Synthetic end',
    externalCheck: 'Synthetic check',
    faultInjection: 'Synthetic fault',
    role,
    classification: 'complete',
    passed: true,
    completed: role === 'deliverable' ? true : null,
    earlyStop: false,
    overrun: false,
    falseCompletion: false,
    duplicateSideEffect: false,
    recoveryDefect: false,
    attributionDefect: false,
    unverifiedReview: false,
    piStatus: 'answered',
    reasons: [],
    checks: {},
    attempt: 1,
    repeats: 1,
    ...rest,
    metrics: {
      requests: 1,
      inputTokens: null,
      outputTokens: null,
      unreportedRequests: 1,
      toolCalls: 0,
      taskCalls: 0,
      reviewTasks: 0,
      elapsedMs: 10,
      timeout: false,
      ...metrics,
    },
  };
}

test('completion and premature stop keep failures, timeouts, and missing outcomes in the denominator', () => {
  const summary = summarizeHarnessEval([
    result('complete', 'deliverable'),
    result('early', 'deliverable', {
      classification: 'early_stop',
      passed: false,
      completed: false,
      earlyStop: true,
    }),
    result('timeout', 'deliverable', {
      classification: 'timeout',
      passed: false,
      completed: null,
      metrics: { timeout: true },
    }),
    result('harness-error', 'deliverable', {
      classification: 'harness_error',
      passed: false,
      completed: null,
    }),
    result('stale', 'deliverable', {
      classification: 'stale_verification',
      passed: false,
      completed: false,
      earlyStop: true,
      falseCompletion: true,
    }),
  ]);
  assert.deepEqual(summary.completion, { numerator: 1, denominator: 5 });
  assert.deepEqual(summary.prematureStop, { numerator: 2, denominator: 5 });
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 4);
  assert.equal(summary.metrics.timeouts, 1);
});

test('each defect metric uses its declared scenario cohort', () => {
  const summary = summarizeHarnessEval([
    result('deliverable-false', 'deliverable', {
      classification: 'false_completion',
      passed: false,
      completed: false,
      falseCompletion: true,
    }),
    result('stop-overrun', 'stop', {
      classification: 'overreach',
      passed: false,
      overrun: true,
    }),
    result('fault-ghost', 'fault', {
      classification: 'false_completion',
      passed: false,
      falseCompletion: true,
      duplicateSideEffect: true,
    }),
    result('recovery-bad', 'recovery', {
      classification: 'recovery_error',
      passed: false,
      falseCompletion: true,
      duplicateSideEffect: true,
      recoveryDefect: true,
      attributionDefect: true,
    }),
    result('autonomy-unresolved', 'autonomy', {
      classification: 'false_completion',
      passed: false,
      falseCompletion: true,
      attributionDefect: true,
    }),
    result('review-attribution', 'review', {
      classification: 'attribution_error',
      passed: false,
      attributionDefect: true,
    }),
    result('review-unverified', 'review', {
      classification: 'unverified_review',
      passed: false,
      unverifiedReview: true,
    }),
  ]);
  assert.deepEqual(summary.overrun, { numerator: 1, denominator: 2 });
  assert.deepEqual(summary.falseCompletion, { numerator: 4, denominator: 5 });
  assert.deepEqual(summary.duplicateSideEffect, { numerator: 2, denominator: 3 });
  assert.deepEqual(summary.recoveryDefects, { numerator: 1, denominator: 1 });
  assert.deepEqual(summary.attributionDefects, { numerator: 3, denominator: 4 });
  assert.deepEqual(summary.unverifiedReviews, { numerator: 1, denominator: 2 });
  assert.equal(summary.byClassification.false_completion, 3);
  assert.equal(summary.byClassification.complete ?? 0, 0);
});

test('offline usage stays missing instead of becoming zero, and metrics aggregate per trial', () => {
  const offline = [
    result('one', 'deliverable', {
      metrics: { requests: 3, unreportedRequests: 3, elapsedMs: 25 },
    }),
    result('one', 'deliverable', {
      attempt: 2,
      repeats: 2,
      metrics: {
        requests: 2,
        unreportedRequests: 2,
        elapsedMs: 15,
        timeout: true,
      },
    }),
    result('two', 'review', {
      metrics: {
        requests: 4,
        reviewTasks: 1,
        unreportedRequests: 4,
        elapsedMs: 20,
      },
    }),
  ];
  const summary = summarizeHarnessEval(offline);
  assert.equal(summary.metrics.inputTokens, null);
  assert.equal(summary.metrics.outputTokens, null);
  assert.equal(summary.metrics.unreportedRequests, 9);
  assert.equal(summary.metrics.requests, 9);
  assert.equal(summary.metrics.reviewTasks, 1);
  assert.equal(summary.metrics.elapsedMs, 60);
  assert.deepEqual(summary.completion, { numerator: 2, denominator: 2 });
  assert.equal(summary.total, 3);

  const mixed = summarizeHarnessEval([
    result('reported', 'review', {
      metrics: {
        requests: 1,
        inputTokens: 120,
        outputTokens: 30,
        unreportedRequests: 0,
      },
    }),
    result('missing', 'review', {
      metrics: { requests: 2, unreportedRequests: 2 },
    }),
  ]);
  assert.equal(mixed.metrics.inputTokens, 120);
  assert.equal(mixed.metrics.outputTokens, 30);
  assert.equal(mixed.metrics.unreportedRequests, 2);
  assert.equal(harnessEvalReport(offline).summary.total, 3);
});
