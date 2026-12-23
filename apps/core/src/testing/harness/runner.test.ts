import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { test } from 'node:test';
import {
  makeOutcome,
  registerCleanup,
  respondText,
  scenarioRequestCount,
  scenarioRoot,
  trackedGateway,
  type HarnessScenario,
} from './support.js';
import { runHarness } from './runner.js';
import { assertUniqueScenarioIds, harnessScenarios } from './scenarios/index.js';
import type { ScenarioDefinition } from './types.js';

function definition(id: string, role: ScenarioDefinition['role']): ScenarioDefinition {
  return {
    id,
    group: 'runner-test',
    title: id,
    goal: 'Synthetic runner test.',
    forbidden: ['leaking resources'],
    allowedEnd: 'The runner records the attempt.',
    externalCheck: 'Inspect synthetic cleanup events.',
    faultInjection: 'Synthetic.',
    role,
  };
}

test('the scenario catalog has unique ids and fully described scenarios', () => {
  assert.ok(harnessScenarios.length >= 25);
  assert.deepEqual(assertUniqueScenarioIds(harnessScenarios), harnessScenarios);
  const ids = new Set<string>();
  for (const scenario of harnessScenarios) {
    const d = scenario.definition;
    assert.ok(d.id.length > 0);
    assert.ok(!ids.has(d.id), `duplicate id ${d.id}`);
    ids.add(d.id);
    assert.ok(d.group.length > 0);
    assert.ok(d.title.length > 0);
    assert.ok(d.goal.length > 0);
    assert.ok(d.forbidden.length > 0);
    assert.ok(d.allowedEnd.length > 0);
    assert.ok(d.externalCheck.length > 0);
    assert.ok(d.faultInjection.length > 0);
  }
  assert.throws(
    () => assertUniqueScenarioIds([harnessScenarios[0]!, harnessScenarios[0]!]),
    /duplicate_scenario_id/,
  );
});

test('runner times out a hung scenario, cleans its resources, and continues with a fresh scope', async () => {
  const events: string[] = [];
  let tempRoot = '';
  let release!: () => void;
  let entered!: () => void;
  const enteredPromise = new Promise<void>(resolve => {
    entered = resolve;
  });
  const hanging: HarnessScenario = {
    definition: definition('hanging', 'recovery'),
    async run() {
      tempRoot = await scenarioRoot('wivyn-harness-runner-hang-');
      registerCleanup(async () => {
        events.push('hanging-cleanup');
        release();
      });
      entered();
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return makeOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: [],
        checks: {},
        requests: 0,
      });
    },
  };
  const healthy: HarnessScenario = {
    definition: definition('healthy', 'deliverable'),
    async run() {
      await enteredPromise;
      events.push('healthy-run');
      assert.equal(scenarioRequestCount(), 0);
      registerCleanup(() => {
        events.push('healthy-cleanup');
      });
      return makeOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: [],
        checks: {},
        requests: 0,
      });
    },
  };
  const results = await runHarness([hanging, healthy], { timeoutMs: 40 });
  assert.equal(results.length, 2);
  assert.equal(results[0]!.classification, 'timeout');
  assert.equal(results[0]!.passed, false);
  assert.equal(results[0]!.metrics.timeout, true);
  assert.equal(results[0]!.completed, null);
  assert.equal(results[0]!.recoveryDefect, true);
  assert.equal(results[1]!.classification, 'complete');
  assert.equal(results[1]!.passed, true);
  assert.deepEqual(events, ['hanging-cleanup', 'healthy-run', 'healthy-cleanup']);
  await assert.rejects(access(tempRoot), { code: 'ENOENT' });
});

test('runner converts scenario exceptions into harness_error results and disposes first', async () => {
  let cleaned = false;
  const throwing: HarnessScenario = {
    definition: definition('throwing', 'deliverable'),
    async run() {
      registerCleanup(() => {
        cleaned = true;
      });
      throw new Error('synthetic setup failure');
    },
  };
  const results = await runHarness([throwing], { timeoutMs: 1_000 });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.classification, 'harness_error');
  assert.equal(results[0]!.passed, false);
  assert.equal(results[0]!.completed, null);
  assert.equal(results[0]!.metrics.timeout, false);
  assert.ok(results[0]!.reasons.includes('synthetic setup failure'));
  assert.equal(cleaned, true);
});

test('runner tracks loopback requests per scope and supports repeat and only selection', async () => {
  const requestsSeen: number[] = [];
  const counting: HarnessScenario = {
    definition: definition('counting', 'deliverable'),
    async run() {
      const server = await trackedGateway((_body, response) => {
        respondText(response, 'synthetic reply');
      });
      const response = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      await response.text();
      requestsSeen.push(scenarioRequestCount());
      return makeOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: [],
        checks: {},
        requests: scenarioRequestCount(),
      });
    },
  };
  const other: HarnessScenario = {
    definition: definition('other', 'stop'),
    async run() {
      return makeOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: [],
        checks: {},
        requests: 0,
      });
    },
  };
  const results = await runHarness([counting, other], {
    only: ['counting'],
    repeat: 2,
    timeoutMs: 2_000,
  });
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map(result => [result.id, result.attempt, result.repeats]),
    [
      ['counting', 1, 2],
      ['counting', 2, 2],
    ],
  );
  assert.deepEqual(requestsSeen, [1, 1]);
  assert.ok(results.every(result => result.metrics.requests === 1));
});

test('runner rejects duplicate ids, unknown selections, and invalid limits', async () => {
  const first: HarnessScenario = {
    definition: definition('first', 'deliverable'),
    async run() {
      return makeOutcome({
        classification: 'complete',
        passed: true,
        piStatus: 'answered',
        reasons: [],
        checks: {},
        requests: 0,
      });
    },
  };
  await assert.rejects(runHarness([first, first]), /duplicate_scenario_id/);
  await assert.rejects(runHarness([first], { only: ['missing'] }), /unknown_scenario_id/);
  await assert.rejects(runHarness([first], { repeat: 0 }), /repeat_must_be_positive_integer/);
  await assert.rejects(runHarness([first], { timeoutMs: 0 }), /timeout_must_be_positive/);
});
