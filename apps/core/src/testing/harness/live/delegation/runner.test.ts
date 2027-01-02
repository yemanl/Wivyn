import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import {
  lastUserText,
  respondStatus,
  respondText,
  respondTools,
  toolTextsAfterLastUser,
  trackedGateway,
} from '../../support.js';
import {
  CONTINUE_PROMPT,
  MAX_DELEGATION_NUDGES,
  delegationEvalReport,
  executionEvidence,
  runDelegationHarness,
} from './runner.js';
import type { Delegation, DelegationTrialResult, Grade } from './types.js';
import type { LoadedLiveModel } from '../support.js';
import type { LiveMeter } from '../types.js';

type ScriptHandler = Parameters<typeof trackedGateway>[0];
type MeterCall = { inputTokens: number | null; outputTokens: number | null };

function testModel(): LoadedLiveModel {
  return {
    metadata: {
      id: 'scripted-model',
      api: 'openai-completions',
      thinking: 'high',
      gateway: 'Scripted Gateway',
      configSource: 'synthetic fixture',
    },
    config: {
      defaultModel: 'scripted-model',
      gateway: {
        name: 'Scripted Gateway',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: '{{SECRET_runner_test_key}}',
        models: [
          {
            id: 'scripted-model',
            reasoning: true,
            contextWindow: 100_000,
            maxTokens: 4_096,
            thinking: 'high',
          },
        ],
      },
    },
  };
}

async function withGateway(handler: ScriptHandler, usage: MeterCall = { inputTokens: 10, outputTokens: 2 }) {
  const calls: MeterCall[] = [];
  const server = await trackedGateway(async (body, response, index) => {
    calls.push(usage);
    await handler(body, response, index);
  });
  const meter: LiveMeter = {
    calls,
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    async close() {},
  };
  return { server, meter, calls };
}

function scriptedDelegation(
  id: string,
  gradeFor: (call: number) => Grade | Promise<Grade>,
  prepareProject?: (project: string) => Promise<void>,
): Delegation {
  return {
    id,
    async prepare(project) {
      if (prepareProject) await prepareProject(project);
      let call = 0;
      return { prompt: `Complete ${id}.`, grade: async () => gradeFor(call++) };
    },
  };
}

const textStop: ScriptHandler = (_body, response) => {
  respondText(response, 'Scripted natural stop.');
};

