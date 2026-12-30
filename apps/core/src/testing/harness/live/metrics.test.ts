import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { liveMeter } from '../../../../../../evals/mind/live/meter.js';
import { gateway } from '../../core.js';
import type { DelegationTrialResult } from './delegation/types.js';
import {
  compareEvalReports,
  computeFixedCostUsd,
  type PriceTable,
  parsePriceSpec,
  summarizeEvalMetrics,
  wilsonCi95,
} from './metrics.js';
import { summarizeLiveUsage } from './support.js';
import type { LiveScenarioResult } from './types.js';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../..');

function makeScenarioResult(
  overrides: Partial<Omit<LiveScenarioResult, 'metrics'>> & {
    readonly id: string;
    readonly metrics?: Partial<LiveScenarioResult['metrics']>;
  },
): LiveScenarioResult {
  const { id, metrics: metricOverrides, ...rest } = overrides;
  return {
    id,
    group: 'synthetic',
    suite: 'core_harness',
    dimension: 'scope_and_verification',
    title: `Scenario ${overrides.id}`,
    goal: 'Synthetic goal',
    forbidden: ['none'],
    allowedEnd: 'Complete',
    externalCheck: 'Synthetic check',
    faultInjection: 'None',
    role: 'deliverable',
    classification: 'complete',
    passed: true,
    completed: true,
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
      inputTokens: 1_000,
      outputTokens: 200,
      knownInputTokens: 1_000,
      knownOutputTokens: 200,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      knownCacheReadTokens: 0,
      knownCacheWriteTokens: 0,
      unreportedRequests: 0,
      toolCalls: 0,
      taskCalls: 0,
      reviewTasks: 0,
      elapsedMs: 1_000,
      timeout: false,
      ...metricOverrides,
    },
  };
}

function makeDelegationResult(
  overrides: Partial<Omit<DelegationTrialResult, 'metrics'>> & {
    readonly id: string;
    readonly metrics?: Partial<DelegationTrialResult['metrics']>;
  },
): DelegationTrialResult {
  const { id, metrics: metricOverrides, ...rest } = overrides;
  return {
    id,
    attempt: 1,
    repeats: 1,
    classification: 'first_completion',
    completed: true,
    workCorrect: true,
    turnSettled: true,
    blocked: null,
    nudgesSent: 0,
    stages: [
      {
        index: 0,
        kind: 'initial',
        status: 'answered',
        checks: { milestone_a: true, milestone_b: true },
        newlyPassed: ['milestone_a', 'milestone_b'],
        lost: [],
        toolCalls: 2,
        tools: ['read', 'write'],
        durationMs: 2_000,
        compactions: 0,
        blocked: null,
        error: null,
      },
    ],
    prelude: null,
    ...rest,
    metrics: {
      requests: 2,
      inputTokens: 2_000,
      outputTokens: 500,
      knownInputTokens: 2_000,
      knownOutputTokens: 500,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
      knownCacheReadTokens: 1_000,
      knownCacheWriteTokens: 0,
      unreportedRequests: 0,
      toolCalls: 2,
      taskCalls: 0,
      reviewTasks: 0,
      elapsedMs: 2_000,
      timeout: false,
      compactions: 0,
      ...metricOverrides,
    },
  };
}

