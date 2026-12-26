import { memoryViews, reviseMemory } from './views.js';
import { consolidation } from './consolidation.js';
import { memoryEmbeddings, cosine } from './embeddings.js';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { memory as contract, serve } from '@wivyn/protocol';
import { lazyMindParticipant } from '../../runtime/mind-rows.js';
import { defineModule, defineTool, type ModuleTool, Type } from '../../runtime/module.js';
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
        query: Type.String({ minLength: 1, maxLength: 2000 }),
        kinds: Type.Optional(
          Type.Array(
            Type.Union([
              Type.Literal('episode'),
              Type.Literal('concept'),
              Type.Literal('belief'),
              Type.Literal('procedure'),
            ]),
            { maxItems: 4 },
          ),
        ),
        scope: Type.Optional(Type.String({ maxLength: 4096 })),
      }),
      async execute({ query, kinds, scope }, api, context) {
        const conversations = ctx.use('conversations');
        const child =
          (await conversations.idOf(api.conversationId)) !== (await conversations.rootOf(api.conversationId));
        if (child)
          kinds = (kinds ?? ['concept', 'procedure']).filter(
            kind => kind === 'concept' || kind === 'procedure',
          );
        const recalled = await recallNodes(
          { text: query, ...(kinds ? { kinds } : {}), ...(scope ? { scope } : {}) },
          context.abortSignal,
        );
        return { output: [{ type: 'text', text: JSON.stringify(recalled.map(({ node }) => node)) }] };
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
      propose: (input, context) => encoding.propose(input, context),
      blocked: turns => encoding.blocked(turns),
      activate: cue => activation.activate(cue),
      recall: recallNodes,
      used: input => activation.used(input),
      nodes: ids => mind.nodes(ids),
      unconsolidated: (now, since) => mind.unconsolidated(now, since),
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
