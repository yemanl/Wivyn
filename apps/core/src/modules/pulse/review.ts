import { safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { DatabaseSync } from 'node:sqlite';
import type { MindValue } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { ReviewCandidate } from '../self/review.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { sleepInputTokenLimit } from './consolidation.js';
export const REVIEW_RELATED_EPISODE_LIMIT = 32;
export const MIN_REVIEW_CANDIDATES = 5;
export const REVIEW_QUOTE_SOFT_CAP = 400;
export const REVIEW_QUEUE_SCHEMA =
  'CREATE TABLE candidate_reviews(id TEXT PRIMARY KEY, at INTEGER NOT NULL);';
export const reviewTables = { candidate_reviews: { keys: ['id'], columns: ['id', 'at'] } };
export function pendingReviewCandidates(ctx: ModuleContext, db: DatabaseSync): string[] {
  const row = db
    .prepare('SELECT rejected FROM changesets WHERE sleep_phase=2 ORDER BY seq DESC LIMIT 1')
    .get();
  const missing = (JSON.parse(String(row?.rejected ?? '[]')) as { op: { id: string }; reason: string }[])
    .filter(item => item.reason === 'missing_candidate_verdict')
    .map(item => item.op.id);
  if (!missing.length) return [];
  const reviewed = Object.fromEntries(
    db
      .prepare('SELECT id,at FROM candidate_reviews')
      .all()
      .map(item => [String(item.id), Number(item.at)]),
  );
  const dispositions = new Set(
    ctx.has('self')
      ? ctx
          .use('self')
          .reviewState(reviewed)
          .dispositions.map(item => String(item.id))
      : [],
  );
  const nodes = ctx.has('memory') ? ctx.use('memory').nodes(missing) : [];
  return missing.filter(
    id =>
      dispositions.has(id) ||
      nodes.some(
        node =>
          node.id === id &&
          node.status === 'active' &&
          (node.kind === 'episode' ||
            (node.kind === 'belief' && ['inferred', 'reflected'].includes(node.source))),
      ),
  );
}
export function sleepReview(ctx: ModuleContext, db: () => DatabaseSync): SleepPhase {
  return {
    phase: 2,
    async plan({ since, now, signal, modelNeeded }) {
      if (!ctx.has('self')) return { ops: [] };
      const maintenance = () =>
        ctx.use('self').reviewPlan({}, { now: ctx.now(), candidates: [], episodes: [] });
      if (modelNeeded === false || !ctx.has('memory')) return maintenance();
      const times = Object.fromEntries(
        db()
          .prepare('SELECT id,at FROM candidate_reviews')
          .all()
          .map(row => [String(row.id), Number(row.at)]),
      );
      const self = ctx.use('self'),
        memory = ctx.use('memory'),
        state = self.reviewState(times),
        replay = memory.replay(since, now);
      const pending = new Set(pendingReviewCandidates(ctx, db()));
      const retry = memory
        .nodes([...pending])
        .filter(node => node.kind === 'episode' && memory.episodeBasis([node.id]).length > 0);
      const fresh: ReviewCandidate[] = [
        ...new Map([...retry, ...replay.episodes].map(node => [node.id, node])).values(),
      ].map(node => ({ id: node.id, statement: node.content, support: [node.id], related: [] }));
      const existing: ReviewCandidate[] = [
        ...state.dispositions.map(row => ({
          id: String(row.id),
          statement: String(row.statement),
          support: JSON.parse(String(row.support)) as string[],
          related: [],
        })),
        ...memory.reviewBeliefs(times).map(candidate => ({ ...candidate, related: [] })),
      ].sort((a, b) => (times[a.id] ?? -1) - (times[b.id] ?? -1) || a.id.localeCompare(b.id));
      const candidates: ReviewCandidate[] = [];
      for (let i = 0; i < Math.max(existing.length, fresh.length); i++) {
        if (existing[i]) candidates.push(existing[i]!);
        if (fresh[i]) candidates.push(fresh[i]!);
      }
      const unique = [...new Map(candidates.map(candidate => [candidate.id, candidate])).values()]
        .sort((a, b) => Number(pending.has(b.id)) - Number(pending.has(a.id)))
        .slice(0, 24);
      const retrieved = [
        ...new Map(
          unique
            .flatMap(candidate => memory.relatedEpisodes(candidate.statement, candidate.support, now, 8))
            .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
            .map(row => [row.node.id, row]),
        ).values(),
      ].slice(0, REVIEW_RELATED_EPISODE_LIMIT);
      const reviewed = unique.map(candidate => ({
        ...candidate,
        related: memory
          .relatedEpisodes(candidate.statement, candidate.support, now, 8)
          .filter(row => retrieved.some(kept => kept.node.id === row.node.id))
          .map(row => row.node.id),
      }));
      const episodes = memory.episodeBasis([
        ...new Set([
          ...replay.episodes.map(node => node.id),
          ...unique.flatMap(candidate => candidate.support),
          ...state.basisIds,
          ...retrieved.map(row => row.node.id),
        ]),
      ]);
      const input = {
        candidates: reviewed,
        episodes: [...memory.nodes(episodes.map(episode => episode.id))],
        state: {
          dispositions: state.dispositions,
          autobiography: state.autobiography,
          relationshipEvents: state.relationshipEvents,
          relationship: state.relationship,
        },
      };
      const quotes = memory.evidenceQuotes(input.episodes.map(node => node.id));
      const episodeQuotes = new Map(
        input.episodes.map(node => [node.id, (quotes[node.id] ?? []).map(item => ({ ...item }))]),
      );
      let quotesDropped = false;
      const typedContext = memory.typedContextForReview();
      const hasTypedContext = typedContext.userProfile.length > 0 || typedContext.behavior.length > 0;
      const serialize = () =>
        modelInput(
          {
            ...input,
            ...(hasTypedContext ? { typedMemoryContext: typedContext } : {}),
            episodes: input.episodes.map(node =>
              quotesDropped ? node : { ...node, quotes: episodeQuotes.get(node.id) ?? [] },
            ),
            summaryBasisEpisodes: input.episodes
              .filter(node => state.basisIds.includes(node.id))
              .map(node => node.id),
          },
          now,
        );
      function pruneEpisodes() {
        const needed = new Set([
          ...input.candidates.flatMap(row => [...row.support, ...row.related]),
          ...input.state.dispositions.flatMap(
            row => [...JSON.parse(String(row.support)), ...JSON.parse(String(row.counter))] as string[],
          ),
          ...input.state.autobiography.flatMap(row => JSON.parse(String(row.episodes)) as string[]),
          ...input.state.relationshipEvents.flatMap(row => JSON.parse(String(row.episode)) as string[]),
        ]);
        input.episodes = input.episodes.filter(node => needed.has(node.id));
      }
      const trimmed = {
        related: 0,
        candidates: 0,
        backgroundQuotes: 0,
        excessQuotes: 0,
        truncatedQuotes: 0,
        stateRows: 0,
        droppedQuotes: 0,
        episodes: 0,
      };
      let maxQuotesPerEpisode = 2;
      let quotesTruncated = false;
      const dropOneBackgroundQuote = () => {
        const support = new Set(input.candidates.flatMap(row => row.support));
        for (const node of input.episodes) {
          if (support.has(node.id)) continue;
          const list = episodeQuotes.get(node.id);
          if (list && list.length > 0) {
            episodeQuotes.set(node.id, []);
            trimmed.backgroundQuotes += list.length;
            return true;
          }
        }
        return false;
      };
      const trimExcessQuotes = () => {
        while (maxQuotesPerEpisode >= 1) {
          let removed = 0;
          for (const node of input.episodes) {
            const list = episodeQuotes.get(node.id);
            if (!list || list.length <= maxQuotesPerEpisode) continue;
            const owners = list.filter(item => item.role === 'owner');
            const others = list.filter(item => item.role !== 'owner');
            const kept = [...owners, ...others].slice(0, maxQuotesPerEpisode);
            removed += list.length - kept.length;
            episodeQuotes.set(node.id, kept);
          }
          maxQuotesPerEpisode--;
          if (removed > 0) {
            trimmed.excessQuotes += removed;
            return true;
          }
        }
        return false;
      };
      const truncateLongQuotes = () => {
        if (quotesTruncated) return false;
        quotesTruncated = true;
        let count = 0;
        for (const node of input.episodes) {
          const list = episodeQuotes.get(node.id);
          if (!list) continue;
          for (const item of list) {
            if (item.quote.length > REVIEW_QUOTE_SOFT_CAP) {
              item.quote = `${item.quote.slice(0, REVIEW_QUOTE_SOFT_CAP)}…`;
              count++;
            }
          }
        }
        if (count > 0) {
          trimmed.truncatedQuotes += count;
          return true;
        }
        return false;
      };
      const tokenLimit = sleepInputTokenLimit(ctx);
      let serialized = serialize();
      let estimatedTokens = estimateTokens(promptConstants.review! + serialized);
      while (estimatedTokens > tokenLimit - 1000) {
        const related = retrieved.pop();
        if (related) {
          for (const row of input.candidates) row.related = row.related.filter(id => id !== related.node.id);
          trimmed.related++;
        } else if (input.candidates.length > MIN_REVIEW_CANDIDATES) {
          input.candidates.pop();
          trimmed.candidates++;
        } else if (dropOneBackgroundQuote()) {
          // Background episode quotes trimmed before touching candidate evidence or self state.
        } else if (trimExcessQuotes()) {
          // Excess quotes per episode reduced progressively (2 -> 1), preferring owner quotes.
        } else if (truncateLongQuotes()) {
          // Oversized quotes truncated to REVIEW_QUOTE_SOFT_CAP rather than wiped out.
        } else if (input.state.relationshipEvents.length) {
          input.state.relationshipEvents.pop();
          trimmed.stateRows++;
        } else if (input.state.autobiography.length) {
          input.state.autobiography.pop();
          trimmed.stateRows++;
        } else if (input.state.dispositions.length) {
          input.state.dispositions.pop();
          trimmed.stateRows++;
        } else if (!quotesDropped) {
          for (const node of input.episodes) trimmed.droppedQuotes += episodeQuotes.get(node.id)?.length ?? 0;
          episodeQuotes.clear();
          quotesDropped = true;
        } else if (input.candidates.length) {
          input.candidates.pop();
          trimmed.candidates++;
        } else if (input.episodes.length) {
          input.episodes.pop();
          trimmed.episodes++;
        } else throw new Error('review_prompt_exceeds_budget');
        // Dropped candidates and table rows must not leave their evidence consuming the remaining budget.
        pruneEpisodes();
        serialized = serialize();
        estimatedTokens = estimateTokens(promptConstants.review! + serialized);
      }
      const budgetData = {
        budget: tokenLimit,
        estimatedTokens,
        candidates: input.candidates.length,
        episodes: input.episodes.length,
        trimmed,
      };
      if (
        !state.needsRebuild &&
        !input.candidates.length &&
        !input.episodes.length &&
        !input.state.dispositions.length &&
        !input.state.autobiography.length &&
        !input.state.relationshipEvents.length
      )
        return maintenance();
      const result = await completeMind(ctx, {
        slot: 'mind',
        system: promptConstants.review!,
        input: serialized,
        timeoutMs: MIND_TIMEOUT_MS,
        signal,
      });
      if (typeof result !== 'string') {
        const planned = maintenance();
        return { ops: planned.ops, rejected: [...planned.rejected, result], data: budgetData };
      }
      signal.throwIfAborted();
      let raw: unknown;
      try {
        raw = JSON.parse(result);
      } catch {
        raw = null;
      }
      if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw) ||
        !Array.isArray((raw as { verdicts?: unknown }).verdicts)
      ) {
        const planned = maintenance();
        return {
          ops: planned.ops,
          rejected: [
            ...planned.rejected,
            {
              op: { module: 'self', op: 'review', id: 'output', before: null, after: safeRejectionDiagnostic(raw) },
              reason: 'invalid_review_object',
            },
          ],
        };
      }
      const context = {
        now: ctx.now(),
        candidates: input.candidates,
        episodes: memory
          .episodeBasis(episodes.map(episode => episode.id))
          .filter(
            episode =>
              input.episodes.some(node => node.id === episode.id) || state.basisIds.includes(episode.id),
          ),
      };
      const planned = self.reviewPlan(raw, context);
      for (const candidate of input.candidates)
        if (!planned.verdicts.has(candidate.id))
          planned.rejected.push({
            op: {
              module: 'self',
              op: 'review',
              id: candidate.id,
              before: null,
              after: JSON.stringify({ candidate: candidate.id }),
            },
            reason: 'missing_candidate_verdict',
          });
      const beliefs = (raw as { beliefs?: unknown })?.beliefs;
      if (Array.isArray(beliefs))
        for (const [index, item] of beliefs.entries()) {
          const candidate = (item as { target?: string })?.target;
          if (
            index >= 8 ||
            !candidate ||
            !planned.verdicts.has(candidate) ||
            planned.verdicts.get(candidate) === 'drop'
          ) {
            planned.rejected.push({
              op: {
                module: 'memory',
                op: 'reflection',
                id: String(index),
                before: null,
                after: safeRejectionDiagnostic(item),
              },
              reason: 'counterexample_verdict_required',
            });
            continue;
          }
          const reflected = memory.reflect(
            item,
            input.episodes.map(node => node.id),
            ctx.now(),
          );
          planned.ops.push(...reflected.ops);
          planned.rejected.push(...reflected.rejected);
        }
      for (const id of planned.verdicts.keys())
        planned.ops.push({
          module: 'pulse',
          op: 'candidate_reviews',
          id: JSON.stringify([id]),
          before: (db().prepare('SELECT * FROM candidate_reviews WHERE id=?').get(id) ?? null) as MindValue,
          after: { id, at: ctx.now() },
        });
      return { ops: planned.ops, rejected: planned.rejected, data: budgetData };
    },
  };
}