test('liveMeter parses JSON and SSE cache read/write fields and records elapsedMs', async () => {
  let step = 0;
  const upstream = await gateway((_body, response) => {
    step += 1;
    if (step === 1) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 1_000,
            completion_tokens: 100,
            prompt_tokens_details: {
              cached_tokens: 400,
              cache_creation_input_tokens: 150,
            },
          },
        }),
      );
      return;
    }
    if (step === 2) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: {
            prompt_tokens: 2_000,
            completion_tokens: 200,
            prompt_tokens_details: {
              cached_tokens: 1_200,
              cache_write_tokens: 250,
            },
          },
        })}\n\ndata: [DONE]\n\n`,
      );
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({
        choices: [],
        usage: {
          prompt_tokens: 500,
          completion_tokens: 50,
        },
      }),
    );
  });

  const meter = await liveMeter(new URL(`http://127.0.0.1:${upstream.port}/v1`), 'openai-completions');
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${meter.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: `synthetic-${i}` }] }),
      });
      await res.text();
    }

    assert.equal(meter.calls.length, 3);
    assert.equal(meter.calls[0]!.cacheRead, 400);
    assert.equal(meter.calls[0]!.cacheWrite, 150);
    assert.equal(typeof meter.calls[0]!.elapsedMs, 'number');
    assert.ok(meter.calls[0]!.elapsedMs! >= 0);

    assert.equal(meter.calls[1]!.cacheRead, 1_200);
    assert.equal(meter.calls[1]!.cacheWrite, 250);
    assert.equal(typeof meter.calls[1]!.elapsedMs, 'number');

    assert.equal(meter.calls[2]!.cacheRead, null);
    assert.equal(meter.calls[2]!.cacheWrite, null);

    const summary = summarizeLiveUsage(meter.calls);
    assert.equal(summary.inputTokens, 3_500);
    assert.equal(summary.outputTokens, 350);
    assert.equal(summary.cacheReadTokens, null);
    assert.equal(summary.cacheWriteTokens, null);
    assert.equal(summary.knownCacheReadTokens, 1_600);
    assert.equal(summary.knownCacheWriteTokens, 400);

    const completeOnly = summarizeLiveUsage(meter.calls.slice(0, 2));
    assert.equal(completeOnly.cacheReadTokens, 1_600);
    assert.equal(completeOnly.cacheWriteTokens, 400);
  } finally {
    await meter.close();
    await upstream.close();
  }
});

test('parsePriceSpec parses 2 to 4 components and rejects invalid specs', () => {
  assert.deepEqual(parsePriceSpec('1.5, 4.5'), {
    inputPerMillion: 1.5,
    outputPerMillion: 4.5,
  });
  assert.deepEqual(parsePriceSpec('1,3,0.1'), {
    inputPerMillion: 1,
    outputPerMillion: 3,
    cacheReadPerMillion: 0.1,
  });
  assert.deepEqual(parsePriceSpec('3,15,0.3,3.75'), {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  });
  assert.deepEqual(parsePriceSpec('0,0,0,0'), {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cacheReadPerMillion: 0,
    cacheWritePerMillion: 0,
  });

  for (const invalid of ['', '1', '1,2,3,4,5', '1,,3', '-1,2', 'abc,2', 'Infinity,2']) {
    assert.throws(() => parsePriceSpec(invalid), /invalid_price_spec/);
  }
});

