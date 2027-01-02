import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { memory as contract, serve } from '@wivyn/protocol';
import { lazyMindParticipant } from '../../runtime/mind-rows.js';
import { defineModule, defineTool, type ModuleTool, section, Type } from '../../runtime/module.js';
import { forgetting } from './forgetting.js';
import { promptConstants } from './prompts.js';
import { openSearchIndex, type SearchIndex } from './search.js';
import { type MemoryStore, openMemoryStore } from './store.js';
import { collapseAndOrderTypedOps, createTypedBatchState, planTypedForget, planTypedWrite } from './typed.js';
import { compareFactsForDedup, extractCanonicalTokens, normalizeFact } from './typed-normalize.js';
import type { SQLInputValue } from 'node:sqlite';
import type { TypedFactRow, TypedRecordRow } from './typed.js';
import {
  recallTyped,
  renderTypedMemoryPrompt,
  toTypedFactView,
  toTypedRecordView,
} from './typed-recall.js';
import { consolidateTyped } from './typed-sleep.js';
import type { MemoryApi } from './types.js';
import { memoryViews } from './views.js';

declare module '../../runtime/module.js' {
  interface ModuleApis {
    memory: MemoryApi;
  }
}

const lines = (items: readonly string[], none: string) => (items.length ? items.join('\n') : none);

