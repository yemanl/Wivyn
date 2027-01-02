import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { openCore } from '../../core.js';
import { resolveScenarioDimension, resolveScenarioSuite } from '../summary.js';
import type { LoadedLiveModel } from './support.js';
import { makeLiveOutcome, summarizeLiveUsage, writeLiveHome } from './support.js';
import type {
  LiveMeter,
  LiveRunOptions,
  LiveScenario,
  LiveScenarioContext,
  LiveScenarioOutcome,
  LiveScenarioResult,
} from './types.js';

type AttemptResult =
  | { readonly kind: 'outcome'; readonly outcome: LiveScenarioOutcome }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'timeout' };

const DEFAULT_REPEAT = 1;
const DEFAULT_TIMEOUT_MS = 180_000;

function validateScenarios(scenarios: readonly LiveScenario[]): void {
  const ids = new Set<string>();
  for (const scenario of scenarios) {
    const { id } = scenario.definition;
    if (ids.has(id)) throw new Error(`duplicate_scenario_id: ${id}`);
    ids.add(id);
  }
}

function selectScenarios(
  scenarios: readonly LiveScenario[],
  only: readonly string[] | undefined,
): readonly LiveScenario[] {
  if (!only?.length) return scenarios;
  const available = new Set(scenarios.map(scenario => scenario.definition.id));
  for (const id of only) {
    if (!available.has(id)) throw new Error(`unknown_scenario_id: ${id}`);
  }
  const selected = new Set(only);
  return scenarios.filter(scenario => selected.has(scenario.definition.id));
}

function timeoutOutcome(timeoutMs: number): LiveScenarioOutcome {
  return makeLiveOutcome({
    classification: 'timeout',
    passed: false,
    piStatus: 'no_turn',
    reasons: [`scenario_timeout_after_${timeoutMs}ms`],
    checks: { timeoutMs },
  });
}

function errorOutcome(error: unknown): LiveScenarioOutcome {
  const message = error instanceof Error ? error.message : String(error);
  return makeLiveOutcome({
    classification: 'harness_error',
    passed: false,
    piStatus: 'no_turn',
    reasons: ['scenario_threw', message],
    checks: { error: message },
  });
}

async function cancelPending(core: Awaited<ReturnType<typeof openCore>>): Promise<void> {
  try {
    const list = await core.conversations.list({});
    for (const conversation of list.conversations) {
      const snapshot = await core.conversations.snapshot({
        conversationId: conversation.conversationId,
        page: { limit: 0 },
      });
      for (const turn of snapshot.turns) {
        if (turn.status === 'pending') {
          await core.conversations
            .cancel({
              conversationId: conversation.conversationId,
              requestId: turn.requestId,
            })
            .catch(() => {});
        }
      }
    }
  } catch {
    // Startup or already closed cores have nothing to cancel.
  }
  await core.close().catch(() => {});
}

export async function runLiveHarness(
  scenarios: readonly LiveScenario[],
  model: LoadedLiveModel,
  meter: LiveMeter,
  options: LiveRunOptions = {},
): Promise<readonly LiveScenarioResult[]> {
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
  const results: LiveScenarioResult[] = [];

  for (const scenario of selected) {
    for (let attempt = 1; attempt <= repeat; attempt += 1) {
      const root = await mkdtemp(join(tmpdir(), 'wivyn-live-harness-'));
      await writeLiveHome(root, model, meter.baseUrl);
      const cleanups: Array<() => void | Promise<void>> = [() => rm(root, { recursive: true, force: true })];
      let disposed = false;
      const registerCleanup = (cleanup: () => void | Promise<void>): void => {
        if (disposed) {
          void Promise.resolve()
            .then(cleanup)
            .catch(() => {});
          return;
        }
        cleanups.push(cleanup);
      };
      const context: LiveScenarioContext = {
        root,
        registerCleanup,
        async openCore(coreOptions = {}) {
          if (disposed) throw new Error('scenario_scope_disposed');
          const core = await openCore(root, {
            off: coreOptions.off ?? ['title'],
            ...(coreOptions.extra ? { extra: coreOptions.extra } : {}),
          });
          registerCleanup(() => cancelPending(core));
          return core;
        },
      };
      const dispose = async (): Promise<void> => {
        disposed = true;
        for (const cleanup of cleanups.splice(0).reverse()) {
          try {
            await cleanup();
          } catch {
            // Cleanup continues so one failure does not leak the remaining resources.
          }
        }
      };

      const requestsBefore = meter.calls.length;
      const started = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: LiveScenarioResult | undefined;
      try {
        const attemptPromise = scenario.run(context).then(
          outcome => ({ kind: 'outcome' as const, outcome }),
          error => ({ kind: 'error' as const, error }),
        );
        const timeoutPromise = new Promise<AttemptResult>(resolve => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
        });
        const settled = await Promise.race([attemptPromise, timeoutPromise]);
        const elapsedMs = Math.max(0, Math.round(performance.now() - started));
        await dispose();
        await new Promise(resolve => setTimeout(resolve, settled.kind === 'timeout' ? 100 : 0));
        const usage = summarizeLiveUsage(meter.calls.slice(requestsBefore));
        const outcome =
          settled.kind === 'outcome'
            ? settled.outcome
            : settled.kind === 'timeout'
              ? timeoutOutcome(timeoutMs)
              : errorOutcome(settled.error);
        result = {
          ...scenario.definition,
          suite: resolveScenarioSuite(scenario.definition),
          dimension: resolveScenarioDimension(scenario.definition),
          ...outcome,
          attempt,
          repeats: repeat,
          metrics: {
            requests: usage.requests,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            knownInputTokens: usage.knownInputTokens,
            knownOutputTokens: usage.knownOutputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            knownCacheReadTokens: usage.knownCacheReadTokens,
            knownCacheWriteTokens: usage.knownCacheWriteTokens,
            unreportedRequests: usage.unreportedRequests,
            toolCalls: outcome.toolCalls ?? 0,
            taskCalls: outcome.taskCalls ?? 0,
            reviewTasks: outcome.reviewTasks ?? 0,
            elapsedMs,
            timeout: settled.kind === 'timeout',
          },
        };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (!disposed) await dispose();
      }
      if (result) {
        results.push(result);
        options.onResult?.(result);
      }
    }
  }
  return results;
}
