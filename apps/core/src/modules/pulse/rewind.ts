import type { DatabaseSync } from 'node:sqlite';
import type { RewindAfter } from '../rewind/after.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { ChangesetRecord, MindValue, Op, TurnRef } from '../../runtime/mind.js';
import type { MindLog } from './log.js';
import type { mindForgetting } from './forget.js';
export const REWIND_SCHEMA =
  'CREATE TABLE rewind_steps(operation_id TEXT NOT NULL,step TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(operation_id,step)); CREATE TABLE rewound_turns(conversation_id TEXT NOT NULL,request_id TEXT NOT NULL,mode TEXT NOT NULL,PRIMARY KEY(conversation_id,request_id));';
export const rewindTables = {
  rewound_turns: {
    keys: ['conversation_id', 'request_id'],
    columns: ['conversation_id', 'request_id', 'mode'],
  },
  rewind_steps: { keys: ['operation_id', 'step'], columns: ['operation_id', 'step', 'at'] },
};
function owner(op: Op, record: ChangesetRecord): TurnRef | undefined {
  if (op.turn) return op.turn;
  const row = (op.after ?? op.before) as Record<string, MindValue> | null;
  if (!row) return;
  if (op.op === 'expectations' && row.settled_request)
    return { conversationId: String(row.settled_conversation), requestId: String(row.settled_request) };
  if (row.conversation_id && row.request_id)
    return { conversationId: String(row.conversation_id), requestId: String(row.request_id) };
  if (['concerns', 'curiosities'].includes(op.op) && row.origin_conversation && row.origin_request)
    return { conversationId: String(row.origin_conversation), requestId: String(row.origin_request) };
  if (op.op === 'stances') {
    const event = record.ops.find(
      candidate =>
        candidate.op === 'stance_events' &&
        (candidate.after as Record<string, MindValue> | null)?.stance_id === row.id,
    );
    if (event) return owner(event, record);
  }
  if (
    op.module === 'memory' &&
    (op.op === 'memory_records' ||
      op.op === 'memory_facts' ||
      op.op === 'memory_fact_evidence' ||
      op.op === 'memory_record_evidence' ||
      op.op === 'memory_legacy_refs')
  ) {
    return record.turn;
  }
  return op.module === 'pulse' && op.op === 'workspace' ? record.turn : undefined;
}
export function rewindMind(
  db: DatabaseSync,
  ctx: ModuleContext,
  log: MindLog,
  forgetting: ReturnType<typeof mindForgetting>,
): RewindAfter {
  return async input => {
    await log.replay();
    const done = (step: string) =>
      Boolean(
        db.prepare('SELECT 1 FROM rewind_steps WHERE operation_id=? AND step=?').get(input.operationId, step),
      );
    const marker = (step: string): Op => ({
      module: 'pulse',
      op: 'rewind_steps',
      id: JSON.stringify([input.operationId, step]),
      before: null,
      after: { operation_id: input.operationId, step, at: ctx.now() },
    });
    const participants = ctx.contributions('pulse.participant');
    if (!done('participants'))
      await log.commit({
        origin: 'rewind',
        kind: 'rewind',
        summary: 'Applied rewind participant policy',
        ops: [
          ...input.turns.map(turn => ({
            module: 'pulse' as const,
            op: 'rewound_turns',
            id: JSON.stringify([turn.conversationId, turn.requestId]),
            before: (db
              .prepare('SELECT * FROM rewound_turns WHERE conversation_id=? AND request_id=?')
              .get(turn.conversationId, turn.requestId) ?? null) as MindValue,
            after: { conversation_id: turn.conversationId, request_id: turn.requestId, mode: input.mode },
          })),
          ...participants.flatMap(participant => participant.onRewind?.(input.turns, input.mode) ?? []),
          marker('participants'),
        ],
      });
    if (input.mode === 'erase') {
      const records = log
        .records()
        .filter(record => record.origin === 'turn' || record.origin === 'tool')
        .reverse();
      const restored: string[] = [];
      const revertedNodeIds = new Set<string>();
      for (const record of records) {
        const step = `compensate:${record.id}`;
        const prior = db
          .prepare("SELECT id FROM changesets WHERE reverts=? AND origin='owner' ORDER BY seq DESC LIMIT 1")
          .get(record.id);
        if (done(step)) {
          restored.push(record.id, ...(prior ? [String(prior.id)] : []));
          continue;
        }
        const isTypedMemoryOp = (op: Op) =>
          op.module === 'memory' &&
          (op.op === 'memory_records' ||
            op.op === 'memory_facts' ||
            op.op === 'memory_fact_evidence' ||
            op.op === 'memory_record_evidence' ||
            op.op === 'memory_legacy_refs');
        const baseSelected = [...record.ops].filter(op => {
          if (
            (op.module === 'memory' && !isTypedMemoryOp(op)) ||
            (op.module === 'emotion' && op.op !== 'appraisals' && op.op !== 'concerns')
          )
            return false;
          const turn = owner(op, record);
          return (
            turn &&
            input.turns.some(
              ref => ref.conversationId === turn.conversationId && ref.requestId === turn.requestId,
            )
          );
        });
        // Expand atomic groups (e.g. `legacy_supersede:*`) that bridge graph and typed ops so erase-mode
        // rewind compensates the full atomic supersession cleanly instead of failing with `atomic_group_partial` (#13).
        const selectedGroups = new Set(
          baseSelected.map(op => op.group).filter((g): g is string => typeof g === 'string' && g.length > 0),
        );
        const selected = selectedGroups.size
          ? [...record.ops].filter(
              op => baseSelected.includes(op) || (typeof op.group === 'string' && selectedGroups.has(op.group)),
            )
          : baseSelected;
        if (!selected.length) continue;
        const result = await log.revert(record.id, restored, selected, [marker(step)], 'rewind_revert');
        for (const op of selected) {
          if (
            op.module === 'memory' &&
            op.op === 'nodes' &&
            op.before === null &&
            op.after !== null &&
            typeof (op.after as Record<string, MindValue>).id === 'string'
          ) {
            revertedNodeIds.add(String((op.after as Record<string, MindValue>).id));
          }
        }
        restored.push(record.id, result.changesetId);
      }
      if (!done('forget'))
        await forgetting.forgetUnlocked(
          { turns: input.turns },
          [marker('forget')],
          'rewind',
          [...revertedNodeIds],
        );
    }
    const entry = input.turns[0]
      ? await ctx.use('conversations').requestEntry(input.conversationId, input.turns[0].requestId)
      : undefined;
    if (entry !== undefined)
      db.prepare(
        'INSERT INTO watermarks VALUES (?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET introspected_entry=max(watermarks.introspected_entry,excluded.introspected_entry),introspected_at=excluded.introspected_at',
      ).run(input.forkedConversationId, Math.max(-1, entry - 1), ctx.now());
  };
}