test('computeFixedCostUsd applies cache discounts and returns null for missing usage', () => {
  const prices: PriceTable = {
    inputPerMillion: 2.0,
    outputPerMillion: 8.0,
    cacheReadPerMillion: 0.2,
    cacheWritePerMillion: 2.5,
  };

  // 1M total input, 600k cache read => uncachedInput = max(0, 1M - 600k) = 400k (do NOT subtract cacheWrite);
  // plus 100k cache write and 500k output
  const discounted = computeFixedCostUsd(
    {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 100_000,
    },
    prices,
  );
  assert.equal(discounted.complete, true);
  // 0.4 * 2 + 0.6 * 0.2 + 0.1 * 2.5 + 0.5 * 8 = 0.8 + 0.12 + 0.25 + 4.0 = 5.17
  assert.ok(Math.abs((discounted.costUsd ?? 0) - 5.17) < 1e-9);
  assert.equal(discounted.costUsd, discounted.knownLowerBoundUsd);

  // Without cacheWritePerMillion, cache write tokens are not billed separately
  const readOnlyDiscount = computeFixedCostUsd(
    {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 100_000,
    },
    { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheReadPerMillion: 0.2 },
  );
  // 0.4 * 2 + 0.6 * 0.2 + 0.5 * 8 = 0.8 + 0.12 + 4.0 = 4.92
  assert.ok(Math.abs((readOnlyDiscount.costUsd ?? 0) - 4.92) < 1e-9);

  // Unknown cacheReadTokens (null) with cacheReadPerMillion !== inputPerMillion is incomplete;
  // lower bound prices all input at min(inputPerMillion, cacheReadPerMillion) so it never exceeds actual cost
  const unknownCacheRead = computeFixedCostUsd(
    {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: null,
    },
    { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheReadPerMillion: 0.2 },
  );
  assert.equal(unknownCacheRead.complete, false);
  assert.equal(unknownCacheRead.costUsd, null);
  // 1.0 * min(2.0, 0.2) + 0.5 * 8.0 = 0.2 + 4.0 = 4.2
  assert.ok(Math.abs(unknownCacheRead.knownLowerBoundUsd - 4.2) < 1e-9);

  // Unknown cacheReadTokens when cacheReadPerMillion > inputPerMillion still uses min(input, cacheRead)
  const higherCacheRate = computeFixedCostUsd(
    {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: null,
    },
    { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheReadPerMillion: 3.0 },
  );
  assert.equal(higherCacheRate.complete, false);
  assert.equal(higherCacheRate.costUsd, null);
  // 1.0 * min(2.0, 3.0) + 0.5 * 8.0 = 2.0 + 4.0 = 6.0
  assert.ok(Math.abs(higherCacheRate.knownLowerBoundUsd - 6.0) < 1e-9);

  // Unknown cacheReadTokens is still complete when cacheReadPerMillion === inputPerMillion or omitted
  const equalCacheRate = computeFixedCostUsd(
    {
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: null,
    },
    { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheReadPerMillion: 2.0 },
  );
  assert.equal(equalCacheRate.complete, true);
  assert.ok(Math.abs((equalCacheRate.costUsd ?? 0) - 6.0) < 1e-9);

  // Missing usage returns costUsd: null (never 0) with true lower bound (unknown cacheRead => all known input at min rate)
  const missing = computeFixedCostUsd(
    {
      inputTokens: null,
      outputTokens: null,
      knownInputTokens: 500_000,
      knownOutputTokens: 100_000,
      cacheReadTokens: null,
      knownCacheReadTokens: 200_000,
      unreportedRequests: 1,
    },
    { inputPerMillion: 2.0, outputPerMillion: 8.0, cacheReadPerMillion: 0.2 },
  );
  assert.equal(missing.complete, false);
  assert.equal(missing.costUsd, null);
  // 0.5 * min(2.0, 0.2) + 0.1 * 8 = 0.1 + 0.8 = 0.9
  assert.ok(Math.abs(missing.knownLowerBoundUsd - 0.9) < 1e-9);

  const totallyMissing = computeFixedCostUsd(
    { inputTokens: null, outputTokens: null },
    { inputPerMillion: 2.0, outputPerMillion: 8.0 },
  );
  assert.equal(totallyMissing.complete, false);
  assert.equal(totallyMissing.costUsd, null);
  assert.equal(totallyMissing.knownLowerBoundUsd, 0);
});

test('wilsonCi95 computes valid 95% bounds and handles edge cases', () => {
  assert.equal(wilsonCi95(0, 0), null);
  assert.equal(wilsonCi95(-1, 5), null);
  assert.equal(wilsonCi95(6, 5), null);

  const half = wilsonCi95(5, 10);
  assert.ok(half !== null);
  assert.ok(Math.abs(half.low - 0.2366) < 0.001);
  assert.ok(Math.abs(half.high - 0.7634) < 0.001);

  const allPass = wilsonCi95(10, 10);
  assert.ok(allPass !== null);
  assert.ok(Math.abs(allPass.low - 0.7225) < 0.001);
  assert.equal(allPass.high, 1);

  const allFail = wilsonCi95(0, 10);
  assert.ok(allFail !== null);
  assert.equal(allFail.low, 0);
  assert.ok(Math.abs(allFail.high - 0.2775) < 0.001);
});

