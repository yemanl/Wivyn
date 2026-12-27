import type { DatabaseSync } from 'node:sqlite';
import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { Op, Rejection } from '../../runtime/mind.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
export const CONSOLIDATION_SCHEMA = 'ALTER TABLE changesets ADD COLUMN sleep_data TEXT;';
export const SLEEP_INPUT_TOKEN_LIMIT = 64000;
export const SLEEP_MIN_INPUT_TOKEN_LIMIT = 16000;
export const SLEEP_MAX_INPUT_TOKEN_LIMIT = 128000;
export const RELATED_EPISODE_LIMIT = 24;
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

export type TypedLegacyReviewCursorState = {
  confidence: number;
  createdAt: number;
  id: string;
  sweepMaxCreatedAt?: number;
  arrivalWatermark?: number;
  arrivalCursor?: {
    confidence: number;
    createdAt: number;
    id: string;
    maxCreatedAt: number;
  } | null;
};

export type TypedSleepCursorState = {
  deferredPaths: string[];
  recentlyProcessedPaths: string[];
  recentlyProcessedLegacyIds: string[];
  legacyCursor: TypedLegacyReviewCursorState | null;
  factCursors: Record<string, { validFrom: number; id: string }>;
};

export function loadPreviousTypedSleepState(database?: () => DatabaseSync): TypedSleepCursorState {
  if (!database) return { deferredPaths: [], recentlyProcessedPaths: [], recentlyProcessedLegacyIds: [], legacyCursor: null, factCursors: {} };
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
    if (!row?.sleep_data) return { deferredPaths: [], recentlyProcessedPaths: [], recentlyProcessedLegacyIds: [], legacyCursor: null, factCursors: {} };
    const parsed = JSON.parse(String(row.sleep_data)) as {
      typedDeferredPaths?: unknown;
      typedConsolidatedPaths?: unknown;
      typedReviewedLegacyNodeIds?: unknown;
      typedLegacyCursor?: unknown;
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
      recentlyProcessedPaths: Array.isArray(parsed.typedConsolidatedPaths)
        ? parsed.typedConsolidatedPaths.filter((x): x is string => typeof x === 'string')
        : [],
      recentlyProcessedLegacyIds: Array.isArray(parsed.typedReviewedLegacyNodeIds)
        ? parsed.typedReviewedLegacyNodeIds.filter((x): x is string => typeof x === 'string')
        : [],
      legacyCursor:
        parsed.typedLegacyCursor &&
        typeof parsed.typedLegacyCursor === 'object' &&
        !Array.isArray(parsed.typedLegacyCursor) &&
        typeof (parsed.typedLegacyCursor as { confidence?: unknown }).confidence === 'number' &&
        typeof (parsed.typedLegacyCursor as { createdAt?: unknown }).createdAt === 'number' &&
        typeof (parsed.typedLegacyCursor as { id?: unknown }).id === 'string'
          ? {
              confidence: (parsed.typedLegacyCursor as { confidence: number }).confidence,
              createdAt: (parsed.typedLegacyCursor as { createdAt: number }).createdAt,
              id: (parsed.typedLegacyCursor as { id: string }).id,
              ...(typeof (parsed.typedLegacyCursor as { sweepMaxCreatedAt?: unknown }).sweepMaxCreatedAt === 'number'
                ? { sweepMaxCreatedAt: (parsed.typedLegacyCursor as { sweepMaxCreatedAt: number }).sweepMaxCreatedAt }
                : {}),
              ...(typeof (parsed.typedLegacyCursor as { arrivalWatermark?: unknown }).arrivalWatermark === 'number'
                ? { arrivalWatermark: (parsed.typedLegacyCursor as { arrivalWatermark: number }).arrivalWatermark }
                : {}),
              ...((() => {
                const ac = (parsed.typedLegacyCursor as { arrivalCursor?: unknown }).arrivalCursor;
                if (
                  ac &&
                  typeof ac === 'object' &&
                  !Array.isArray(ac) &&
                  typeof (ac as { confidence?: unknown }).confidence === 'number' &&
                  typeof (ac as { createdAt?: unknown }).createdAt === 'number' &&
                  typeof (ac as { id?: unknown }).id === 'string' &&
                  typeof (ac as { maxCreatedAt?: unknown }).maxCreatedAt === 'number'
                ) {
                  return {
                    arrivalCursor: {
                      confidence: (ac as { confidence: number }).confidence,
                      createdAt: (ac as { createdAt: number }).createdAt,
                      id: (ac as { id: string }).id,
                      maxCreatedAt: (ac as { maxCreatedAt: number }).maxCreatedAt,
                    },
                  };
                }
                return {};
              })()),
            }
          : null,
      factCursors,
    };
  } catch {
    return { deferredPaths: [], recentlyProcessedPaths: [], recentlyProcessedLegacyIds: [], legacyCursor: null, factCursors: {} };
  }
}

