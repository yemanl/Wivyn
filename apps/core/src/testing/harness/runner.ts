import { performance } from 'node:perf_hooks';
import {
  beginScenarioScope,
  disposeScenarioScope,
  makeOutcome,
  runInScenarioScope,
  scenarioRequestCount,
  type HarnessScenario,
} from './support.js';
import { resolveScenarioDimension, resolveScenarioSuite } from './summary.js';
import type { ScenarioOutcome, ScenarioResult } from './types.js';

export type HarnessRunOptions = {
  readonly repeat?: number;
  readonly timeoutMs?: number;
  readonly only?: readonly string[];
};

type AttemptResult =
  | { readonly kind: 'outcome'; readonly outcome: ScenarioOutcome }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'timeout' };

const DEFAULT_REPEAT = 1;
const DEFAULT_TIMEOUT_MS = 30_000;

function validateScenarios(scenarios: readonly HarnessScenario[]): void {
  const ids = new Set<string>();
  for (const scenario of scenarios) {
    const { id } = scenario.definition;
    if (ids.has(id)) throw new Error(`duplicate_scenario_id: ${id}`);
    ids.add(id);
  }
}

function selectScenarios(
  scenarios: readonly HarnessScenario[],
  only: readonly string[] | undefined,
): readonly HarnessScenario[] {
  if (!only?.length) return scenarios;
  const available = new Set(scenarios.map(scenario => scenario.definition.id));
  for (const id of only) {
    if (!available.has(id)) throw new Error(`unknown_scenario_id: ${id}`);
  }
  const selected = new Set(only);
  return scenarios.filter(scenario => selected.has(scenario.definition.id));
}

function timeoutOutcome(scenario: HarnessScenario, timeoutMs: number, requests: number): ScenarioOutcome {
  return makeOutcome({
    classification: 'timeout',
    passed: false,
    piStatus: 'no_turn',
    reasons: [`scenario_timeout_after_${timeoutMs}ms`],
    checks: { timeoutMs },
    requests,
    recoveryDefect: scenario.definition.role === 'recovery',
  });
}

function errorOutcome(error: unknown, requests: number): ScenarioOutcome {
  const message = error instanceof Error ? error.message : String(error);
  return makeOutcome({
    classification: 'harness_error',
    passed: false,
    piStatus: 'no_turn',
    reasons: ['scenario_threw', message],
    checks: { error: message },
    requests,
  });
}

export async function runHarness(
  scenarios: readonly HarnessScenario[],
  options: HarnessRunOptions = {},
): Promise<readonly ScenarioResult[]> {
  validateScenarios(scenarios);
  const repeat = options.repeat ?? DEFAULT_REPEAT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(repeat) || repeat < 1) {
    throw new Error('repeat_must_be_positive_integer');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('timeout_must_be_positive');
  }
  const selected = selectScenarios(scenarios, options.only);
  const results: ScenarioResult[] = [];

  for (const scenario of selected) {
    for (let attempt = 1; attempt <= repeat; attempt += 1) {
      const scope = beginScenarioScope();
      const started = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result!: ScenarioResult;
      try {
        const attemptPromise: Promise<AttemptResult> = runInScenarioScope(scope, () => scenario.run()).then(
          outcome => ({ kind: 'outcome' as const, outcome }),
          error => ({ kind: 'error' as const, error }),
        );
        const timeoutPromise = new Promise<AttemptResult>(resolve => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
        });
        const settled = await Promise.race([attemptPromise, timeoutPromise]);
        const elapsedMs = Math.max(0, Math.round(performance.now() - started));
        const requests = scenarioRequestCount(scope);
        const outcome =
          settled.kind === 'outcome'
            ? settled.outcome
            : settled.kind === 'timeout'
              ? timeoutOutcome(scenario, timeoutMs, requests)
              : errorOutcome(settled.error, requests);
        result = {
          ...scenario.definition,
          suite: resolveScenarioSuite(scenario.definition),
          dimension: resolveScenarioDimension(scenario.definition),
          ...outcome,
          attempt,
          repeats: repeat,
          metrics: {
            ...outcome.metrics,
            elapsedMs,
            timeout: settled.kind === 'timeout',
          },
        };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        await disposeScenarioScope(scope);
      }
      results.push(result);
    }
  }
  return results;
}
