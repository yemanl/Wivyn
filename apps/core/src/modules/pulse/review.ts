import type { DatabaseSync } from 'node:sqlite';
import { safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { MindValue } from '../../runtime/mind.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { ReviewCandidate } from '../self/review.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { sleepInputTokenLimit } from './consolidation.js';
import { modelInput } from './model-input.js';
import { promptConstants } from './prompts.js';
import type { SleepPhase } from './sleep.js';

export const MIN_REVIEW_CANDIDATES = 5;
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
  return missing.filter(id => dispositions.has(id));
}

export function sleepReview(ctx: ModuleContext, db: () => DatabaseSync): SleepPhase {
  return {
    phase: 2,
    async plan({ now, signal, modelNeeded }) {
      if (!ctx.has('self')) return { ops: [] };
      const maintenance = () =>
        ctx.use('self').reviewPlan({}, { now: ctx.now(), candidates: [], episodes: [] });
      if (modelNeeded === false) return maintenance();
      const times = Object.fromEntries(
        db()
          .prepare('SELECT id,at FROM candidate_reviews')
          .all()
          .map(row => [String(row.id), Number(row.at)]),
      );
      const self = ctx.use('self');
      const state = self.reviewState(times);
      const pending = new Set(pendingReviewCandidates(ctx, db()));
      const existing: ReviewCandidate[] = state.dispositions
        .map(row => ({
          id: String(row.id),
          statement: String(row.statement),
          support: JSON.parse(String(row.support)) as string[],
          related: [],
        }))
        .sort((a, b) => (times[a.id] ?? -1) - (times[b.id] ?? -1) || a.id.localeCompare(b.id));
      const unique = existing
        .sort((a, b) => Number(pending.has(b.id)) - Number(pending.has(a.id)))
        .slice(0, 24);
      const input = {
        candidates: unique,
        episodes: [] as readonly never[],
        state: {
          dispositions: [...state.dispositions],
          autobiography: [...state.autobiography],
          relationshipEvents: [...state.relationshipEvents],
          relationship: state.relationship,
        },
      };
      const typedContext = ctx.has('memory')
        ? ctx.use('memory').typedContextForReview()
        : { userProfile: [], behavior: [] };
      const hasTypedContext = typedContext.userProfile.length > 0 || typedContext.behavior.length > 0;
      const serialize = () =>
        modelInput(
          {
            ...input,
            ...(hasTypedContext ? { typedMemoryContext: typedContext } : {}),
            summaryBasisEpisodes: [],
          },
          now,
        );
      const trimmed = {
        candidates: 0,
        stateRows: 0,
      };
      const tokenLimit = sleepInputTokenLimit(ctx);
      let serialized = serialize();
      let estimatedTokens = estimateTokens(promptConstants.review! + serialized);
      while (estimatedTokens > tokenLimit) {
        if (input.candidates.length > MIN_REVIEW_CANDIDATES) {
          input.candidates.pop();
          trimmed.candidates++;
        } else if (input.state.autobiography.length > 0) {
          input.state.autobiography.pop();
          trimmed.stateRows++;
        } else if (input.state.relationshipEvents.length > 0) {
          input.state.relationshipEvents.pop();
          trimmed.stateRows++;
        } else if (input.state.dispositions.length > 0) {
          input.state.dispositions.pop();
          trimmed.stateRows++;
        } else if (input.candidates.length > 1) {
          input.candidates.pop();
          trimmed.candidates++;
        } else break;
        serialized = serialize();
        estimatedTokens = estimateTokens(promptConstants.review! + serialized);
      }
      const budgetData = {
        budget: tokenLimit,
        estimatedTokens,
        candidates: input.candidates.length,
        episodes: 0,
        trimmed,
      };
      if (
        !state.needsRebuild &&
        !input.candidates.length &&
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
      const planned = self.reviewPlan(raw, {
        now: ctx.now(),
        candidates: input.candidates,
        episodes: [],
      });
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