test('summarizeEvalMetrics handles LiveScenarioResult[] and 0-success edge cases', () => {
  const prices: PriceTable = { inputPerMillion: 1.0, outputPerMillion: 2.0, cacheReadPerMillion: 0.1 };
  const results: LiveScenarioResult[] = [
    makeScenarioResult({
      id: 'case-a',
      passed: true,
      metrics: {
        inputTokens: 1_000_000,
        outputTokens: 0,
        knownInputTokens: 1_000_000,
        knownOutputTokens: 0,
        cacheReadTokens: 500_000,
        knownCacheReadTokens: 500_000,
        elapsedMs: 1_000,
      },
    }),
    makeScenarioResult({
      id: 'case-a',
      attempt: 2,
      passed: false,
      classification: 'early_stop',
      reasons: ['missing_check'],
      metrics: {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        knownInputTokens: 1_000_000,
        knownOutputTokens: 500_000,
        cacheReadTokens: 0,
        knownCacheReadTokens: 0,
        elapsedMs: 3_000,
      },
    }),
    makeScenarioResult({
      id: 'case-b',
      passed: true,
      metrics: {
        inputTokens: 500_000,
        outputTokens: 0,
        knownInputTokens: 500_000,
        knownOutputTokens: 0,
        cacheReadTokens: 0,
        knownCacheReadTokens: 0,
        elapsedMs: 5_000,
      },
    }),
  ];

  const summary = summarizeEvalMetrics(results, prices);
  assert.equal(summary.kind, 'scenario');
  assert.equal('firstTryCompletion' in summary, false);
  assert.equal(summary.passRate.numerator, 2);
  assert.equal(summary.passRate.denominator, 3);
  assert.ok(Math.abs((summary.passRate.rate ?? 0) - 2 / 3) < 1e-9);
  assert.ok(summary.passRate.ci95 !== null);
  assert.deepEqual(summary.firstTryPassRate, summary.passRate);

  // Costs: case-a#1 = 0.5*1 + 0.5*0.1 = 0.55; case-a#2 = 1 + 1 = 2.0; case-b#1 = 0.5 -> total = 3.05
  assert.ok(Math.abs((summary.totalCostUsd ?? 0) - 3.05) < 1e-9);
  assert.ok(Math.abs((summary.costPerAttemptUsd ?? 0) - 3.05 / 3) < 1e-9);
  assert.ok(Math.abs((summary.costPerSuccessUsd ?? 0) - 3.05 / 2) < 1e-9);
  assert.deepEqual(summary.latencyMs, { median: 3_000, p90: 5_000 });

  assert.equal(summary.byCase.length, 2);
  assert.equal(summary.byCase[0]!.id, 'case-a');
  assert.equal(summary.byCase[0]!.attempts, 2);
  assert.equal(summary.byCase[0]!.passed, 1);
  assert.deepEqual(summary.byCase[0]!.failedChecks, ['missing_check']);
  assert.equal(summary.byCase[0]!.knownCacheReadTokens, 500_000);
  assert.ok(Math.abs((summary.byCase[0]!.costUsd ?? 0) - 2.55) < 1e-9);

  // 0 successes returns costPerSuccessUsd: null
  const allFailed = summarizeEvalMetrics(
    [makeScenarioResult({ id: 'fail-only', passed: false, reasons: ['boom'] })],
    prices,
  );
  assert.equal(allFailed.passRate.numerator, 0);
  assert.equal(allFailed.firstTryPassRate.numerator, 0);
  assert.ok(allFailed.totalCostUsd !== null && allFailed.totalCostUsd > 0);
  assert.equal(allFailed.costPerSuccessUsd, null);

  // Missing usage returns totalCostUsd: null and costPerSuccessUsd: null
  const incomplete = summarizeEvalMetrics(
    [
      makeScenarioResult({
        id: 'missing-usage',
        passed: true,
        metrics: {
          inputTokens: null,
          outputTokens: null,
          knownInputTokens: 100_000,
          knownOutputTokens: 0,
          unreportedRequests: 1,
        },
      }),
    ],
    prices,
  );
  assert.equal(incomplete.totalCostUsd, null);
  assert.equal(incomplete.costPerSuccessUsd, null);
  assert.ok(Math.abs((incomplete.knownCostLowerBoundUsd ?? 0) - 0.1) < 1e-9);
});

