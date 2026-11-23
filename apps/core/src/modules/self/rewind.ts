import type { DatabaseSync } from 'node:sqlite';
import type { MindValue, Op, TurnRef } from '../../runtime/mind.js';
export const SELF_REWIND_SCHEMA =
  'CREATE TABLE rewound_stance_events(event_id TEXT PRIMARY KEY REFERENCES stance_events(id));';
export function selfRewind(
  db: DatabaseSync,
  turns: readonly TurnRef[],
  mode: 'remember' | 'erase',
  now: number,
): readonly Op[] {
  const refs = JSON.stringify(turns),
    ops: Op[] = [];
  const selected = (table: string) =>
    db
      .prepare(
        `SELECT e.* FROM ${table} e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')`,
      )
      .all(refs);
  for (const row of selected('expectations')) {
    const prior = db.prepare('SELECT * FROM expectation_voids WHERE expectation_id=?').get(String(row.id));
    if (mode === 'erase') {
      if (prior)
        ops.push({
          module: 'self',
          op: 'expectation_voids',
          id: JSON.stringify([row.id]),
          before: prior as MindValue,
          after: null,
        });
    } else if (row.outcome === null && !prior)
      ops.push({
        module: 'self',
        op: 'expectation_voids',
        id: JSON.stringify([row.id]),
        before: null,
        after: { expectation_id: String(row.id), reason: 'rewound', at: now },
      });
  }
  for (const row of selected('stance_events')) {
    const prior = db.prepare('SELECT * FROM rewound_stance_events WHERE event_id=?').get(String(row.id));
    if (mode === 'erase') {
      if (prior)
        ops.push({
          module: 'self',
          op: 'rewound_stance_events',
          id: JSON.stringify([row.id]),
          before: prior as MindValue,
          after: null,
        });
    } else if (!prior)
      ops.push({
        module: 'self',
        op: 'rewound_stance_events',
        id: JSON.stringify([row.id]),
        before: null,
        after: { event_id: String(row.id) },
      });
  }
  if (mode === 'remember')
    for (const row of selected('owner_state'))
      ops.push({ module: 'self', op: 'owner_state', id: '[1]', before: row as MindValue, after: null });
  return ops;
}