export default defineModule(ctx => {
  let index: SearchIndex;
  let mind: MemoryStore;
  let queue = Promise.resolve();

  function search(
    query: string,
    { project, except, limit = 10 }: { project?: string; except?: string; limit?: number } = {},
  ) {
    const task = queue.then(async () => {
      await index.refresh(ctx.use('conversations'));
      return { sessions: index.searchSessions(query, limit, { project, except }) };
    });
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  function invalidateSearchIndex(conversationId?: string): Promise<void> {
    const task = queue.then(() => {
      index?.invalidate(conversationId);
    });
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  const recall: ModuleTool = {
    ...defineTool({
      name: 'memory_recall',
      description: promptConstants.recall!,
      replay: 'safe',
      parameters: Type.Object({
        query: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
        path: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        type: Type.Optional(
          Type.Unsafe<'world' | 'user_profile' | 'behavior' | 'workstream'>({
            type: 'string',
            enum: ['world', 'user_profile', 'behavior', 'workstream'],
          }),
        ),
        within: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        after: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        before: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        includeHistorical: Type.Optional(Type.Boolean()),
      }),
      async execute(input, api) {
        const { query, path, type, within, after, before, limit, includeHistorical } = input;
        const conversations = ctx.use('conversations');
        const child =
          (await conversations.idOf(api.conversationId)) !== (await conversations.rootOf(api.conversationId));
        const trimmedQuery = query?.trim();
        const trimmedPath = path?.trim();

        if (!trimmedQuery && !trimmedPath) {
          return {
            details: { error: 'query_or_path_required' },
            output: [{ type: 'text', text: JSON.stringify({ error: 'query_or_path_required', hits: [] }) }],
          };
        }

        try {
          const typedResult = recallTyped(
            mind,
            { query: trimmedQuery, path: trimmedPath, type, within, after, before, limit, includeHistorical },
            { isChild: child },
          );
          return { output: [{ type: 'text', text: JSON.stringify(typedResult) }] };
        } catch (error) {
          const code = error instanceof Error ? error.message : 'invalid_recall_query';
          return {
            details: { error: code },
            output: [{ type: 'text', text: JSON.stringify({ error: code, hits: [] }) }],
          };
        }
      },
    }),
    effect: 'none',
  };

  const sessionSearch: ModuleTool = {
    ...defineTool({
      name: 'session_search',
      description: promptConstants.sessionSearch!,
      replay: 'safe',
      parameters: Type.Object({
        query: Type.String({ minLength: 1, maxLength: 200 }),
        project: Type.Optional(Type.String({ maxLength: 4096 })),
      }),
      async execute({ query, project }, api) {
        const except = await ctx.use('conversations').rootOf(api.conversationId);
        const { sessions } = await search(query, {
          ...(project ? { project } : {}),
          ...(except ? { except } : {}),
        });
        return {
          output: [
            {
              type: 'text',
              text: lines(
                sessions.map(
                  hit =>
                    `${hit.title} · ${hit.at.slice(0, 16).replace('T', ' ')} · ${hit.role}${hit.project ? ` · ${hit.project}` : ''}\n  ${hit.snippet}`,
                ),
                'No conversation matches.',
              ),
            },
          ],
        };
      },
    }),
    effect: 'none',
  };

  return {
    name: 'memory',
    description: 'Searches past conversations and owns the durable typed memory store.',
    tailSections: [
      section('typed_memory', async input => {
        if (!mind) return undefined;
        let isChild = false;
        if (ctx.has('conversations') && input?.conversationId !== undefined) {
          const conversations = ctx.use('conversations');
          const [selfId, rootId] = await Promise.all([
            conversations.idOf(input.conversationId),
            conversations.rootOf(input.conversationId),
          ]);
          isChild = selfId !== undefined && rootId !== undefined && selfId !== rootId;
        }
        return renderTypedMemoryPrompt(mind, { isChild });
      }),
    ],
    tools: [recall, sessionSearch],
    contributes: {
      'pulse.participant': lazyMindParticipant('memory', () => mind.participant, {
        onRewind: (turns, mode) => mind.participant.onRewind!(turns, mode),
      }),
    },
    methods: serve(
      contract,
      memoryViews(
        () => mind,
        () => ctx.contributions('memory.actions')[0]!,
      ),
    ),
    api: {
      search,
      invalidateSearchIndex,
      forgetting: (target, now) => forgetting(mind)(target, now),
      blocked: turns => mind.blocked(turns),
      unconsolidated: (now, since) => mind.unconsolidated(now, since),
      createTypedBatchState,
      collapseAndOrderTypedOps,
      normalizeTypedFact: normalizeFact,
      findTypedConflictHint: (recordPath, factId, factText, normFact, historicalActiveFacts) => {
        const incomingTokens = extractCanonicalTokens(factText);
        const candidates =
          historicalActiveFacts ??
          (
            mind.db
              .prepare(
                "SELECT id, fact, normalized_fact, tokens_json, fact_date FROM memory_facts WHERE record_path=? AND status='active' ORDER BY valid_from DESC, id ASC",
              )
              .all(recordPath) as {
              id: string;
              fact: string;
              normalized_fact: string;
              tokens_json: string;
              fact_date: string;
            }[]
          ).map(r => {
            let tokens: string[];
            try {
              const parsed = JSON.parse(r.tokens_json);
              tokens = Array.isArray(parsed) ? parsed.map(String) : extractCanonicalTokens(r.fact);
            } catch {
              tokens = extractCanonicalTokens(r.fact);
            }
            return {
              id: r.id,
              fact: r.fact,
              normalizedFact: r.normalized_fact || normalizeFact(r.fact),
              tokens,
              factDate: r.fact_date,
            };
          });
        let best: { existingFactId: string; existingFact: string; factDate: string; overlap: number } | undefined;
        for (const h of candidates) {
          if (h.id === factId) continue;
          const cmp = compareFactsForDedup(
            { fact: h.fact, normalizedFact: h.normalizedFact, tokens: [...h.tokens] },
            { fact: factText, normalizedFact: normFact, tokens: incomingTokens },
          );
          if (cmp.kind === 'conflict' && (!best || cmp.stemOverlap > best.overlap)) {
            best = { existingFactId: h.id, existingFact: h.fact, factDate: h.factDate, overlap: cmp.stemOverlap };
          }
        }
        return best
          ? { existingFactId: best.existingFactId, existingFact: best.existingFact, factDate: best.factDate }
          : undefined;
      },
      planTypedWrite: (input, context, batchState) => planTypedWrite(mind, input, context, batchState),
      planTypedForget: (input, context) => planTypedForget(mind, input, context),
      recall: (input, options) => recallTyped(mind, input, options),
      renderTypedMemoryPrompt: options => renderTypedMemoryPrompt(mind, options),
      typedContextForReview: () => {
        const userProfile = (
          mind.db
            .prepare(
              "SELECT fact_date, fact FROM memory_facts WHERE type='user_profile' AND status='active' ORDER BY valid_from DESC, id ASC LIMIT 30",
            )
            .all() as { fact_date: string; fact: string }[]
        ).map(r => `[${r.fact_date}] ${r.fact}`);
        const behavior = (
          mind.db
            .prepare(
              "SELECT fact_date, fact FROM memory_facts WHERE type='behavior' AND status='active' ORDER BY valid_from DESC, id ASC LIMIT 30",
            )
            .all() as { fact_date: string; fact: string }[]
        ).map(r => `[${r.fact_date}] ${r.fact}`);
        return { userProfile, behavior };
      },
      consolidateTyped: now => consolidateTyped(mind, now),
      briefingKeys(ops) {
        const keys = new Set<string>();
        const priorNonOwner: string[] = [];
        const refinements: { predecessor: string; successor: string }[] = [];
        for (const op of ops) {
          if (op.module !== 'memory' || !op.after) continue;
          const row = op.after as Record<string, unknown>;
          if (op.op === 'memory_facts') {
            const key = 'fact:' + row.id;
            keys.add(key);
            const before = op.before as TypedFactRow | null;
            if (before && before.provenance_origin !== 'owner') priorNonOwner.push(key);
            if (row.superseded_by && row.superseded_by !== before?.superseded_by)
              refinements.push({ predecessor: key, successor: 'fact:' + row.superseded_by });
          }
          if (op.op === 'memory_fact_evidence') keys.add('fact:' + row.fact_id);
          if (op.op === 'memory_records') keys.add('workstream:' + row.path);
        }
        return { keys: [...keys], priorNonOwner, refinements };
      },
      listRecords: options => {
        const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
        const where: string[] = [];
        const params: SQLInputValue[] = [];
        if (options?.type) {
          where.push('r.type = ?');
          params.push(options.type);
        }
        if (options?.lifecycleStatuses && options.lifecycleStatuses.length > 0) {
          where.push(`r.lifecycle_status IN (${options.lifecycleStatuses.map(() => '?').join(', ')})`);
          params.push(...options.lifecycleStatuses);
        }
        if (options?.updatedAfterMs !== undefined) {
          if (options.afterPath !== undefined) {
            where.push('(r.updated_at > ? OR (r.updated_at = ? AND r.path > ?))');
            params.push(options.updatedAfterMs, options.updatedAfterMs, options.afterPath);
          } else {
            where.push('r.updated_at > ?');
            params.push(options.updatedAfterMs);
          }
        }
        const recordOrder = options?.order === 'asc' ? 'ASC' : 'DESC';
        params.push(limit);
        const rows = mind.db
          .prepare(
            `SELECT r.*, (SELECT count(*) FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active') AS active_count
             FROM memory_records r
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY r.updated_at ${recordOrder}, r.path ASC
             LIMIT ?`,
          )
          .all(...params) as (TypedRecordRow & { active_count: number })[];
        const contributors = mind.db.prepare(
          'SELECT id, provenance_origin AS provenanceOrigin FROM memory_facts WHERE record_path = ?',
        );
        return rows.map(row => ({
          ...toTypedRecordView(row, Number(row.active_count ?? 0)),
          contributors: contributors.all(row.path) as { id: string; provenanceOrigin: string }[],
        }));
      },
      listRecentFacts: options => {
        const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
        const where: string[] = [];
        const params: SQLInputValue[] = [];
        if (options?.types && options.types.length > 0) {
          where.push(`type IN (${options.types.map(() => '?').join(', ')})`);
          params.push(...options.types);
        }
        if (options?.statuses && options.statuses.length > 0) {
          where.push(`status IN (${options.statuses.map(() => '?').join(', ')})`);
          params.push(...options.statuses);
        }
        if (options?.updatedAfterMs !== undefined) {
          if (options.afterId !== undefined) {
            where.push('(updated_at > ? OR (updated_at = ? AND id > ?))');
            params.push(options.updatedAfterMs, options.updatedAfterMs, options.afterId);
          } else {
            where.push('updated_at > ?');
            params.push(options.updatedAfterMs);
          }
        }
        const factOrder = options?.order === 'asc' ? 'ASC' : 'DESC';
        params.push(limit);
        const rows = mind.db
          .prepare(
            `SELECT *, EXISTS (
               SELECT 1 FROM memory_fact_evidence e
               WHERE e.fact_id = memory_facts.id AND e.provenance_origin != 'owner'
             ) AS non_owner_evidence FROM memory_facts
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY updated_at ${factOrder}, id ASC
             LIMIT ?`,
          )
          .all(...params) as (TypedFactRow & { non_owner_evidence: number })[];
        return rows.map(row => ({
          hasNonOwnerEvidence: Boolean(row.non_owner_evidence),
          ...toTypedFactView(row),
          updatedAt: new Date(row.updated_at).toISOString(),
        }));
      },
    } satisfies MemoryApi,
    async start() {
      await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
      mind = await openMemoryStore(ctx.directory, ctx.now);
      index = await openSearchIndex(join(ctx.directory, 'index.sqlite'));
      mind.onChange(() => ctx.emit('changed', {}));
    },
    async stop() {
      await queue;
      index?.close();
      mind?.close();
    },
  };
});