export function sleepConsolidation(ctx: ModuleContext, database?: () => DatabaseSync): SleepPhase {
  return {
    phase: 1,
    async plan({ since, now, signal, modelNeeded }) {
      if (!ctx.has('memory')) return { ops: [], data: { replayed: [] } };
      const memory = ctx.use('memory');
      const hygieneOps = memory.typedConsolidationHygiene(now);
      const prevTypedState = loadPreviousTypedSleepState(database);

      if (modelNeeded === false) {
        const ops: Op[] = [...hygieneOps];
        mergeOps(ops, await memory.archive(now, signal));
        // Preserve pending deferred paths and fact cursors across model-free nights (#22).
        return {
          ops,
          data: {
            replayed: [],
            ...(prevTypedState.recentlyProcessedPaths.length
              ? { typedConsolidatedPaths: prevTypedState.recentlyProcessedPaths }
              : {}),
            ...(prevTypedState.deferredPaths.length
              ? { typedDeferredPaths: prevTypedState.deferredPaths }
              : {}),
            ...(prevTypedState.recentlyProcessedLegacyIds.length
              ? { typedReviewedLegacyNodeIds: prevTypedState.recentlyProcessedLegacyIds }
              : {}),
            ...(prevTypedState.legacyCursor ? { typedLegacyCursor: prevTypedState.legacyCursor } : {}),
            ...(Object.keys(prevTypedState.factCursors).length
              ? { typedFactCursors: prevTypedState.factCursors }
              : {}),
          },
        };
      }

      const input = memory.replay(since, now);
      const episodes = [...input.episodes],
        neighbors = [...input.neighbors];
      const related = [
        ...new Map(
          episodes
            .flatMap(episode =>
              memory.relatedEpisodes(
                episode.content,
                episodes.map(node => node.id),
                since,
                4,
              ),
            )
            .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
            .map(row => [row.node.id, row]),
        ).values(),
      ].slice(0, RELATED_EPISODE_LIMIT);
      const quotes = memory.evidenceQuotes([
        ...episodes.map(node => node.id),
        ...related.map(row => row.node.id),
      ]);
      const withQuotes = (node: (typeof episodes)[number]) => ({ ...node, quotes: quotes[node.id] ?? [] });
      const serialize = () =>
        modelInput(
          {
            episodes: episodes.map(withQuotes),
            neighbors,
            relatedEpisodes: related.map(row => withQuotes(row.node)),
          },
          now,
        );
      const tokenLimit = sleepInputTokenLimit(ctx);
      while (estimateTokens(promptConstants.consolidation! + serialize()) > tokenLimit - 1000) {
        if (related.length) related.pop();
        else if (neighbors.length) neighbors.pop();
        else if (episodes.length) episodes.pop();
        else throw new Error('sleep_prompt_exceeds_budget');
      }
      const ids = episodes.map(node => node.id);

      const ops: Op[] = [...hygieneOps];
      const rejected: Rejection[] = [];

      const typedCandidates = memory.selectTypedConsolidationCandidates(since, now, {
        priorityPaths: prevTypedState.deferredPaths,
        recentlyProcessedPaths: prevTypedState.recentlyProcessedPaths,
        recentlyProcessedLegacyIds: prevTypedState.recentlyProcessedLegacyIds,
        legacyCursor: prevTypedState.legacyCursor,
        factCursors: prevTypedState.factCursors,
      });
      if (
        episodes.length ||
        (modelNeeded === true && typedCandidates.records.length === 0 && typedCandidates.legacyNodes.length === 0)
      ) {
        const result = await completeMind(ctx, {
          slot: 'mind',
          system: promptConstants.consolidation!,
          input: serialize(),
          timeoutMs: MIND_TIMEOUT_MS,
          signal,
        });
        if (typeof result !== 'string') {
          rejected.push(result);
        } else {
          signal.throwIfAborted();
          let output: unknown;
          try {
            output = JSON.parse(result);
          } catch {
            output = null;
          }
          const items = (output as { reflections?: unknown })?.reflections;
          if (!Array.isArray(items))
            rejected.push({
              op: {
                module: 'memory',
                op: 'reflection',
                id: 'output',
                before: null,
                after: safeRejectionDiagnostic(output),
              },
              reason: 'expected_reflections_array',
            });
          const targets = new Set<string>();
          for (const [index, item] of (Array.isArray(items) ? items : []).entries()) {
            const target = (item as { target?: string })?.target;
            if (index >= 8 || (target && targets.has(target))) {
              rejected.push({
                op: {
                  module: 'memory',
                  op: 'reflection',
                  id: String(index),
                  before: null,
                  after: safeRejectionDiagnostic(item),
                },
                reason: 'reflection_limit_or_duplicate_target',
              });
              continue;
            }
            const prepared = memory.reflect(item, [...ids, ...related.map(row => row.node.id)], ctx.now());
            rejected.push(...prepared.rejected);
            if (!prepared.rejected.length) {
              mergeOps(ops, prepared.ops);
              if (target) targets.add(target);
            }
          }
        }
      }

      // Model-assisted typed memory reflection pass with deterministic budget trimming & deferred progress (#21, #22, #25).
      const typedConsolidatedPaths: string[] = [];
      let typedDeferredPaths: string[] = [];
      let typedFactCursors: Record<string, { validFrom: number; id: string }> = {};
      const typedReviewedLegacyNodeIds: string[] = [...prevTypedState.recentlyProcessedLegacyIds];
      let typedLegacyCursor: TypedLegacyReviewCursorState | null = prevTypedState.legacyCursor;
      if (typedCandidates.records.length > 0 || typedCandidates.legacyNodes.length > 0) {
        signal.throwIfAborted();
        const promptTokens = estimateTokens(promptConstants.typedConsolidation!);
        const inputBudget = Math.max(512, tokenLimit - 1000 - promptTokens);
        const batch = memory.trimTypedCandidatesToBudget(
          typedCandidates,
          inputBudget,
          payload => modelInput(payload, now),
          prevTypedState.factCursors,
        );
        typedDeferredPaths = batch.deferredPaths;
        typedFactCursors = batch.factCursors;
        if (batch.records.length > 0 || batch.legacyNodes.length > 0) {
          const typedInput = modelInput(
            {
              typedRecords: batch.records.map(r => ({
                ...r,
                facts: r.facts.map(({ validFrom: _vf, ...rest }) => rest),
              })),
              legacyNodes: batch.legacyNodes.map(({ createdAt: _ca, ...rest }) => rest),
            },
            now,
          );
          const typedResult = await completeMind(ctx, {
            slot: 'mind',
            system: promptConstants.typedConsolidation!,
            input: typedInput,
            timeoutMs: MIND_TIMEOUT_MS,
            signal,
          });
          if (typeof typedResult !== 'string') {
            rejected.push(typedResult);
            // Model call failed: retain all records and previous cursors so they retry next cycle (#21, #22).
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
            const allowedLegacyIds = new Set(batch.legacyNodes.map(n => n.id));
            const planned = memory.planTypedSleepConsolidation(
              parsedOutput,
              allowedPaths,
              allowedLegacyIds,
              ctx.now(),
              ops,
            );
            rejected.push(...planned.rejected);
            const malformedOutput =
              parsedOutput === null || planned.rejected.some(r => r.reason === 'invalid_typed_sleep_output');
            if (malformedOutput) {
              // Malformed model JSON/schema output: defer batch and preserve prior cursors so facts are never skipped (#21).
              typedDeferredPaths = [...new Set([...batch.records.map(r => r.path), ...batch.deferredPaths])];
              typedFactCursors = { ...prevTypedState.factCursors };
            } else {
              mergeOps(ops, planned.ops);
              typedConsolidatedPaths.push(...batch.records.map(r => r.path));
              if (batch.legacyNodes.length > 0 || typedCandidates.nextLegacyCursor !== undefined) {
                // Advance keyset cursor (including post-watermark arrivalCursor) computed by candidate selection (#21).
                if (batch.legacyNodes.length === typedCandidates.legacyNodes.length && typedCandidates.nextLegacyCursor !== undefined) {
                  typedLegacyCursor = typedCandidates.nextLegacyCursor;
                } else if (batch.legacyNodes.length > 0) {
                  const currentWatermark = typedLegacyCursor?.sweepMaxCreatedAt ?? now;
                  const arrivalWatermark = typedLegacyCursor?.arrivalWatermark ?? currentWatermark;
                  const arrivalReviewed = typedLegacyCursor
                    ? batch.legacyNodes.filter(n => typeof n.createdAt === 'number' && n.createdAt > arrivalWatermark)
                    : [];
                  const sweepReviewed = typedLegacyCursor
                    ? batch.legacyNodes.filter(n => typeof n.createdAt !== 'number' || n.createdAt <= currentWatermark)
                    : batch.legacyNodes;
                  const lastArrival = arrivalReviewed.at(-1);
                  const lastSwept = sweepReviewed.at(-1);
                  typedLegacyCursor = {
                    confidence: lastSwept?.confidence ?? typedLegacyCursor?.confidence ?? 0,
                    createdAt: lastSwept?.createdAt ?? typedLegacyCursor?.createdAt ?? since,
                    id: lastSwept?.id ?? typedLegacyCursor?.id ?? '',
                    sweepMaxCreatedAt: currentWatermark,
                    arrivalWatermark,
                    arrivalCursor: lastArrival
                      ? {
                          confidence: lastArrival.confidence,
                          createdAt: lastArrival.createdAt ?? now,
                          id: lastArrival.id,
                          maxCreatedAt:
                            typedLegacyCursor?.arrivalCursor?.maxCreatedAt ??
                            Math.max(...arrivalReviewed.map(n => n.createdAt ?? now)),
                        }
                      : (typedLegacyCursor?.arrivalCursor ?? null),
                  };
                }
              }
            }
          }
        }
      }

      for (const op of await memory.archive(ctx.now(), signal))
        if (!ops.some(prior => prior.module === op.module && prior.op === op.op && prior.id === op.id))
          ops.push(op);
      return {
        ops,
        ...(rejected.length ? { rejected } : {}),
        data: {
          replayed: ids,
          related: related.map(row => row.node.id),
          ...(typedConsolidatedPaths.length ? { typedConsolidatedPaths } : {}),
          ...(typedDeferredPaths.length ? { typedDeferredPaths } : {}),
          ...(typedReviewedLegacyNodeIds.length ? { typedReviewedLegacyNodeIds } : {}),
          ...(typedLegacyCursor ? { typedLegacyCursor } : {}),
          ...(Object.keys(typedFactCursors).length ? { typedFactCursors } : {}),
        },
      };
    },
  };
}
