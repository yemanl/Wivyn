import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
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
export function sleepConsolidation(ctx: ModuleContext): SleepPhase {
  return {
    phase: 1,
    async plan({ since, now, signal, modelNeeded }) {
      if (!ctx.has('memory')) return { ops: [], data: { replayed: [] } };
      const memory = ctx.use('memory');
      if (modelNeeded === false) return { ops: await memory.archive(now, signal), data: { replayed: [] } };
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
      if (!episodes.length && modelNeeded !== true)
        return { ops: await memory.archive(now, signal), data: { replayed: [] } };
      const result = await completeMind(ctx, {
        slot: 'mind',
        system: promptConstants.consolidation!,
        input: serialize(),
        timeoutMs: MIND_TIMEOUT_MS,
        signal,
      });
      if (typeof result !== 'string')
        return {
          ops: await memory.archive(ctx.now(), signal),
          rejected: [result],
          data: { replayed: ids, related: related.map(row => row.node.id) },
        };
      signal.throwIfAborted();
      let output: unknown;
      try {
        output = JSON.parse(result);
      } catch {
        output = null;
      }
      const items = (output as { reflections?: unknown })?.reflections;
      const ops: Op[] = [],
        rejected: Rejection[] = [];
      if (!Array.isArray(items))
        rejected.push({
          op: {
            module: 'memory',
            op: 'reflection',
            id: 'output',
            before: null,
            after: JSON.stringify(output),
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
              after: JSON.stringify(item),
            },
            reason: 'reflection_limit_or_duplicate_target',
          });
          continue;
        }
        const prepared = memory.reflect(item, [...ids, ...related.map(row => row.node.id)], ctx.now());
        rejected.push(...prepared.rejected);
        if (!prepared.rejected.length) {
          ops.push(...prepared.ops);
          if (target) targets.add(target);
        }
      }
      for (const op of await memory.archive(ctx.now(), signal))
        if (!ops.some(prior => prior.module === op.module && prior.op === op.op && prior.id === op.id))
          ops.push(op);
      return { ops, rejected, data: { replayed: ids, related: related.map(row => row.node.id) } };
    },
  };
}
