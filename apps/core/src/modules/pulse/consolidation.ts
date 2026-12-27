import type { Op } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { SleepPhase } from './sleep.js';

export const CONSOLIDATION_SCHEMA = 'ALTER TABLE changesets ADD COLUMN sleep_data TEXT;';
export const SLEEP_INPUT_TOKEN_LIMIT = 64000;
export const SLEEP_MIN_INPUT_TOKEN_LIMIT = 16000;
export const SLEEP_MAX_INPUT_TOKEN_LIMIT = 128000;

export function sleepInputTokenLimit(ctx: ModuleContext, outputReserve?: number): number {
  const limits = ctx.has('models') ? ctx.use('models').completionLimits('mind') : null;
  if (!limits) return SLEEP_INPUT_TOKEN_LIMIT;
  const reserve = outputReserve ?? Math.min(limits.maxTokens, Math.floor(limits.contextWindow * 0.5));
  const safeCeiling = Math.max(2000, limits.contextWindow - reserve);
  const scaled = Math.floor(safeCeiling * 0.6);
  return Math.min(safeCeiling, SLEEP_MAX_INPUT_TOKEN_LIMIT, Math.max(SLEEP_MIN_INPUT_TOKEN_LIMIT, scaled));
}

function mergeOps(target: Op[], incoming: readonly Op[]): void {
  for (const op of incoming) {
    const idx = target.findIndex(
      prior => prior.module === op.module && prior.op === op.op && prior.id === op.id,
    );
    if (idx >= 0) {
      target[idx] = { ...op, before: target[idx]!.before };
    } else {
      target.push(op);
    }
  }
}

/**
 * Sleep phase 1: strictly deterministic typed-memory hygiene, deduplication, and
 * `valid_until` expiration (ADR-0034 Section 9). Makes zero LLM calls.
 */
export function sleepConsolidation(ctx: ModuleContext): SleepPhase {
  return {
    phase: 1,
    async plan() {
      if (!ctx.has('memory')) return { ops: [] };
      const memory = ctx.use('memory');
      const at = ctx.now();
      const ops: Op[] = [];

      const hygieneOps = memory.typedConsolidationHygiene(at);
      mergeOps(ops, hygieneOps);

      const consolidated = memory.consolidateTyped(at);
      mergeOps(ops, consolidated.ops);

      return {
        ops,
        data: {
          deduplicated: consolidated.deduplicated,
          expired: consolidated.expired,
        },
      };
    },
  };
}