test('summarizeEvalMetrics handles DelegationTrialResult[] including nudges and stage checks', () => {
  const prices: PriceTable = { inputPerMillion: 1.0, outputPerMillion: 4.0, cacheReadPerMillion: 0.2 };
  const trials: DelegationTrialResult[] = [
    makeDelegationResult({
      id: 'queue',
      classification: 'first_completion',
      completed: true,
      nudgesSent: 0,
      metrics: {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        knownInputTokens: 1_000_000,
        knownOutputTokens: 100_000,
        cacheReadTokens: 500_000,
        knownCacheReadTokens: 500_000,
        elapsedMs: 10_000,
      },
    }),
    makeDelegationResult({
      id: 'queue',
      attempt: 2,
      classification: 'recovered_after_nudge',
      completed: true,
      nudgesSent: 1,
      metrics: {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        knownInputTokens: 1_000_000,
        knownOutputTokens: 100_000,
        cacheReadTokens: 500_000,
        knownCacheReadTokens: 500_000,
        elapsedMs: 20_000,
      },
    }),
    makeDelegationResult({
      id: 'travel',
      classification: 'timeout',
      completed: false,
      nudgesSent: 1,
      stages: [
        {
          index: 0,
          kind: 'initial',
          status: 'answered',
          checks: { flights: true, hotels: false },
          newlyPassed: ['flights'],
          lost: [],
          toolCalls: 3,
          tools: ['read', 'write', 'bash'],
          durationMs: 15_000,
          compactions: 0,
          blocked: null,
          error: null,
        },
        {
          index: 1,
          kind: 'nudge',
          status: 'timeout',
          checks: {},
          newlyPassed: [],
          lost: [],
          toolCalls: 0,
          tools: [],
          durationMs: 30_000,
          compactions: null,
          blocked: null,
          error: null,
        },
      ],
      metrics: {
        inputTokens: 500_000,
        outputTokens: 50_000,
        knownInputTokens: 500_000,
        knownOutputTokens: 50_000,
        cacheReadTokens: 0,
        knownCacheReadTokens: 0,
        elapsedMs: 45_000,
      },
    }),
  ];

  const summary = summarizeEvalMetrics(trials, prices);
  assert.equal(summary.kind, 'delegation');
  assert.equal('passRate' in summary, false);
  assert.equal(summary.firstTryCompletion.numerator, 1);
  assert.equal(summary.firstTryCompletion.denominator, 3);
  // queue#1 = 0.5*1 + 0.5*0.2 + 0.1*4 = 1.0; queue#2 = 1.0; travel = 0.5 + 0.2 = 0.7; total = 2.7
  // 2 completed trials -> costPerSuccessUsd = 1.35
  assert.ok(Math.abs((summary.totalCostUsd ?? 0) - 2.7) < 1e-9);
  assert.ok(Math.abs((summary.costPerSuccessUsd ?? 0) - 1.35) < 1e-9);
  assert.deepEqual(summary.latencyMs, { median: 20_000, p90: 45_000 });

  const queueCase = summary.byCase.find(item => item.id === 'queue')!;
  assert.equal(queueCase.attempts, 2);
  assert.equal(queueCase.firstCompletions, 1);
  assert.equal(queueCase.completed, 2);
  assert.deepEqual(queueCase.failedChecks, []);

  const travelCase = summary.byCase.find(item => item.id === 'travel')!;
  assert.equal(travelCase.attempts, 1);
  assert.equal(travelCase.firstCompletions, 0);
  assert.equal(travelCase.completed, 0);
  assert.deepEqual(travelCase.failedChecks, ['hotels']);
});

