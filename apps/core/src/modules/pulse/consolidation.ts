import type { DatabaseSync } from 'node:sqlite';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { Op, Rejection } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { modelInput } from './model-input.js';
import { promptConstants } from './prompts.js';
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

export type TypedSleepCursorState = {
  deferredPaths: string[];
  factCursors: Record<string, { validFrom: number; id: string }>;
};

export function loadPreviousTypedSleepState(database?: () => DatabaseSync): TypedSleepCursorState {
  if (!database) return { deferredPaths: [], factCursors: {} };
  try {
    const db = database();
    const row = db
      .prepare(
        `SELECT c.sleep_data FROM changesets c
         JOIN sleeps s ON s.id = c.sleep_id
         WHERE c.sleep_phase = 1 AND s.state <> 'reverted' AND c.sleep_data IS NOT NULL
         ORDER BY c.seq DESC LIMIT 1`,
      )
      .get() as { sleep_data?: string } | undefined;
    if (!row?.sleep_data) return { deferredPaths: [], factCursors: {} };
    const parsed = JSON.parse(String(row.sleep_data)) as {
      typedDeferredPaths?: unknown;
      typedFactCursors?: unknown;
    };
    const factCursors: Record<string, { validFrom: number; id: string }> = {};
    if (
      parsed.typedFactCursors &&
      typeof parsed.typedFactCursors === 'object' &&
      !Array.isArray(parsed.typedFactCursors)
    ) {
      for (const [k, v] of Object.entries(parsed.typedFactCursors as Record<string, unknown>)) {
        if (
          v &&
          typeof v === 'object' &&
          typeof (v as { validFrom?: unknown }).validFrom === 'number' &&
          typeof (v as { id?: unknown }).id === 'string'
        ) {
          factCursors[k] = {
            validFrom: (v as { validFrom: number }).validFrom,
            id: (v as { id: string }).id,
          };
        }
      }
    }
    return {
      deferredPaths: Array.isArray(parsed.typedDeferredPaths)
        ? parsed.typedDeferredPaths.filter((x): x is string => typeof x === 'string')
        : [],
      factCursors,
    };
  } catch {
    return { deferredPaths: [], factCursors: {} };
  }
}

export function sleepConsolidation(ctx: ModuleContext, database?: () => DatabaseSync): SleepPhase {
  return {
    phase: 1,
    async plan({ since, now, signal, modelNeeded }) {
      if (!ctx.has('memory')) return { ops: [] };
      const memory = ctx.use('memory');
      const ops: Op[] = [];
      const rejected: Rejection[] = [];

      const hygieneOps = memory.typedConsolidationHygiene(ctx.now());
      mergeOps(ops, hygieneOps);

      const prevTypedState = loadPreviousTypedSleepState(database);
      const typedCandidates = memory.selectTypedConsolidationCandidates(since, now, {
        deferredPaths: prevTypedState.deferredPaths,
        factCursors: prevTypedState.factCursors,
      });

      const typedConsolidatedPaths: string[] = [];
      let typedDeferredPaths: string[] = [...prevTypedState.deferredPaths];
      let typedFactCursors: Record<string, { validFrom: number; id: string }> = { ...prevTypedState.factCursors };

      if (modelNeeded !== false && typedCandidates.records.length > 0) {
        const systemPrompt = promptConstants.typedConsolidation!;
        const tokenLimit = sleepInputTokenLimit(ctx);
        const promptOverhead = estimateTokens(systemPrompt);
        const typedBudget = Math.max(1024, tokenLimit - promptOverhead);

        const formatTypedInput = (batch: {
          typedRecords: readonly (typeof typedCandidates.records)[number][];
        }) => modelInput({ typedRecords: batch.typedRecords }, now);

        const batch = memory.trimTypedCandidatesToBudget(
          typedCandidates,
          typedBudget,
          formatTypedInput,
          prevTypedState.factCursors,
        );
        typedDeferredPaths = batch.deferredPaths;
        typedFactCursors = batch.factCursors;

        if (batch.records.length > 0) {
          const typedInput = formatTypedInput({
            typedRecords: batch.records.map(r => ({
              ...r,
              facts: r.facts.map(({ validFrom: _vf, ...rest }) => rest as (typeof r.facts)[number]),
            })),
          });
          const typedResult = await completeMind(ctx, {
            slot: 'mind',
            system: systemPrompt,
            input: typedInput,
            timeoutMs: MIND_TIMEOUT_MS,
            signal,
          });
          if (typeof typedResult !== 'string') {
            rejected.push(typedResult);
            typedDeferredPaths = [...new Set([...batch.records.map(r => r.path), ...batch.deferredPaths])];
            typedFactCursors = { ...prevTypedState.factCursors };
          } else {
            signal.throwIfAborted();
            let parsedOutput: unknown;
            try {
              parsedOutput = JSON.parse(typedResult);
            } catch {
              parsedOutput = null;
            }
            const allowedPaths = new Set(batch.records.map(r => r.path));
            const planned = memory.planTypedSleepConsolidation(parsedOutput, allowedPaths, ctx.now(), ops);
            rejected.push(...planned.rejected);
            const malformedOutput =
              parsedOutput === null || planned.rejected.some(r => r.reason === 'invalid_typed_sleep_output');
            if (malformedOutput) {
              typedDeferredPaths = [...new Set([...batch.records.map(r => r.path), ...batch.deferredPaths])];
              typedFactCursors = { ...prevTypedState.factCursors };
            } else {
              mergeOps(ops, planned.ops);
              typedConsolidatedPaths.push(...batch.records.map(r => r.path));
            }
          }
        }
      }

      return {
        ops,
        ...(rejected.length ? { rejected } : {}),
        data: {
          ...(typedConsolidatedPaths.length ? { typedConsolidatedPaths } : {}),
          ...(typedDeferredPaths.length ? { typedDeferredPaths } : {}),
          ...(Object.keys(typedFactCursors).length ? { typedFactCursors } : {}),
        },
      };
    },
  };
}
