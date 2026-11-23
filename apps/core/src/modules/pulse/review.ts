import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { DatabaseSync } from 'node:sqlite';
import type { MindValue } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { ReviewCandidate } from '../self/review.js';
import type { SleepPhase } from './sleep.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from './consolidation.js';
export const REVIEW_RELATED_EPISODE_LIMIT = 32;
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
      let includeQuotes = true;
      const serialize = () =>
        modelInput(
          {
            ...input,
            episodes: input.episodes.map(node =>
              includeQuotes ? { ...node, quotes: quotes[node.id] ?? [] } : node,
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
      while (estimateTokens(promptConstants.review! + serialize()) > SLEEP_INPUT_TOKEN_LIMIT - 1000) {
        const related = retrieved.pop();
        if (related) {
          for (const row of input.candidates) row.related = row.related.filter(id => id !== related.node.id);
        } else if (input.state.relationshipEvents.length) input.state.relationshipEvents.pop();
        else if (input.state.autobiography.length) input.state.autobiography.pop();
        else if (input.state.dispositions.length) input.state.dispositions.pop();
        else if (includeQuotes) includeQuotes = false;
        else if (input.candidates.length) input.candidates.pop();
        else if (input.episodes.length) input.episodes.pop();
        else throw new Error('review_prompt_exceeds_budget');
        // Dropped candidates and table rows must not leave their evidence consuming the remaining budget.
        pruneEpisodes();
      }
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
        input: serialize(),
        maxTokens: 6000,
        timeoutMs: MIND_TIMEOUT_MS,
        signal,
      });
      if (typeof result !== 'string') {
        const planned = maintenance();
        return { ops: planned.ops, rejected: [...planned.rejected, result] };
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
              op: { module: 'self', op: 'review', id: 'output', before: null, after: JSON.stringify(raw) },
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
                after: JSON.stringify(item),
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
      return { ops: planned.ops, rejected: planned.rejected };
    },
  };
}
