import { SELF_VIEW_SCHEMA } from './views.js';
import { SELF_REWIND_SCHEMA } from './rewind.js';
import { REVIEW_SCHEMA } from './review.js';
import { localDay } from '../../runtime/local-day.js';
import { join } from 'node:path';
import { openMindStore } from '../../runtime/mind-store.js';
import { rowParticipant, type RowTable } from '../../runtime/mind-rows.js';
import { SELF_SCHEMA } from './schema.js';
import type { OwnerState } from './types.js';
import type { Op, TurnRef, MindValue } from '../../runtime/mind.js';
import { promptConstants } from './prompts.js';
const config = (columns: string): RowTable => ({ keys: ['id'], columns: columns.split(' ') });
export const selfTables = {
  rewound_stance_events: { keys: ['event_id'], columns: ['event_id'] },
  ground_basis: { keys: ['kind', 'version', 'episode_id'], columns: ['kind', 'version', 'episode_id'] },
  relationship_impacts: { keys: ['event_id'], columns: ['event_id', 'trust', 'ease', 'resonance'] },
  narrative: config('id text generation live_from updated_at'),
  autobiography: config('id at text episodes created_at'),
  dispositions: config(
    'id kind statement strength status support counter first_seen updated_at last_evidence_at',
  ),
  stances: config('id topic position basis confidence status created_at updated_at'),
  stance_events: config('id stance_id conversation_id request_id kind attribution accepted quote at'),
  expectation_voids: { keys: ['expectation_id'], columns: ['expectation_id', 'reason', 'at'] },
  expectations: config(
    'id about claim confidence conversation_id request_id settle_by outcome settled_request settled_at probability brier settled_conversation settlement_evidence',
  ),
  owner_state: config('id energy load mode note conversation_id request_id at'),
  relationship: config('id trust ease resonance summary live_from updated_at'),
  relationship_events: config('id kind text episode at'),
};
export const GROUND_BYTE_BUDGET = 12_000;
function bounded(text: string, bytes: number) {
  let result = '';
  for (const character of text) {
    if (Buffer.byteLength(result + character) > bytes) break;
    result += character;
  }
  return result;
}
export async function openSelfStore(directory: string, now: () => number, changed: () => void = () => {}) {
  const db = await openMindStore(join(directory, 'self.sqlite'), [
    SELF_SCHEMA,
    `ALTER TABLE expectations ADD COLUMN probability REAL; ALTER TABLE expectations ADD COLUMN brier REAL; ALTER TABLE expectations ADD COLUMN settled_conversation TEXT; ALTER TABLE expectations ADD COLUMN settlement_evidence TEXT;`,
    `CREATE TABLE expectation_voids(expectation_id TEXT PRIMARY KEY REFERENCES expectations(id), reason TEXT NOT NULL CHECK(reason IN ('expired','rewound')), at INTEGER NOT NULL);`,
    REVIEW_SCHEMA,
    SELF_REWIND_SCHEMA,
    SELF_VIEW_SCHEMA,
    'ALTER TABLE dispositions ADD COLUMN last_evidence_at INTEGER;',
  ]);
  const rows = await rowParticipant(db, 'self', selfTables, now, () => changed(), true);
  const validate = rows.participant.validate;
  rows.participant.validate = (ops, context) => {
    const rejected = ops.flatMap(op => {
      if (op.op !== 'narrative' && op.op !== 'relationship') return [];
      const after = op.after as { live_from?: number } | null;
      // Version eligibility is decided before logging; reads never persist a day-boundary decision.
      const empty = op.after as { text?: string; summary?: string } | null;
      if (
        context.forgetting &&
        op.before === null &&
        empty &&
        (op.op === 'narrative' ? empty.text : empty.summary) === '' &&
        Number(after?.live_from) >= localDay(context.now).start
      )
        return [];
      return op.before !== null || !after || after.live_from !== localDay(context.now).nextStart
        ? [{ op, reason: 'ground_requires_new_next_day_version' }]
        : [];
    });
    const result = [
      ...rejected,
      ...validate(
        ops.filter(op => !rejected.some(r => r.op === op)),
        context,
      ),
    ];
    const group = new Set(['relationship', 'relationship_events', 'relationship_impacts']);
    if (ops.some(op => op.op === 'relationship_events') && result.some(row => group.has(row.op.op))) {
      for (const op of ops)
        if (group.has(op.op) && !result.some(row => row.op === op))
          result.push({ op, reason: 'relationship_group_rejected' });
    }
    return result;
  };
  function ground(at: number, conversationCreatedAt?: number) {
    const day = localDay(at).start;
    const cutoff =
      conversationCreatedAt !== undefined && conversationCreatedAt <= at ? conversationCreatedAt : -1;
    const narrative = String(
      db
        .prepare(
          'SELECT text FROM narrative WHERE live_from<=? OR (updated_at IS NOT NULL AND updated_at<=?) ORDER BY id DESC LIMIT 1',
        )
        .get(day, cutoff)?.text ?? '',
    );
    const relationship = String(
      db
        .prepare(
          'SELECT summary FROM relationship WHERE live_from<=? OR (updated_at IS NOT NULL AND updated_at<=?) ORDER BY id DESC LIMIT 1',
        )
        .get(day, cutoff)?.summary ?? '',
    );
    const budget = Math.max(0, GROUND_BYTE_BUDGET - Buffer.byteLength(promptConstants.base!) - 4);
    const n = bounded(narrative, relationship ? Math.floor(budget / 2) : budget);
    return {
      base: promptConstants.base!,
      narrative: n,
      relationship: bounded(relationship, budget - Buffer.byteLength(n)),
    };
  }
  function heldDispositions(at: number, conversationCreatedAt?: number) {
    const day = localDay(at).start;
    const cutoff = Math.max(
      day,
      conversationCreatedAt !== undefined && conversationCreatedAt <= at ? conversationCreatedAt : 0,
    );
    return db
      .prepare(
        "SELECT kind,statement FROM dispositions WHERE status='held' AND updated_at<=? ORDER BY strength DESC,id ASC LIMIT 12",
      )
      .all(cutoff)
      .map(row => ({ kind: String(row.kind), statement: String(row.statement) }));
  }
  function ownerState(at: number): OwnerState | null {
    const row = db.prepare('SELECT * FROM owner_state WHERE id=1').get();
    if (!row || at - Number(row.at) > 21600000 || at < Number(row.at)) return null;
    return {
      energy: Number(row.energy) as OwnerState['energy'],
      load: Number(row.load) as OwnerState['load'],
      mode: row.mode as OwnerState['mode'],
      note: String(row.note),
      conversationId: String(row.conversation_id),
      requestId: String(row.request_id),
      at: Number(row.at),
    };
  }
  function proposeOwnerState(state: Omit<OwnerState, keyof TurnRef | 'at'>, turn: TurnRef, at: number): Op {
    if ([state.energy, state.load].some(v => !Number.isInteger(v) || v < -2 || v > 2))
      throw new Error('invalid_owner_ordinal');
    return {
      module: 'self',
      op: 'owner_state',
      id: '[1]',
      before: (db.prepare('SELECT * FROM owner_state WHERE id=1').get() ?? null) as MindValue,
      after: {
        id: 1,
        energy: state.energy,
        load: state.load,
        mode: state.mode,
        note: state.note,
        conversation_id: turn.conversationId,
        request_id: turn.requestId,
        at,
      },
    };
  }
  return {
    db,
    participant: rows.participant,
    ground,
    heldDispositions,
    ownerState,
    proposeOwnerState,
    close() {
      db.close();
    },
  };
}
