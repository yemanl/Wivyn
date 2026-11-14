import { randomUUID } from 'node:crypto';
import type { ForgetTarget } from './types.js';
import type { Op, TurnRef } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import { memoryOp, type MemoryStore } from './store.js';
export function forgetting(store: MemoryStore, fingerprint: (text: string) => string) {
  return (target: ForgetTarget, now: number): { ops: readonly Op[]; nodeIds: readonly string[] } => {
    const selected = 'nodeId' in target ? store.db.prepare('SELECT * FROM nodes WHERE id=?').all(target.nodeId) : store.db.prepare('SELECT DISTINCT n.* FROM nodes n JOIN evidence e ON e.node_id=n.id JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,\'$.conversationId\') AND e.request_id=json_extract(t.value,\'$.requestId\')').all(JSON.stringify(target.turns));
    if ('nodeId' in target && !selected.length) throw new Error('unknown_memory_node');
    if ('turns' in target && !target.turns.length) throw new Error('empty_forget_turns');
    const ids = new Set(selected.map(row => String(row.id)));
    const spans = new Map<string, TurnRef>();
    if ('turns' in target) for (const turn of target.turns) spans.set(canonical(turn), turn);
    const tombstones: Op[] = [];
    for (const node of selected) {
      const evidence = store.db.prepare('SELECT * FROM evidence WHERE node_id=?').all(String(node.id));
      const positions = evidence.map(row => [String(row.conversation_id),String(row.request_id)]);
      for (const [conversationId,requestId] of positions) spans.set(canonical({conversationId,requestId}), {conversationId:conversationId!,requestId:requestId!});
      tombstones.push(memoryOp('tombstones', { id: randomUUID(), scope: 'node', spans: JSON.stringify(positions), simhash: fingerprint(`${node.title} ${node.content} ${node.when_to_recall}`), created_at: now }));
    }
    if ('turns' in target) tombstones.push(memoryOp('tombstones', { id: randomUUID(), scope: 'turns', spans: JSON.stringify([...spans.values()].map(t => [t.conversationId,t.requestId])), simhash: null, created_at: now }));
    const ops: Op[] = [...tombstones];
    for (const table of ['edges','triggers','evidence','cue_embeddings'] as const) {
      for (const row of store.db.prepare(`SELECT * FROM ${table}`).all()) {
        if (table === 'edges' ? ids.has(String(row.src)) || ids.has(String(row.dst)) : ids.has(String(row.node_id))) ops.push(memoryOp(table, null, row as never));
      }
    }
    // References from older superseded versions must be detached before the target can be deleted.
    for (const row of store.db.prepare('SELECT * FROM nodes WHERE superseded_by IS NOT NULL').all()) if (ids.has(String(row.superseded_by))) ops.push(memoryOp('nodes', { ...row, superseded_by: null } as never, row as never));
    for (const node of selected) {
      const prior = ops.find(op => op.op === 'nodes' && op.id === JSON.stringify([node.id]));
      if (prior) prior.after = null;
      else ops.push(memoryOp('nodes', null, node as never));
    }
    return { ops, nodeIds: [...ids] };
  };
}
