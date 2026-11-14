import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { canonical, hash, transaction } from '../../runtime/mind-store.js';
import type { ChangesetDraft, ChangesetRecord, MindParticipant, Rejection, Op } from '../../runtime/mind.js';

export const LOG_SCHEMA = `CREATE TABLE changesets (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL CHECK(origin IN ('turn','sleep','tool','owner','rewind','explore')),
  conversation_id TEXT, request_id TEXT, summary TEXT NOT NULL,
  ops TEXT NOT NULL, rejected TEXT NOT NULL, reverts TEXT REFERENCES changesets(id),
  created_at INTEGER NOT NULL, prev_hash BLOB NOT NULL, hash BLOB NOT NULL
);
CREATE TABLE events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);`;
const payload = ({ hash: _, ...record }: ChangesetRecord) => record;
function decode(row: Record<string, unknown>): ChangesetRecord {
  return {
    id: String(row.id), seq: Number(row.seq), origin: row.origin as ChangesetRecord['origin'],
    ...(row.conversation_id === null ? {} : { turn: { conversationId: String(row.conversation_id), requestId: String(row.request_id) } }),
    summary: String(row.summary), ops: JSON.parse(String(row.ops)), rejected: JSON.parse(String(row.rejected)),
    ...(row.reverts === null ? {} : { reverts: String(row.reverts) }),
    createdAt: Number(row.created_at), prevHash: row.prev_hash as Uint8Array, hash: row.hash as Uint8Array,
  };
}
const equalHash = (a: Uint8Array, b: Uint8Array) => a.length === b.length && timingSafeEqual(a, b);
export function mindLog(db: DatabaseSync, participants: () => readonly MindParticipant[], now: () => number) {
  const records = () => db.prepare('SELECT * FROM changesets ORDER BY seq').all().map(decode);
  function verify() {
    let previous: Uint8Array = new Uint8Array();
    for (const record of records()) {
      if (!equalHash(record.prevHash, previous) || !equalHash(hash(payload(record)), record.hash)) throw new Error('mind_hash_chain_mismatch');
      previous = record.hash;
    }
  }
  function replay() {
    verify();
    for (const record of records()) for (const participant of participants()) {
      if (participant.appliedThrough() < record.seq) participant.apply(record);
    }
  }
  function append(draft: ChangesetDraft, rejected: readonly Rejection[]) {
    const record = transaction(db, () => {
      const last = db.prepare('SELECT seq, hash FROM changesets ORDER BY seq DESC LIMIT 1').get();
      const base = { ...draft, id: randomUUID(), seq: Number(last?.seq ?? 0) + 1, createdAt: now(), rejected, prevHash: (last?.hash ?? new Uint8Array()) as Uint8Array };
      const record = { ...base, hash: hash(base) };
      db.prepare('INSERT INTO changesets (seq,id,origin,conversation_id,request_id,summary,ops,rejected,reverts,created_at,prev_hash,hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(record.seq, record.id, record.origin, record.turn?.conversationId ?? null, record.turn?.requestId ?? null, record.summary, canonical(record.ops), canonical(rejected), record.reverts ?? null, record.createdAt, record.prevHash, record.hash);
      return record;
    });
    for (const participant of participants()) participant.apply(record);
    return record.id;
  }
  function commit(draft: ChangesetDraft) {
    // The synchronous section covers preflight through application, so concurrent callers cannot interleave decisions.
    replay();
    if (draft.reverts) throw new Error('use_revert');
    if (draft.origin === 'turn' && !draft.turn) throw new Error('mind_turn_required');
    const rejected: Rejection[] = [];
    const available = participants();
    for (const op of draft.ops) if (!available.some(p => p.name === op.module)) rejected.push({ op, reason: 'participant_unavailable' });
    for (const participant of available) rejected.push(...participant.validate(draft.ops.filter(op => op.module === participant.name), { origin: draft.origin, ...(draft.turn ? { turn: draft.turn } : {}), now: now(), injected: new Set() }));
    const ops = draft.ops.filter(op => !rejected.some(r => canonical(r.op) === canonical(op)));
    return { changesetId: append({ ...draft, ops }, rejected), rejected };
  }
  function revert(id: string) {
    replay();
    const all = records();
    const original = all.find(record => record.id === id);
    if (!original) throw new Error('unknown_changeset');
    const skipped: Rejection[] = [];
    const available = participants();
    for (const op of original.ops) {
      if (!available.some(p => p.name === op.module)) skipped.push({ op, reason: 'participant_unavailable' });
      else if (all.some(record => record.seq > original.seq && record.ops.some(later => later.module === op.module && later.op === op.op && later.id === op.id))) skipped.push({ op, reason: 'changed_after_changeset' });
    }
    // Removing a conflicted dependent can make its parent impossible to remove too.
    let changed = true;
    while (changed) {
      changed = false;
      for (const participant of available) {
        const candidate = { ...original, ops: original.ops.filter(op => !skipped.some(r => canonical(r.op) === canonical(op))) };
        const conflicts = participant.conflicts(candidate).filter(r => !skipped.some(s => canonical(s.op) === canonical(r.op)));
        if (conflicts.length) { skipped.push(...conflicts); changed = true; }
      }
    }
    const ops: Op[] = [...original.ops].reverse().filter(op => !skipped.some(r => canonical(r.op) === canonical(op))).map(op => ({ ...op, before: op.after, after: op.before }));
    return { changesetId: append({ origin: 'owner', summary: `Reverted ${id}`, reverts: id, ops }, skipped), skipped };
  }
  return { commit, revert, replay, verify, records };
}
