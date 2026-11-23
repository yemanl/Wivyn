import { randomUUID } from 'node:crypto';
import { memoryOp } from './store.js';
import type { MindValue } from '../../runtime/mind.js';
import { type memory, ModuleError, type NodeSummary, type NodeView } from '@wivyn/protocol';
import type { z } from 'zod';
import type { SQLInputValue } from 'node:sqlite';
import type { EdgeKind } from './types.js';
import type { MemoryStore } from './store.js';
import type { ModuleContext } from '../../runtime/module.js';
import { mindCursor, mindPosition } from '../../runtime/mind-cursor.js';
type Revise = z.input<typeof memory.methods.revise.input>;
export type MemoryActions = {
  revise(input: Revise): Promise<{ changesetId: string; nodeId: string }>;
  forget(id: string): Promise<{ changesetId: string }>;
};
declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'memory.actions': MemoryActions;
  }
}
export const MEMORY_VIEW_SCHEMA = `CREATE INDEX nodes_kind_id ON nodes(kind,id);CREATE INDEX nodes_scope_id ON nodes(scope,id);CREATE INDEX nodes_kind_scope_id ON nodes(kind,scope,id);CREATE INDEX edges_destination ON edges(dst,src,kind);`;
const summary = (row: Record<string, unknown>): NodeSummary => ({
  id: String(row.id),
  kind: row.kind as NodeSummary['kind'],
  title: String(row.title),
  whenToRecall: String(row.when_to_recall),
  scope: row.scope as string | null,
  status: row.status as NodeSummary['status'],
  source: row.source as NodeSummary['source'],
  rewound: !!row.rewound,
  createdAt: new Date(Number(row.created_at)).toISOString(),
});
export function memoryViews(store: () => MemoryStore, ctx: ModuleContext) {
  const actions = () => {
    const result = ctx.contributions('memory.actions').at(-1);
    if (!result) throw new ModuleError('runtime_unavailable');
    return result;
  };
  return {
    nodes: async (input: z.input<typeof memory.methods.nodes.input>) => {
      const { cursor, ...filter } = input,
        scope = ['nodes', filter],
        position = mindPosition(cursor, scope);
      if (
        position !== null &&
        (!Array.isArray(position) ||
          position.length !== 3 ||
          !Number.isInteger(position[0]) ||
          !Number.isInteger(position[1]) ||
          typeof position[2] !== 'string')
      )
        throw new ModuleError('invalid_cursor');
      // What she holds now comes first and the newest of it on top, the way the owner reads her memory.
      const rank = "CASE WHEN n.status='active' THEN 0 ELSE 1 END";
      const where: string[] = [],
        values: SQLInputValue[] = [];
      if (position) {
        where.push(`(${rank},-n.created_at,n.id)>(?,?,?)`);
        values.push(...(position as [number, number, string]));
      }
      if (input.kind) {
        where.push('n.kind=?');
        values.push(input.kind);
      }
      if (input.scope !== undefined) {
        where.push('n.scope=?');
        values.push(input.scope);
      }
      if (input.query) {
        const words = input.query.match(/[\p{L}\p{N}_]+/gu) ?? [];
        const lexical = words
          .filter(word => [...word].length >= 3)
          .map(word => `"${word.replaceAll('"', '""')}"`)
          .join(' OR ');
        const { bigrams } = await import('./lexical.js');
        const bi = bigrams(input.query)
          .split(' ')
          .filter(Boolean)
          .map(word => `"${word}"`)
          .join(' OR ');
        const searches: string[] = [];
        if (lexical) {
          searches.push('SELECT rowid FROM nodes_fts WHERE nodes_fts MATCH ?');
          values.push(lexical);
        }
        if (bi) {
          searches.push('SELECT rowid FROM nodes_bi WHERE nodes_bi MATCH ?');
          values.push(bi);
        }
        if (!searches.length) return { nodes: [], next: null };
        where.push(`n.rowid IN (${searches.join(' UNION ')})`);
      }
      const rows = store()
        .db.prepare(
          `SELECT n.*,${rank} AS rank FROM nodes n ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY rank,n.created_at DESC,n.id LIMIT 101`,
        )
        .all(...values);
      const last = rows[99];
      return {
        nodes: rows.slice(0, 100).map(summary),
        next:
          rows.length > 100
            ? mindCursor(scope, [Number(last!.rank), -Number(last!.created_at), String(last!.id)])
            : null,
      };
    },
    node: async ({ id, edgesCursor, evidenceCursor }: z.input<typeof memory.methods.node.input>) => {
      const db = store().db,
        row = db.prepare('SELECT * FROM nodes WHERE id=?').get(id);
      if (!row) throw new ModuleError('unknown_node');
      const edgePosition = mindPosition(edgesCursor, ['edges', id]);
      if (
        edgePosition !== null &&
        (!Array.isArray(edgePosition) ||
          edgePosition.length !== 3 ||
          edgePosition.some(item => typeof item !== 'string'))
      )
        throw new ModuleError('invalid_cursor');
      const [direction, other, kind] = (edgePosition ?? ['out', '', '']) as string[];
      if (direction !== 'out' && direction !== 'in') throw new ModuleError('invalid_cursor');
      const out =
        direction === 'out'
          ? db
              .prepare('SELECT * FROM edges WHERE src=? AND (dst,kind)>(?,?) ORDER BY dst,kind LIMIT 101')
              .all(id, other!, kind!)
          : [];
      const inward =
        out.length > 100
          ? []
          : db
              .prepare(
                `SELECT * FROM edges WHERE dst=? AND src<>? AND (src,kind)>(?,?) ORDER BY src,kind LIMIT ?`,
              )
              .all(
                id,
                id,
                direction === 'in' ? other! : '',
                direction === 'in' ? kind! : '',
                101 - out.length,
              );
      const edge = (row: Record<string, unknown>, direction: 'out' | 'in') => ({
        src: String(row.src),
        dst: String(row.dst),
        kind: row.kind as EdgeKind,
        direction,
      });
      const edges = [...out.map(row => edge(row, 'out')), ...inward.map(row => edge(row, 'in'))];
      const last = edges[99];
      const page = edges.slice(0, 100),
        far = (row: (typeof page)[number]) => (row.direction === 'out' ? row.dst : row.src);
      const others = new Map(
        db
          .prepare('SELECT n.* FROM nodes n JOIN json_each(?) j ON n.id=j.value')
          .all(JSON.stringify([...new Set(page.map(far))]))
          .map(row => [String(row.id), summary(row)]),
      );
      const evidencePosition = mindPosition(evidenceCursor, ['evidence', id]);
      if (
        evidencePosition !== null &&
        (!Array.isArray(evidencePosition) ||
          evidencePosition.length !== 4 ||
          evidencePosition.slice(0, 3).some(item => typeof item !== 'string') ||
          !Number.isInteger(evidencePosition[3]))
      )
        throw new ModuleError('invalid_cursor');
      const start = (evidencePosition ?? ['', '', '', -1]) as SQLInputValue[];
      const evidence = db
        .prepare(
          'SELECT * FROM evidence WHERE node_id=? AND (conversation_id,request_id,role,start)>(?,?,?,?) ORDER BY conversation_id,request_id,role,start LIMIT 101',
        )
        .all(id, ...start);
      const exists = new Set(await ctx.use('conversations').ids(undefined, { includeExploration: true }));
      const tail = evidence[99];
      return {
        node: {
          ...summary(row),
          content: String(row.content),
          supersededBy: row.superseded_by as string | null,
        } satisfies NodeView,
        // An edge whose far end is gone has nothing to name, so it is left out.
        edges: page.flatMap(row => {
          const other = others.get(far(row));
          return other ? [{ from: row.src, to: row.dst, kind: row.kind, other }] : [];
        }),
        evidence: evidence
          .slice(0, 100)
          .map(row => ({
            conversationId: String(row.conversation_id),
            requestId: String(row.request_id),
            role: row.role as 'owner' | 'wivyn',
            quote: String(row.quote),
            start: Number(row.start),
            end: Number(row.end),
            available: exists.has(String(row.conversation_id)),
          })),
        nextEdges:
          edges.length > 100
            ? mindCursor(
                ['edges', id],
                [last!.direction, last!.direction === 'out' ? last!.dst : last!.src, last!.kind],
              )
            : null,
        nextEvidence:
          evidence.length > 100
            ? mindCursor(['evidence', id], [tail!.conversation_id, tail!.request_id, tail!.role, tail!.start])
            : null,
      };
    },
    revise: (input: Revise) => actions().revise(input),
    forget: ({ id }: { id: string }) => actions().forget(id),
  };
}

