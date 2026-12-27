import { memoryViews, reviseMemory } from './views.js';
import { consolidation } from './consolidation.js';
import { memoryEmbeddings, cosine } from './embeddings.js';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { memory as contract, serve } from '@wivyn/protocol';
import { lazyMindParticipant } from '../../runtime/mind-rows.js';
import { defineModule, defineTool, section, type ModuleTool, Type } from '../../runtime/module.js';
import { collapseAndOrderTypedOps, createTypedBatchState, planTypedForget, planTypedWrite } from './typed.js';
import { compareFactsForDedup, extractCanonicalTokens, normalizeFact } from './typed-normalize.js';
import { planLegacyMigration, planStandingOrderSync } from './typed-migrate.js';
import { recallTyped, renderTypedMemoryPrompt } from './typed-recall.js';
import {
  planTypedSleepConsolidation,
  selectTypedConsolidationCandidates,
  trimTypedCandidatesToBudget,
  typedConsolidationHygiene,
} from './typed-sleep.js';
import { openSearchIndex, type SearchIndex } from './search.js';
import { activationEngine } from './activation.js';
import { openMemoryStore, type MemoryStore } from './store.js';
import { memoryEncoding } from './encoding.js';
import { forgetting } from './forgetting.js';
import type { MemoryApi } from './types.js';
import { promptConstants } from './prompts.js';