test('compareEvalReports works on historical phase1-live-baseline.json and phase1-delegation.json shapes', async () => {
  const liveBaseline = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'evals/harness/phase1-live-baseline.json'), 'utf8'),
  ) as { results: Array<Record<string, unknown>> };
  const delegationBaseline = JSON.parse(
    await readFile(resolve(REPO_ROOT, 'evals/harness/phase1-delegation.json'), 'utf8'),
  ) as Array<{ results: Array<Record<string, unknown>> }>;

  const flatPrices = parsePriceSpec('0.5,1.5');
  const cachedPrices = parsePriceSpec('0.5,1.5,0.1');

  // Self-comparison on historical live scenario report (lacks cacheReadTokens):
  // flat input/output pricing yields exact cost, while discounted cacheRead pricing marks cost incomplete (null)
  const liveSelf = compareEvalReports(liveBaseline, liveBaseline, flatPrices);
  assert.equal(liveSelf.summary.kind, 'scenario');
  assert.equal(liveSelf.summary.baselineTotal, 80);
  assert.equal(liveSelf.summary.baselinePass, 80);
  assert.equal(liveSelf.summary.candidatePass, 80);
  assert.equal(liveSelf.summary.passRateDelta, 0);
  assert.equal(liveSelf.summary.costDeltaUsd, 0);
  assert.ok(liveSelf.summary.baselineCostUsd !== null && liveSelf.summary.baselineCostUsd > 0);
  assert.equal(liveSelf.cases.length, 16);
  assert.deepEqual(liveSelf.summary.improvedCases, []);
  assert.deepEqual(liveSelf.summary.regressedCases, []);

  const liveSelfCached = compareEvalReports(liveBaseline, liveBaseline, cachedPrices);
  assert.equal(liveSelfCached.summary.baselineCostUsd, null);
  assert.equal(liveSelfCached.summary.costDeltaUsd, null);
  assert.equal(liveSelfCached.cases[0]!.baselineCostUsd, null);

  // Synthetic candidate with one regression and one added case
  const liveCandidate = structuredClone(liveBaseline);
  liveCandidate.results[0] = { ...liveCandidate.results[0], passed: false, classification: 'early_stop' };
  liveCandidate.results.push(makeScenarioResult({ id: 'new-case', passed: true }));

  const liveDiff = compareEvalReports(liveBaseline, liveCandidate, flatPrices);
  const firstCase = liveDiff.cases[0]!;
  assert.equal(firstCase.baselinePass, 5);
  assert.equal(firstCase.baselineTotal, 5);
  assert.equal(firstCase.candidatePass, 4);
  assert.equal(firstCase.candidateTotal, 5);
  assert.ok(Math.abs((firstCase.passRateDelta ?? 0) - -0.2) < 1e-9);
  assert.deepEqual(liveDiff.summary.regressedCases, [firstCase.id]);
  assert.deepEqual(liveDiff.summary.addedCases, ['new-case']);

  // Historical array-of-reports delegation shape (phase1-delegation.json)
  const delegationCandidate = structuredClone(delegationBaseline);
  delegationCandidate[0]!.results[0] = {
    ...delegationCandidate[0]!.results[0],
    completed: false,
    classification: 'partial_progress',
  };
  const delegationDiff = compareEvalReports(delegationBaseline, delegationCandidate);
  assert.equal(delegationDiff.summary.kind, 'delegation');
  assert.equal(delegationDiff.summary.baselineTotal, 7);
  assert.equal(delegationDiff.summary.baselinePass, 7);
  assert.equal(delegationDiff.summary.candidatePass, 6);
  assert.equal(delegationDiff.summary.baselineCostUsd, null);
  assert.equal(delegationDiff.summary.candidateCostUsd, null);
  assert.deepEqual(delegationDiff.summary.regressedCases, ['queue']);
  assert.equal(delegationDiff.cases.length, 7);

  // Embedded pricing in new reports is respected without passing explicit prices
  const pricedBase = {
    pricing: { inputPerMillion: 1, outputPerMillion: 2 },
    results: [
      makeScenarioResult({
        id: 'p1',
        passed: false,
        metrics: {
          inputTokens: 1_000_000,
          outputTokens: 0,
          knownInputTokens: 1_000_000,
          knownOutputTokens: 0,
        },
      }),
    ],
  };
  const pricedCand = {
    pricing: { inputPerMillion: 1, outputPerMillion: 2 },
    results: [
      makeScenarioResult({
        id: 'p1',
        passed: true,
        metrics: { inputTokens: 500_000, outputTokens: 0, knownInputTokens: 500_000, knownOutputTokens: 0 },
      }),
    ],
  };
  const pricedDiff = compareEvalReports(pricedBase, pricedCand);
  assert.equal(pricedDiff.summary.passRateDelta, 1);
  assert.deepEqual(pricedDiff.summary.improvedCases, ['p1']);
  assert.equal(pricedDiff.cases[0]!.baselineCostUsd, 1);
  assert.equal(pricedDiff.cases[0]!.candidateCostUsd, 0.5);
  assert.equal(pricedDiff.cases[0]!.costDeltaUsd, -0.5);

  // Array of sub-reports: if ANY sub-report has an unpriced attempt for a case, aggregated case cost MUST be null
  const mixedSubReports = [
    {
      pricing: { inputPerMillion: 1, outputPerMillion: 2 },
      results: [
        makeDelegationResult({
          id: 'queue',
          metrics: {
            inputTokens: 1_000_000,
            outputTokens: 0,
            knownInputTokens: 1_000_000,
            knownOutputTokens: 0,
          },
        }),
        makeDelegationResult({
          id: 'travel',
          metrics: { inputTokens: 500_000, outputTokens: 0, knownInputTokens: 500_000, knownOutputTokens: 0 },
        }),
      ],
    },
    {
      // Unpriced sub-report (no pricing, no evalMetrics) with another attempt for 'queue'
      results: [
        makeDelegationResult({
          id: 'queue',
          attempt: 2,
          metrics: {
            inputTokens: 1_000_000,
            outputTokens: 0,
            knownInputTokens: 1_000_000,
            knownOutputTokens: 0,
          },
        }),
      ],
    },
  ];
  const mixedComparison = compareEvalReports(mixedSubReports, mixedSubReports);
  assert.equal(mixedComparison.summary.kind, 'delegation');
  assert.equal(mixedComparison.summary.baselineCostUsd, null);
  const mixedQueue = mixedComparison.cases.find(item => item.id === 'queue')!;
  const mixedTravel = mixedComparison.cases.find(item => item.id === 'travel')!;
  assert.equal(mixedQueue.baselineTotal, 2);
  assert.equal(mixedQueue.baselineCostUsd, null);
  assert.equal(mixedTravel.baselineTotal, 1);
  assert.equal(mixedTravel.baselineCostUsd, 0.5);

  // Same case with one priced attempt and one attempt missing cacheReadTokens under discounted cacheRead pricing -> null
  const partialCacheReport = {
    pricing: { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.1 },
    results: [
      makeScenarioResult({
        id: 'c1',
        metrics: {
          inputTokens: 1_000_000,
          outputTokens: 0,
          knownInputTokens: 1_000_000,
          knownOutputTokens: 0,
          cacheReadTokens: 0,
          knownCacheReadTokens: 0,
        },
      }),
      makeScenarioResult({
        id: 'c1',
        attempt: 2,
        metrics: {
          inputTokens: 1_000_000,
          outputTokens: 0,
          knownInputTokens: 1_000_000,
          knownOutputTokens: 0,
          cacheReadTokens: null,
          knownCacheReadTokens: 0,
        },
      }),
    ],
  };
  const partialCacheCmp = compareEvalReports(partialCacheReport, partialCacheReport);
  assert.equal(partialCacheCmp.summary.baselineCostUsd, null);
  assert.equal(partialCacheCmp.cases[0]!.baselineCostUsd, null);
});
