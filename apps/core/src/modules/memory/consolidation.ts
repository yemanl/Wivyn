import { setImmediate } from 'node:timers/promises';
import type { MindValue, Op, ChangesetRecord, TurnRef } from '../../runtime/mind.js';
import { reflectionPositions } from '../../runtime/mind-episodes.js';
import { hasRowSecrets, sanitizeRowSecrets } from './secrets.js';
import { memoryOp, memoryTables, type MemoryStore } from './store.js';
export const archiveLimits = Object.freeze({ nightly: 128, page: 64 });
export function consolidation(store: MemoryStore) {
  function replay(since: number, now: number) {
    const ids = store.db
      .prepare(
        "SELECT n.id FROM nodes n WHERE n.kind='episode' AND n.status='active' AND n.created_at>? AND n.created_at<=? AND EXISTS(SELECT 1 FROM evidence e WHERE e.node_id=n.id) ORDER BY n.salience DESC,n.created_at DESC,n.id LIMIT 40",
      )
      .all(since, now)
      .map(row => String(row.id));
    const neighbors = new Set<string>();
    for (const id of ids)
      for (const row of store.db
        .prepare(
          'SELECT CASE WHEN src=? THEN dst ELSE src END AS id FROM edges WHERE src=? OR dst=? ORDER BY weight DESC,src,dst LIMIT 8',
        )
        .all(id, id, id))
        neighbors.add(String(row.id));
    return {
      episodes: store.nodes(ids),
      neighbors: store
        .nodes([...neighbors].filter(id => !ids.includes(id)))
        .map(node =>
          node.source === 'reflected'
            ? { id: node.id, kind: node.kind, source: node.source, generation: node.generation }
            : node,
        ),
    };
  }
  async function archive(now: number, signal?: AbortSignal): Promise<readonly Op[]> {
    const cutoff = now - 90 * 86400000,
      ops: Op[] = [];
    let hasLegacyRefsTable = false;
    try {
      hasLegacyRefsTable = Boolean(
        store.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_legacy_refs'")
          .get(),
      );
    } catch {
      hasLegacyRefsTable = false;
    }
    const migratedExclusion = hasLegacyRefsTable
      ? [
          " AND NOT EXISTS (SELECT 1 FROM memory_legacy_refs r WHERE r.legacy_ref = ('node:' || nodes.id) AND r.suppressed = 0)",
          " AND NOT EXISTS (SELECT 1 FROM memory_facts f WHERE f.legacy_ref = ('node:' || nodes.id) AND f.status = 'active')",
        ].join('')
      : '';
    const first = store.db.prepare(
      `SELECT * FROM nodes WHERE status='active' AND created_at<?${migratedExclusion} ORDER BY created_at,id LIMIT ?`,
    );
    const next = store.db.prepare(
      `SELECT * FROM nodes WHERE status='active' AND created_at<?${migratedExclusion} AND (created_at,id)>(?,?) ORDER BY created_at,id LIMIT ?`,
    );
    let cursor: { at: number; id: string } | undefined;
    while (true) {
      signal?.throwIfAborted();
      const rows = cursor
        ? next.all(cutoff, cursor.at, cursor.id, archiveLimits.page)
        : first.all(cutoff, archiveLimits.page);
      for (const row of rows) {
        const accesses = JSON.parse(String(row.recent_access)) as number[];
        const activation = Math.log(
          0.5 + accesses.reduce((sum, at) => sum + (1 + Math.max(0, now - at) / 86400000) ** -0.4, 0),
        );
        if (activation < Math.log(0.6)) {
          if (row.kind === 'episode' && hasRowSecrets(row, memoryTables.nodes.keys)) {
            continue;
          }
          ops.push(
            memoryOp(
              'nodes',
              sanitizeRowSecrets({ ...row, status: 'archived' }, memoryTables.nodes.keys) as MindValue,
              sanitizeRowSecrets(row, memoryTables.nodes.keys) as MindValue,
            ),
          );
        }
        if (ops.length === archiveLimits.nightly) break;
      }
      if (ops.length === archiveLimits.nightly || rows.length < archiveLimits.page) break;
      const last = rows.at(-1)!;
      cursor = { at: Number(last.created_at), id: String(last.id) };
      // Hot records consume scan pages, not the nightly archival allowance.
      await setImmediate();
    }
    signal?.throwIfAborted();
    return ops;
  }
  function revertEffects(record: ChangesetRecord, now: number): readonly Op[] {
    if (record.origin !== 'sleep') return [];
    return record.ops
      .filter(
        op =>
          op.module === 'memory' &&
          op.op === 'nodes' &&
          op.before === null &&
          op.after !== null &&
          (op.after as Record<string, MindValue>).source === 'reflected',
      )
      .map(op => {
        const turns = record.ops
          .filter(
            candidate =>
              candidate.module === 'memory' &&
              candidate.op === 'evidence' &&
              candidate.after !== null &&
              (candidate.after as Record<string, MindValue>).node_id ===
                (op.after as Record<string, MindValue>).id,
          )
          .map(candidate => {
            const row = candidate.after as Record<string, MindValue>;
            return { conversationId: String(row.conversation_id), requestId: String(row.request_id) };
          });
        return memoryOp('tombstones', {
          id: `reflection-${record.id}-${JSON.parse(op.id)[0]}`,
          scope: 'reflection',
          spans: reflectionPositions(turns),
          created_at: now,
        });
      });
  }
  return {
    replay,
    archive,
    revertEffects,
    remember(turns: readonly TurnRef[]) {
      const turnsJson = JSON.stringify(turns);
      const nodeOps = store.db
        .prepare(
          "SELECT DISTINCT n.* FROM nodes n JOIN evidence e ON e.node_id=n.id JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
        )
        .all(turnsJson)
        .flatMap(row =>
          (row.kind === 'episode' && row.rewound === 1) ||
          (row.kind === 'episode' && hasRowSecrets(row, memoryTables.nodes.keys))
            ? []
            : [
                memoryOp(
                  'nodes',
                  sanitizeRowSecrets(
                    {
                      ...row,
                      ...(row.kind === 'episode'
                        ? { rewound: 1, salience: Number(row.salience) * 0.5 }
                        : { confidence: Number(row.confidence) * 0.7 }),
                    },
                    memoryTables.nodes.keys,
                  ) as MindValue,
                  sanitizeRowSecrets(row, memoryTables.nodes.keys) as MindValue,
                ),
              ],
        );
      const typedOps = turns.length
        ? store.db
            .prepare(
              `SELECT DISTINCT f.* FROM memory_facts f
               JOIN memory_fact_evidence e ON e.fact_id=f.id
               JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId')
                 AND e.request_id=json_extract(t.value,'$.requestId')
               WHERE f.status='active'
                 AND NOT EXISTS (
                   SELECT 1 FROM memory_fact_evidence e2
                   WHERE e2.fact_id=f.id
                     AND NOT EXISTS (
                       SELECT 1 FROM json_each(?) t2
                       WHERE e2.conversation_id=json_extract(t2.value,'$.conversationId')
                         AND e2.request_id=json_extract(t2.value,'$.requestId')
                     )
                 )`,
            )
            .all(turnsJson, turnsJson)
            .map(row =>
              memoryOp(
                'memory_facts',
                sanitizeRowSecrets(
                  { ...row, confidence: Math.max(0, Math.min(1, Number(row.confidence) * 0.7)) },
                  memoryTables.memory_facts.keys,
                ) as MindValue,
                sanitizeRowSecrets(row, memoryTables.memory_facts.keys) as MindValue,
              ),
            )
        : [];
      return [...nodeOps, ...typedOps];
    },
    reviewBeliefs(reviewed: Readonly<Record<string, number>> = {}) {
      return store.db
        .prepare(
          "SELECT n.id,content FROM nodes n LEFT JOIN json_each(?) r ON r.key=n.id WHERE kind='belief' AND status='active' AND source IN ('inferred','reflected') ORDER BY coalesce(r.value,-1),n.id LIMIT 24",
        )
        .all(JSON.stringify(reviewed))
        .map(row => ({
          id: String(row.id),
          statement: String(row.content),
          support: store.db
            .prepare(
              "SELECT DISTINCT episode.node_id AS id FROM evidence source JOIN evidence episode ON source.conversation_id=episode.conversation_id AND source.request_id=episode.request_id JOIN nodes n ON n.id=episode.node_id WHERE source.node_id=? AND n.kind='episode'",
            )
            .all(String(row.id))
            .map(row => String(row.id)),
        }));
    },
    relatedEpisodes(statement: string, excluded: readonly string[], before: number, limit: number) {
      const ranked = [...store.lexical(statement, 64)]
        .map(([id, score], rank) => ({ id, score, rank }))
        .filter(row => !excluded.includes(row.id))
        .sort((a, b) => b.score - a.score || a.rank - b.rank || a.id.localeCompare(b.id));
      return ranked
        .flatMap(({ id, score, rank }) => {
          const node = store.nodes([id])[0];
          return node &&
            node.kind === 'episode' &&
            node.status === 'active' &&
            node.createdAt <= before &&
            store.db.prepare('SELECT 1 FROM evidence WHERE node_id=? LIMIT 1').get(id)
            ? [{ node, score: score + 1 / (rank + 1) }]
            : [];
        })
        .slice(0, limit);
    },
    reappraise(ids: readonly string[], now: number) {
      return ids.flatMap(id => {
        const row = store.db.prepare("SELECT * FROM nodes WHERE id=? AND kind='episode'").get(id);
        if (!row || hasRowSecrets(row, memoryTables.nodes.keys)) return [];
        return [
          memoryOp(
            'nodes',
            sanitizeRowSecrets({ ...row, arousal: Number(row.arousal) * 0.9 }, memoryTables.nodes.keys) as MindValue,
            sanitizeRowSecrets(row, memoryTables.nodes.keys) as MindValue,
          ),
        ];
      });
    },
  };
}
