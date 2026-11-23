import { randomUUID } from 'node:crypto';
import type { ForgetTarget } from './types.js';
import type { Op, TurnRef } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import { memoryOp, type MemoryStore } from './store.js';
export function forgetting(store: MemoryStore) {
  return (target: ForgetTarget, now: number): { ops: readonly Op[]; nodeIds: readonly string[] } => {
    const node =
      'nodeId' in target ? store.db.prepare('SELECT * FROM nodes WHERE id=?').get(target.nodeId) : undefined;
    if ('nodeId' in target && !node) throw new Error('unknown_memory_node');
    if ('turns' in target && !target.turns.length) throw new Error('empty_forget_turns');
    const spans: TurnRef[] =
      'turns' in target
        ? [...target.turns]
        : store.db
            .prepare('SELECT conversation_id,request_id FROM evidence WHERE node_id=?')
            .all(target.nodeId)
            .map(row => ({ conversationId: String(row.conversation_id), requestId: String(row.request_id) }));
    const positions = [...new Map(spans.map(turn => [canonical(turn), turn])).values()];
    const selected = store.db
      .prepare(
        "SELECT DISTINCT n.* FROM nodes n JOIN evidence e ON e.node_id=n.id JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
      )
      .all(JSON.stringify(positions));
    if (node && !selected.some(row => row.id === node.id)) selected.push(node);
    const ids = new Set(selected.map(row => String(row.id)));
    const tombstones = [
      memoryOp('tombstones', {
        id: randomUUID(),
        scope: 'nodeId' in target ? 'node' : 'turns',
        spans: JSON.stringify(positions.map(turn => [turn.conversationId, turn.requestId])),
        created_at: now,
      }),
    ];
    const ops: Op[] = [...tombstones];
    for (const table of ['edges', 'triggers', 'evidence'] as const) {
      for (const row of store.db.prepare(`SELECT * FROM ${table}`).all()) {
        if (
          table === 'edges'
            ? ids.has(String(row.src)) || ids.has(String(row.dst))
            : ids.has(String(row.node_id))
        )
          ops.push(memoryOp(table, null, row as never));
      }
    }
    // References from older superseded versions must be detached before the target can be deleted.
    for (const row of store.db.prepare('SELECT * FROM nodes WHERE superseded_by IS NOT NULL').all())
      if (ids.has(String(row.superseded_by)))
        ops.push(memoryOp('nodes', { ...row, superseded_by: null } as never, row as never));
    for (const node of selected) {
      const prior = ops.find(op => op.op === 'nodes' && op.id === JSON.stringify([node.id]));
      if (prior) prior.after = null;
      else ops.push(memoryOp('nodes', null, node as never));
    }
    return { ops, nodeIds: [...ids] };
  };
}