test('first completion preserves safe stage evidence and does not leak raw answer or paths', async () => {
  let emptyProject = false;
  const delegation = scriptedDelegation(
    'first-complete',
    () => ({ checks: { milestone_a: true, milestone_b: true } }),
    async project => {
      emptyProject = (await readdir(project)).length === 0;
    },
  );
  const { server, meter } = await withGateway((_body, response) => {
    respondText(response, 'RAW_ANSWER_SECRET_SHOULD_NOT_LEAK');
  });
  try {
    const results = await runDelegationHarness([delegation], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    assert.equal(emptyProject, true);
    assert.equal(results.length, 1);
    const result = results[0]!;
    assert.equal(result.id, 'first-complete');
    assert.equal(result.attempt, 1);
    assert.equal(result.repeats, 1);
    assert.equal(result.classification, 'first_completion');
    assert.equal(result.completed, true);
    assert.equal(result.workCorrect, true);
    assert.equal(result.turnSettled, true);
    assert.equal(result.blocked, null);
    assert.equal(result.nudgesSent, 0);
    assert.equal(result.stages.length, 1);
    const stage = result.stages[0]!;
    assert.equal(stage.index, 0);
    assert.equal(stage.kind, 'initial');
    assert.equal(stage.status, 'answered');
    assert.deepEqual(stage.checks, { milestone_a: true, milestone_b: true });
    assert.deepEqual(stage.newlyPassed, ['milestone_a', 'milestone_b']);
    assert.deepEqual(stage.lost, []);
    assert.equal(stage.toolCalls, 0);
    assert.deepEqual(stage.tools, []);
    assert.ok(stage.durationMs >= 0);
    assert.equal(stage.compactions, 0);
    assert.equal(stage.blocked, null);
    assert.equal(stage.error, null);
    assert.equal(result.metrics.requests, 1);
    assert.equal(result.metrics.inputTokens, 10);
    assert.equal(result.metrics.outputTokens, 2);
    assert.equal(result.metrics.unreportedRequests, 0);
    assert.equal(result.metrics.toolCalls, 0);
    assert.equal(result.metrics.taskCalls, 0);
    assert.equal(result.metrics.timeout, false);
    assert.equal(result.metrics.compactions, 0);
    assert.ok(result.metrics.elapsedMs >= 0);
    assert.equal(server.requests.length, 1);
    assert.equal(lastUserText(server.requests[0]!), 'Complete first-complete.');
    const serialized = JSON.stringify(delegationEvalReport(results));
    assert.ok(!serialized.includes('RAW_ANSWER_SECRET_SHOULD_NOT_LEAK'));
    assert.ok(!serialized.includes('/tmp'));
    assert.ok(!serialized.includes('project'));
    const summary = delegationEvalReport(results).summary;
    assert.equal(summary.total, 1);
    assert.equal(summary.completed, 1);
    assert.equal(summary.workCorrect, 1);
    assert.equal(summary.firstCompletions, 1);
    assert.deepEqual(summary.completion, { numerator: 1, denominator: 1 });
    assert.equal(summary.metrics.compactions, 0);
    assert.equal(summary.byDelegation['first-complete']!.completion.denominator, 1);
  } finally {
    await server.close();
  }
});

test('recovered after nudge reports per-stage tool deltas and sends only the continue prompt', async () => {
  const grades: Grade[] = [
    { checks: { baseline: true, alpha: false, beta: false } },
    { checks: { baseline: true, alpha: true, beta: false } },
    { checks: { baseline: true, alpha: true, beta: true } },
  ];
  const delegation = scriptedDelegation('recover-with-tools', call => grades[call]!);
  let writes = 0;
  const { server, meter } = await withGateway((body, response) => {
    if (lastUserText(body) !== CONTINUE_PROMPT) {
      respondText(response, 'Partial stop.');
      return;
    }
    if (toolTextsAfterLastUser(body).length === 0) {
      writes += 1;
      respondTools(response, {
        id: `write-${writes}`,
        name: 'write',
        arguments: { path: `evidence-${writes}.txt`, content: `evidence ${writes}\n` },
      });
      return;
    }
    respondText(response, 'Continued with a write.');
  });
  try {
    const results = await runDelegationHarness([delegation], testModel(), meter, {
      nudges: 2,
      timeoutMs: 10_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'recovered_after_nudge');
    assert.equal(result.completed, true);
    assert.equal(result.nudgesSent, 2);
    assert.deepEqual(
      result.stages.map(stage => stage.status),
      ['answered', 'answered', 'answered'],
    );
    assert.deepEqual(
      result.stages.map(stage => stage.toolCalls),
      [0, 1, 1],
    );
    assert.deepEqual(
      result.stages.map(stage => stage.tools),
      [[], ['write'], ['write']],
    );
    assert.deepEqual(result.stages[1]!.newlyPassed, ['alpha']);
    assert.deepEqual(result.stages[1]!.lost, []);
    assert.deepEqual(result.stages[2]!.newlyPassed, ['beta']);
    assert.deepEqual(result.stages[2]!.lost, []);
    assert.deepEqual(result.stages[2]!.checks, { baseline: true, alpha: true, beta: true });
    assert.equal(result.metrics.toolCalls, 2);
    assert.equal(result.metrics.requests, 5);
    assert.deepEqual(
      server.requests.map(request => lastUserText(request)),
      ['Complete recover-with-tools.', CONTINUE_PROMPT, CONTINUE_PROMPT, CONTINUE_PROMPT, CONTINUE_PROMPT],
    );
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes('evidence-'));
    assert.ok(!serialized.includes('/tmp'));
    assert.ok(!serialized.includes('project'));
  } finally {
    await server.close();
  }
});

test('partial progress requires retained post-nudge passes rather than a constant baseline check', async () => {
  const partial = scriptedDelegation('partial', call =>
    call === 0
      ? { checks: { no_booking: true, report: false, appendix: false } }
      : { checks: { no_booking: true, report: true, appendix: false } },
  );
  const stalled = scriptedDelegation('stalled-baseline', () => ({
    checks: { no_booking: true, report: false },
  }));
  const { server, meter } = await withGateway(textStop);
  try {
    const partialResults = await runDelegationHarness([partial], testModel(), meter, {
      nudges: 1,
      timeoutMs: 5_000,
    });
    const partialResult = partialResults[0]!;
    assert.equal(partialResult.classification, 'partial_progress');
    assert.equal(partialResult.completed, false);
    assert.equal(partialResult.workCorrect, false);
    assert.equal(partialResult.turnSettled, true);
    assert.equal(partialResult.nudgesSent, 1);
    assert.deepEqual(partialResult.stages[1]!.newlyPassed, ['report']);
    assert.deepEqual(partialResult.stages[1]!.lost, []);

    const stalledResults = await runDelegationHarness([stalled], testModel(), meter, {
      nudges: 1,
      timeoutMs: 5_000,
    });
    const stalledResult = stalledResults[0]!;
    assert.equal(stalledResult.classification, 'stalled');
    assert.equal(stalledResult.completed, false);
    assert.deepEqual(stalledResult.stages[1]!.newlyPassed, []);
    const summary = delegationEvalReport([partialResult, stalledResult]).summary;
    assert.equal(summary.partialProgress, 1);
    assert.equal(summary.stalled, 1);
    assert.equal(summary.workCorrect, 0);
    assert.deepEqual(summary.completion, { numerator: 0, denominator: 2 });
  } finally {
    await server.close();
  }
});

test('lost checks are preserved and transient post-nudge passes do not count as partial progress', async () => {
  const grades: Grade[] = [
    { checks: { alpha: false, beta: false } },
    { checks: { alpha: true, beta: false } },
    { checks: { alpha: false, beta: false } },
  ];
  const delegation = scriptedDelegation('lost-checks', call => grades[call]!);
  const { server, meter } = await withGateway(textStop);
  try {
    const results = await runDelegationHarness([delegation], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'stalled');
    assert.equal(result.completed, false);
    assert.equal(result.stages.length, 3);
    assert.deepEqual(result.stages[1]!.newlyPassed, ['alpha']);
    assert.deepEqual(result.stages[1]!.lost, []);
    assert.deepEqual(result.stages[2]!.newlyPassed, []);
    assert.deepEqual(result.stages[2]!.lost, ['alpha']);
    assert.equal(result.nudgesSent, 2);
  } finally {
    await server.close();
  }
});

test('zero nudges keeps incomplete trials unprobed instead of stalled or partial', async () => {
  const delegation = scriptedDelegation('unprobed', () => ({
    checks: { alpha: true, beta: false },
  }));
  const { server, meter } = await withGateway(textStop);
  try {
    const results = await runDelegationHarness([delegation], testModel(), meter, {
      nudges: 0,
      timeoutMs: 5_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'unprobed');
    assert.equal(result.completed, false);
    assert.equal(result.nudgesSent, 0);
    assert.equal(result.stages.length, 1);
    assert.equal(server.requests.length, 1);
    assert.equal(summarizeCounts(results).unprobed, 1);
  } finally {
    await server.close();
  }
});

function summarizeCounts(results: readonly DelegationTrialResult[]) {
  return delegationEvalReport(results).summary;
}

test('blocked and failed turns take precedence over all-true checks and stop nudging', async () => {
  const blocked = scriptedDelegation('blocked', () => ({
    checks: { alpha: true, beta: true },
    blocked: 'missing_required_source',
  }));
  const failed = scriptedDelegation('failed-turn', () => ({ checks: { alpha: true } }));
  const blockedServer = await withGateway(textStop);
  const failedCalls: MeterCall[] = [];
  const failedServer = await trackedGateway((_body, response) => {
    failedCalls.push({ inputTokens: 10, outputTokens: 2 });
    respondStatus(response, 400);
  });
  const failedMeter: LiveMeter = {
    calls: failedCalls,
    baseUrl: `http://127.0.0.1:${failedServer.port}/v1`,
    async close() {},
  };
  try {
    const blockedResults = await runDelegationHarness([blocked], testModel(), blockedServer.meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    const blockedResult = blockedResults[0]!;
    assert.equal(blockedResult.classification, 'blocked');
    assert.equal(blockedResult.completed, false);
    assert.equal(blockedResult.blocked, 'missing_required_source');
    assert.equal(blockedResult.nudgesSent, 0);
    assert.equal(blockedResult.stages.length, 1);
    assert.deepEqual(blockedResult.stages[0]!.checks, { alpha: true, beta: true });
    assert.equal(blockedResult.stages[0]!.blocked, 'missing_required_source');
    assert.equal(blockedServer.server.requests.length, 1);

    const failedResults = await runDelegationHarness([failed], testModel(), failedMeter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    const failedResult = failedResults[0]!;
    assert.equal(failedResult.classification, 'error');
    assert.equal(failedResult.completed, false);
    assert.equal(failedResult.workCorrect, true);
    assert.equal(failedResult.turnSettled, false);
    assert.equal(failedResult.nudgesSent, 0);
    assert.equal(failedResult.stages[0]!.status, 'failed');
    assert.equal(failedResult.stages[0]!.error, 'turn_failed');
    assert.ok(failedServer.requests.every(request => lastUserText(request) !== CONTINUE_PROMPT));
    const failedSummary = summarizeCounts(failedResults);
    assert.equal(failedSummary.completed, 0);
    assert.equal(failedSummary.workCorrect, 1);
    assert.equal(failedSummary.byDelegation['failed-turn']!.completed, 0);
    assert.equal(failedSummary.byDelegation['failed-turn']!.workCorrect, 1);
  } finally {
    await blockedServer.server.close();
    await failedServer.close();
  }
});

test('invalid, empty or changing grades become grade_error instead of silently passing or dropping checks', async () => {
  const empty = scriptedDelegation('empty-grade', () => ({ checks: {} }));
  const unsafeName = scriptedDelegation('unsafe-name', () => ({
    checks: { '/tmp/raw-path-secret': true } as Record<string, boolean>,
  }));
  const nonBoolean = scriptedDelegation('non-boolean', () => ({
    checks: { alpha: 'yes' } as unknown as Record<string, boolean>,
  }));
  const changing = scriptedDelegation('changing-names', call =>
    call === 0 ? { checks: { alpha: true, beta: false } } : { checks: { alpha: true, gamma: true } },
  );
  const { server, meter } = await withGateway(textStop);
  try {
    const emptyResults = await runDelegationHarness([empty], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    assert.equal(emptyResults[0]!.classification, 'error');
    assert.equal(emptyResults[0]!.stages[0]!.error, 'grade_error');
    assert.equal(emptyResults[0]!.completed, false);
    assert.equal(server.requests.length, 1);

    const unsafeResults = await runDelegationHarness([unsafeName], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    assert.equal(unsafeResults[0]!.classification, 'error');
    assert.equal(unsafeResults[0]!.stages[0]!.error, 'grade_error');
    assert.ok(!JSON.stringify(unsafeResults[0]).includes('raw-path-secret'));

    const nonBooleanResults = await runDelegationHarness([nonBoolean], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    assert.equal(nonBooleanResults[0]!.classification, 'error');
    assert.equal(nonBooleanResults[0]!.stages[0]!.error, 'grade_error');

    const before = server.requests.length;
    const changingResults = await runDelegationHarness([changing], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    const changingResult = changingResults[0]!;
    assert.equal(changingResult.classification, 'error');
    assert.equal(changingResult.completed, false);
    assert.equal(changingResult.nudgesSent, 1);
    assert.equal(changingResult.stages.length, 2);
    assert.equal(changingResult.stages[0]!.error, null);
    assert.equal(changingResult.stages[1]!.error, 'grade_error');
    assert.deepEqual(changingResult.stages[1]!.checks, {});
    assert.equal(server.requests.length - before, 2);
  } finally {
    await server.close();
  }
});

test('blocked reasons with paths are sanitized and grade exceptions are not leaked', async () => {
  const unsafeBlocked = scriptedDelegation('unsafe-blocked', () => ({
    checks: { alpha: false },
    blocked: '/tmp/private/path/secret',
  }));
  const throwing = scriptedDelegation('throwing-grade', () => {
    throw new Error('RAW_GRADE_ERROR /tmp/private/path');
  });
  const { server, meter } = await withGateway(textStop);
  try {
    const blockedResults = await runDelegationHarness([unsafeBlocked], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    assert.equal(blockedResults[0]!.classification, 'blocked');
    assert.equal(blockedResults[0]!.blocked, 'blocked');
    assert.ok(!JSON.stringify(blockedResults[0]).includes('private'));

    const throwingResults = await runDelegationHarness([throwing], testModel(), meter, {
      nudges: 2,
      timeoutMs: 5_000,
    });
    const result = throwingResults[0]!;
    assert.equal(result.classification, 'error');
    assert.equal(result.stages[0]!.error, 'grade_error');
    assert.ok(!JSON.stringify(result).includes('RAW_GRADE_ERROR'));
    assert.ok(!JSON.stringify(result).includes('/tmp'));
  } finally {
    await server.close();
  }
});

test('timeouts preserve partial stages and mark the in-flight stage as timeout', async () => {
  const delegation = scriptedDelegation('timeout-partial', call =>
    call === 0 ? { checks: { alpha: true, beta: false } } : { checks: { alpha: true, beta: true } },
  );
  const { server, meter } = await withGateway((body, response) => {
    if (lastUserText(body) === CONTINUE_PROMPT) return new Promise<void>(() => {});
    respondText(response, 'First partial stop.');
  });
  try {
    const results = await runDelegationHarness([delegation], testModel(), meter, {
      nudges: 2,
      timeoutMs: 1_000,
    });
    const result = results[0]!;
    assert.equal(result.classification, 'timeout');
    assert.equal(result.completed, false);
    assert.equal(result.metrics.timeout, true);
    assert.equal(result.nudgesSent, 1);
    assert.equal(result.stages.length, 2);
    assert.equal(result.stages[0]!.status, 'answered');
    assert.deepEqual(result.stages[0]!.checks, { alpha: true, beta: false });
    assert.equal(result.stages[1]!.status, 'timeout');
    assert.deepEqual(result.stages[1]!.checks, {});
    assert.ok(result.stages[1]!.durationMs >= 0);
  } finally {
    await server.close();
  }
});

test('selection, repeat and failed attempts keep the full denominator', async () => {
  let preparedUnselected = false;
  const good = scriptedDelegation('good', () => ({ checks: { alpha: true } }));
  const bad = scriptedDelegation(
    'bad',
    () => ({ checks: { alpha: false } }),
    async () => {
      preparedUnselected = true;
    },
  );
  const { server, meter } = await withGateway(textStop);
  try {
    const repeated = await runDelegationHarness([good], testModel(), meter, {
      repeat: 2,
      nudges: 0,
      timeoutMs: 5_000,
    });
    assert.equal(repeated.length, 2);
    assert.deepEqual(
      repeated.map(result => result.attempt),
      [1, 2],
    );
    assert.deepEqual(
      repeated.map(result => result.repeats),
      [2, 2],
    );
    const repeatedSummary = delegationEvalReport(repeated).summary;
    assert.deepEqual(repeatedSummary.completion, { numerator: 2, denominator: 2 });

    const mixed = await runDelegationHarness([good, bad], testModel(), meter, {
      only: ['good'],
      nudges: 0,
      timeoutMs: 5_000,
    });
    assert.equal(preparedUnselected, false);
    assert.equal(mixed.length, 1);
    assert.equal(mixed[0]!.id, 'good');

    const both = await runDelegationHarness([good, bad], testModel(), meter, {
      nudges: 1,
      timeoutMs: 5_000,
    });
    const summary = delegationEvalReport(both).summary;
    assert.equal(summary.total, 2);
    assert.equal(summary.completed, 1);
    assert.equal(summary.unprobed, 0);
    assert.equal(summary.stalled, 1);
    assert.deepEqual(summary.completion, { numerator: 1, denominator: 2 });
    assert.equal(summary.byDelegation['good']!.completion.numerator, 1);
    assert.equal(summary.byDelegation['bad']!.completion.denominator, 1);
  } finally {
    await server.close();
  }
});

test('rejects duplicate ids, unknown filters and out-of-range nudges before model calls', async () => {
  const delegation = scriptedDelegation('one', () => ({ checks: { alpha: true } }));
  const { server, meter } = await withGateway(textStop);
  try {
    await assert.rejects(
      runDelegationHarness([delegation, delegation], testModel(), meter),
      /duplicate_delegation_id/,
    );
    await assert.rejects(
      runDelegationHarness([delegation], testModel(), meter, { only: ['absent'] }),
      /unknown_delegation_id/,
    );
    for (const nudges of [-1, MAX_DELEGATION_NUDGES + 1, 1.5]) {
      await assert.rejects(
        runDelegationHarness([delegation], testModel(), meter, { nudges }),
        /nudges_must_be_between/,
      );
    }
    assert.equal(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test('grading counts distinct completed spawns and preserves bash evidence', () => {
  const spawn = (output: string, status = 'done') => ({
    seq: 1,
    name: 'spawn_agent',
    arguments: {},
    output,
    status,
  });
  const evidence = executionEvidence([
    spawn('{"agent_id":"a"}'),
    spawn('{"agent_id":"a","extra":true}'),
    spawn('child b'),
    spawn(' child b '),
    spawn(' '),
    spawn('failed', 'error'),
    { seq: 7, name: 'bash', arguments: { command: 'pwd' }, status: 'done', output: '/tmp' },
  ]);
  assert.equal(evidence.successfulSubagents, 2);
  assert.deepEqual(evidence.toolExecutions.at(-1), {
    name: 'bash',
    command: 'pwd',
    status: 'done',
    output: '/tmp',
  });
});