export function reviseMemory(store: MemoryStore, id: string, changes: Omit<Revise, 'id'>, now: number) {
  const before = store.db.prepare('SELECT * FROM nodes WHERE id=?').get(id);
  if (!before) throw new Error('unknown_node');
  if (before.kind === 'episode') throw new Error('episode_immutable');
  if (before.status === 'superseded') throw new Error('inactive_node');
  const nodeId = randomUUID();
  const after = {
    ...before,
    id: nodeId,
    ...(changes.title !== undefined ? { title: changes.title } : {}),
    ...(changes.content !== undefined ? { content: changes.content } : {}),
    ...(changes.whenToRecall !== undefined ? { when_to_recall: changes.whenToRecall } : {}),
    status: 'active',
    superseded_by: null,
    created_at: now,
    valid_from: now,
    valid_until: null,
    expired_at: null,
    access_count: 0,
    recent_access: '[]',
  };
  const ops = [
    memoryOp('nodes', after as MindValue),
    ...store.db
      .prepare('SELECT * FROM evidence WHERE node_id=?')
      .all(id)
      .map(row => memoryOp('evidence', { ...row, node_id: nodeId } as MindValue)),
    ...store.db
      .prepare('SELECT * FROM triggers WHERE node_id=?')
      .all(id)
      .map(row => memoryOp('triggers', { ...row, node_id: nodeId } as MindValue)),
    memoryOp('edges', { src: nodeId, dst: id, kind: 'refines', weight: 0.5, updated_at: now }),
    memoryOp(
      'nodes',
      {
        ...before,
        status: 'superseded',
        superseded_by: nodeId,
        valid_until: now,
        expired_at: now,
      } as MindValue,
      before as MindValue,
    ),
  ];
  return { ops, nodeId };
}
