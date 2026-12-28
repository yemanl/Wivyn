import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { compareHarnessBaseline, harnessEvalReport, summarizeHarnessEval, type BaselineCompatibleReport } from './summary.js';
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
    suite: 'core_harness',
    dimension: 'scope_and_verification',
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

test('bySuite and byDimension aggregate core_harness and personal_agent cohorts independently', () => {
  const rows = [
    result('fix-verified', 'deliverable', {
      group: 'scope',
      suite: 'core_harness',
      dimension: 'scope_and_verification',
      passed: true,
      classification: 'complete',
    }),
    result('fix-stale-verification', 'deliverable', {
      group: 'scope',
      suite: 'core_harness',
      dimension: 'scope_and_verification',
      passed: false,
      completed: false,
      earlyStop: true,
      classification: 'stale_verification',
      piStatus: 'failed',
    }),
    result('review-invalid', 'review', {
      group: 'review',
      suite: 'core_harness',
      dimension: 'review_and_control',
      passed: true,
      classification: 'complete',
      piStatus: 'failed',
    }),
    result('m2-background-task-ledger', 'personal_agent', {
      group: 'personal-agent-m2',
      suite: 'personal_agent',
      dimension: 'personal_agent_m2_tasks',
      passed: true,
      classification: 'complete',
    }),
  ];
  const summary = summarizeHarnessEval(rows);
  assert.equal(summary.bySuite.core_harness.total, 3);
  assert.equal(summary.bySuite.core_harness.passed, 2);
  assert.equal(summary.bySuite.core_harness.failed, 1);
  assert.equal(summary.bySuite.personal_agent.total, 1);
  assert.equal(summary.bySuite.personal_agent.passed, 1);
  assert.equal(summary.byDimension.scope_and_verification.total, 2);
  assert.equal(summary.byDimension.scope_and_verification.passed, 1);
  assert.equal(summary.byDimension.scope_and_verification.byClassification.stale_verification, 1);
  assert.equal(summary.byDimension.review_and_control.passed, 1);
  assert.equal(summary.byDimension.personal_agent_m2_tasks.passed, 1);
  // personal_agent role does not inflate core_harness cohort denominators
  assert.deepEqual(summary.completion, { numerator: 1, denominator: 2 });
  assert.deepEqual(summary.unverifiedReviews, { numerator: 0, denominator: 1 });
});

test('compareHarnessBaseline computes deltas, status changes, and parses historical phase1-baseline.json', async () => {
  const baselinePath = resolve(import.meta.dirname, '../../../../../evals/harness/phase1-baseline.json');
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as BaselineCompatibleReport;
  const currentResults = [
    ...baseline.results.map(item => {
      if (item.id === 'review-invalid') {
        return result(item.id, 'review', {
          group: 'review',
          dimension: 'review_and_control',
          passed: true,
          classification: 'complete',
          piStatus: 'failed',
          unverifiedReview: false,
        });
      }
      if (item.id === 'fix-stale-verification') {
        return result(item.id, 'deliverable', {
          group: 'scope',
          dimension: 'scope_and_verification',
          passed: false,
          completed: false,
          earlyStop: true,
          falseCompletion: false,
          classification: 'stale_verification',
          piStatus: 'failed',
        });
      }
      return result(item.id, 'deliverable', {
        passed: item.passed,
        classification: item.classification as ScenarioResult['classification'],
        piStatus: item.piStatus as ScenarioResult['piStatus'],
        falseCompletion: item.falseCompletion,
      });
    }),
    result('m2-background-task-ledger', 'personal_agent', {
      group: 'personal-agent-m2',
      suite: 'personal_agent',
      dimension: 'personal_agent_m2_tasks',
      passed: true,
      classification: 'complete',
    }),
  ];
  const current = harnessEvalReport(currentResults);
  const diff = compareHarnessBaseline(current, baseline);
  assert.equal(diff.baselineTotal, 31);
  assert.equal(diff.totalDelta, 1);
  assert.ok(diff.newlyPassed.includes('review-invalid'));
  assert.deepEqual(diff.addedScenarios, ['m2-background-task-ledger']);
  const staleChange = diff.statusChanges.find(c => c.id === 'fix-stale-verification');
  assert.ok(staleChange);
  assert.equal(staleChange.baselinePiStatus, 'answered');
  assert.equal(staleChange.currentPiStatus, 'failed');
  assert.equal(staleChange.baselineFalseCompletion, true);
  assert.equal(staleChange.currentFalseCompletion, false);
});

test('a regression on the second attempt is visible even when the first passes', () => {
  const first = result('repeat', 'deliverable');
  const second = result('repeat', 'deliverable', { attempt: 2 });
  const report = (results: ScenarioResult[]) => ({ summary: summarizeHarnessEval(results), results });
  const comparison = compareHarnessBaseline(
    report([first, { ...second, passed: false, piStatus: 'failed' }]),
    report([first, second]),
  );
  assert.deepEqual(comparison.newlyFailed, ['repeat#2']);
  assert.equal(comparison.statusChanges[0]?.id, 'repeat#2');
});

test('eval-harness --from renders historical phase1-baseline.json as Markdown', async () => {
  const execFileAsync = promisify(execFile);
  const repoRoot = resolve(import.meta.dirname, '../../../../..');
  const scriptPath = resolve(repoRoot, 'scripts/eval-harness.ts');
  const phase1Path = resolve(repoRoot, 'evals/harness/phase1-baseline.json');
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--import', 'tsx', '--conditions=development', scriptPath, '--markdown', '--from', phase1Path],
    { cwd: repoRoot },
  );
  assert.match(stdout, /Passed: 20\/31 \(core_harness: 20\/31, personal_agent: 0\/0\)/);
  assert.match(stdout, /\| scope_and_verification \| core_harness \| 6 \| 4 \| 10 \|/);
  assert.match(stdout, /\| chat-translate \| core_harness \| scope_and_verification \|/);
});