declare module '../../runtime/module.js' {
  interface ModuleApis {
    memory: MemoryApi;
  }
}
const lines = (items: readonly string[], none: string) => (items.length ? items.join('\n') : none);
export default defineModule(ctx => {
  let index: SearchIndex;
  let mind: MemoryStore;
  let activation: Awaited<ReturnType<typeof activationEngine>>;
  let embeddings: Awaited<ReturnType<typeof memoryEmbeddings>>;
  let encoding: ReturnType<typeof memoryEncoding>;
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
  async function recallNodes(query: Parameters<MemoryApi['recall']>[0], signal?: AbortSignal) {
    const local = await activation.recall(query, signal);
    if (!ctx.has('models')) return local;
    const model = ctx.use('models').embeddingModel();
    if (!model) return local;
    const vectors = await ctx
      .use('models')
      .embed([query.text], signal ?? new AbortController().signal)
      .catch(() => null);
    signal?.throwIfAborted();
    if (!vectors?.[0] || ctx.use('models').embeddingModel()?.fingerprint !== model.fingerprint) return local;
    const candidates = embeddings
      .cueVectors(model.fingerprint)
      .map(item => ({ id: item.nodeId, score: cosine(vectors[0]!, item.vector) }))
      .filter(item => item.score >= 0.75);
    const merged = new Map(local.map(item => [item.node.id, item]));
    for (const candidate of candidates) {
      const node = mind.nodes([candidate.id])[0];
      if (
        !node ||
        (query.kinds && !query.kinds.includes(node.kind)) ||
        (query.scope && node.scope !== query.scope) ||
        (query.after !== undefined && node.createdAt < query.after) ||
        (query.before !== undefined && node.createdAt > query.before)
      )
        continue;
      if (!merged.has(node.id)) merged.set(node.id, { node, score: candidate.score });
    }
    return [...merged.values()]
      .sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
      .slice(0, query.limit ?? 20);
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
        kinds: Type.Optional(
          Type.Array(
            Type.Unsafe<'episode' | 'concept' | 'belief' | 'procedure'>({
              type: 'string',
              enum: ['episode', 'concept', 'belief', 'procedure'],
            }),
            { maxItems: 4 },
          ),
        ),
        scope: Type.Optional(Type.String({ maxLength: 4096 })),
      }),
      async execute(input, api, context) {
        const { query, path, type, within, after, before, limit, includeHistorical, scope } = input;
        let kinds = input.kinds;
        const conversations = ctx.use('conversations');
        const child =
          (await conversations.idOf(api.conversationId)) !== (await conversations.rootOf(api.conversationId));
        const trimmedQuery = query?.trim();
        const trimmedPath = path?.trim();
        const hasTypedParams =
          path !== undefined ||
          type !== undefined ||
          within !== undefined ||
          after !== undefined ||
          before !== undefined ||
          includeHistorical !== undefined;
        const hasLegacyParams = kinds !== undefined || scope !== undefined;

        if (!trimmedQuery && !trimmedPath) {
          return {
            output: [{ type: 'text', text: JSON.stringify({ error: 'query_or_path_required', hits: [] }) }],
          };
        }

        // Legacy graph recall preserved verbatim when legacy kinds/scope are used without typed filters.
        if (hasLegacyParams && !hasTypedParams && trimmedQuery) {
          if (child) {
            kinds = (kinds ?? ['concept', 'procedure']).filter(
              kind => kind === 'concept' || kind === 'procedure',
            );
          }
          const recalled = await recallNodes(
            {
              text: trimmedQuery,
              ...(kinds ? { kinds } : {}),
              ...(scope ? { scope } : {}),
              ...(limit ? { limit } : {}),
            },
            context.abortSignal,
          );
          return { output: [{ type: 'text', text: JSON.stringify(recalled.map(({ node }) => node)) }] };
        }

        let typedResult: ReturnType<typeof recallTyped>;
        try {
          typedResult = recallTyped(
            mind,
            { query: trimmedQuery, path: trimmedPath, type, within, after, before, limit, includeHistorical },
            { isChild: child },
          );
        } catch (error) {
          const code = error instanceof Error ? error.message : 'invalid_recall_query';
          return {
            output: [{ type: 'text', text: JSON.stringify({ error: code, hits: [] }) }],
          };
        }

        if (hasTypedParams) {
          return { output: [{ type: 'text', text: JSON.stringify(typedResult) }] };
        }

        // General untyped query: return structured typed hits, optionally accompanied by unmigrated legacy nodes.
        const legacyKinds = child ? (['concept', 'procedure'] as const) : undefined;
        const legacyRecalled = query
          ? await recallNodes(
              {
                text: query,
                ...(legacyKinds ? { kinds: legacyKinds } : {}),
                ...(limit ? { limit } : {}),
              },
              context.abortSignal,
            )
          : [];
        const legacyNodes = legacyRecalled
          .map(({ node }) => node)
          .filter(node => {
            const ref = `node:${node.id}`;
            if (mind.db.prepare('SELECT 1 FROM memory_facts WHERE legacy_ref = ? LIMIT 1').get(ref)) {
              return false;
            }
            try {
              if (mind.db.prepare('SELECT 1 FROM memory_legacy_refs WHERE legacy_ref = ? LIMIT 1').get(ref)) {
                return false;
              }
            } catch {
              // Ignore if memory_legacy_refs absent in legacy synthetic DBs.
            }
            return true;
          });

        if (typedResult.hits.length === 0 && legacyNodes.length > 0) {
          return { output: [{ type: 'text', text: JSON.stringify(legacyNodes) }] };
        }
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                hits: typedResult.hits,
                ...(legacyNodes.length ? { nodes: legacyNodes } : {}),
              }),
            },
          ],
        };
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
    description:
      'Local mind graph and evidence barriers, explicit recall, and original-message session search for her own `session_search` tool.',
    sections: [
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
        onRewind: (turns, mode) => (mode === 'remember' ? consolidation(mind).remember(turns) : []),
        revertEffects: (record, now) => consolidation(mind).revertEffects(record, now),
      }),
    },
    methods: serve(
      contract,
      memoryViews(() => mind, ctx),
    ),
    api: {
      editPlan: (id, changes, now) => reviseMemory(mind, id, changes, now),
      reviewBeliefs: reviewed => consolidation(mind).reviewBeliefs(reviewed),
      relatedEpisodes: (statement, excluded, before, limit) =>
        consolidation(mind).relatedEpisodes(statement, excluded, before, limit),
      reappraise: (ids, now) => consolidation(mind).reappraise(ids, now),
      replay: (since, now) => consolidation(mind).replay(since, now),
      archive: (now, signal) => consolidation(mind).archive(now, signal),
      reflect: (raw, allowed, now) => encoding.reflect(raw, allowed, now),
      episodeBasis: ids => encoding.episodeBasis(ids),
      evidenceQuotes: ids => {
        const out: Record<string, { role: 'owner' | 'wivyn'; quote: string }[]> = {};
        for (const id of new Set(ids)) {
          const rows = mind.db
            .prepare(
              'SELECT role,quote FROM evidence WHERE node_id=? ORDER BY conversation_id,request_id,role,start',
            )
            .all(id);
          if (rows.length)
            out[id] = rows.map(row => ({ role: row.role as 'owner' | 'wivyn', quote: String(row.quote) }));
        }
        return out;
      },
      evidenceNodes: turns =>
        mind.db
          .prepare(
            "SELECT DISTINCT e.node_id FROM evidence e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
          )
          .all(JSON.stringify(turns))
          .map(row => String(row.node_id)),
      cues: () => embeddings.cues(),
      hasCueData: () => embeddings.hasCueData(),
      cueVectors: model => embeddings.cueVectors(model),
      writeCueVectors: (input, signal) => embeddings.writeCueVectors(input, signal),
      clearCueVectors: (model, limit) => embeddings.clearCueVectors(model, limit),
      clearCueEdges: limit => embeddings.clearCueEdges(limit),
      weaveBatches: input => embeddings.weaveBatches(input),
      search,
      invalidateSearchIndex,
      forgetting: (target, now) => forgetting(mind)(target, now),
      propose: (input, context, typedBatchState) => encoding.propose(input, context, typedBatchState),
      blocked: turns => encoding.blocked(turns),
      activate: cue => activation.activate(cue),
      recall: recallNodes,
      used: input => activation.used(input),
      nodes: ids => mind.nodes(ids),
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
              .prepare("SELECT id, fact, normalized_fact, tokens_json, fact_date FROM memory_facts WHERE record_path=? AND status='active' ORDER BY valid_from DESC, id ASC")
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
        return best ? { existingFactId: best.existingFactId, existingFact: best.existingFact, factDate: best.factDate } : undefined;
      },
      trimTypedCandidatesToBudget,
      planTypedWrite: (input, context, batchState) => planTypedWrite(mind, input, context, batchState),
      planTypedForget: (input, context) => planTypedForget(mind, input, context),
      recallTyped: (input, options) => recallTyped(mind, input, options),
      renderTypedMemoryPrompt: options => renderTypedMemoryPrompt(mind, options),
      planLegacyMigration: (standingOrders, now) => planLegacyMigration(mind, standingOrders, now),
      planStandingOrderSync: (event, now) => planStandingOrderSync(mind, event, now),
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
      typedConsolidationHygiene: now => typedConsolidationHygiene(mind, now),
      selectTypedConsolidationCandidates: (since, now, options) => selectTypedConsolidationCandidates(mind, since, now, options),
      planTypedSleepConsolidation: (raw, allowedRecordPaths, allowedLegacyNodeIds, now, priorOps) =>
        planTypedSleepConsolidation(mind, raw, allowedRecordPaths, allowedLegacyNodeIds, now, priorOps),
    } satisfies MemoryApi,
    async start() {
      await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
      mind = await openMemoryStore(ctx.directory, ctx.now);
      embeddings = await memoryEmbeddings(mind);
      encoding = memoryEncoding(mind);
      activation = await activationEngine(mind, undefined, ctx.now);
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
