import { randomUUID, timingSafeEqual } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { detectRecordPathSecrets, hasRowSecrets } from '../../runtime/mind-secrets.js';
import { canonical, hash, transaction } from '../../runtime/mind-store.js';
import type { ChangesetKind } from '@wivyn/protocol';
import type { ChangesetDraft, ChangesetRecord, MindParticipant, Rejection, Op } from '../../runtime/mind.js';

export const LOG_SCHEMA = `CREATE TABLE changesets (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL CHECK(origin IN ('turn','sleep','tool','owner','rewind','explore')),
  conversation_id TEXT, request_id TEXT, summary TEXT NOT NULL,
  ops TEXT NOT NULL, rejected TEXT NOT NULL, reverts TEXT REFERENCES changesets(id),
  created_at INTEGER NOT NULL, prev_hash BLOB NOT NULL, hash BLOB NOT NULL
);
CREATE TABLE events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);`;
// Earlier changesets keep no kind in their hashed record, so their kind is derived once into a column outside it.
export const KIND_SCHEMA = `ALTER TABLE changesets ADD COLUMN kind TEXT;
ALTER TABLE changesets ADD COLUMN legacy_kind TEXT;
UPDATE changesets SET legacy_kind = CASE
  WHEN summary LIKE 'Sleep % phase 1' THEN 'sleep_consolidate' WHEN summary LIKE 'Sleep % phase 2' THEN 'sleep_reflect'
  WHEN summary LIKE 'Sleep % phase 3' THEN 'sleep_mood' WHEN summary LIKE 'Sleep % phase 4' THEN 'sleep_presence'
  WHEN summary LIKE 'Reverted sleep %' THEN 'revert_night'
  WHEN reverts IS NOT NULL THEN 'revert'
  WHEN summary LIKE 'memory\\_write %' ESCAPE '\\' THEN 'memory_write'
  WHEN summary LIKE 'memory\\_forget %' ESCAPE '\\' THEN 'memory_forget'
  WHEN summary = 'Curiosity open' THEN 'curiosity_open'
  WHEN summary = 'Curiosity exploring' THEN 'curiosity_exploring'
  WHEN summary = 'Curiosity answered' THEN 'curiosity_answered'
  WHEN summary = 'Forgot memory behind evidence barriers' THEN 'forget'
  WHEN summary = 'Revised a memory' THEN 'owner_revise'
  WHEN summary = 'Released a concern' THEN 'release_concern'
  WHEN summary = 'Viewed waking presence' THEN 'view_presence'
  WHEN summary = 'Updated exploration budget' THEN 'exploration_budget'
  WHEN summary = 'Settled confirmation batch' THEN 'settle'
  WHEN summary = 'Rejected truncated introspection' THEN 'introspection_truncated'
  WHEN summary = 'Rejected malformed introspection' THEN 'introspection_malformed'
  WHEN summary = 'A sandbox Skill draft to show' THEN 'skill_draft'
  WHEN summary = 'Applied rewind participant policy' THEN 'rewind'
  WHEN origin = 'turn' THEN 'introspect' WHEN origin = 'sleep' THEN 'sleep_consolidate' WHEN origin = 'tool' THEN 'memory_write'
  WHEN origin = 'rewind' THEN 'rewind' WHEN origin = 'explore' THEN 'curiosity_exploring' ELSE 'owner_revise'
END;`;
const payload = ({ hash: _, ...record }: ChangesetRecord) => record;
function decode(row: Record<string, unknown>): ChangesetRecord {
  return {
    id: String(row.id),
    seq: Number(row.seq),
    origin: row.origin as ChangesetRecord['origin'],
    ...(row.kind == null ? {} : { kind: row.kind as ChangesetKind }),
    ...(row.conversation_id === null
      ? {}
      : { turn: { conversationId: String(row.conversation_id), requestId: String(row.request_id) } }),
    ...(row.sleep_id == null
      ? {}
      : {
          sleep: {
            id: String(row.sleep_id),
            phase: Number(row.sleep_phase),
            ...(row.sleep_data == null ? {} : { data: JSON.parse(String(row.sleep_data)) }),
          },
        }),
    summary: String(row.summary),
    ops: JSON.parse(String(row.ops)),
    rejected: JSON.parse(String(row.rejected)),
    ...(row.reverts === null ? {} : { reverts: String(row.reverts) }),
    createdAt: Number(row.created_at),
    prevHash: row.prev_hash as Uint8Array,
    hash: row.hash as Uint8Array,
  };
}
const equalHash = (a: Uint8Array, b: Uint8Array) => a.length === b.length && timingSafeEqual(a, b);
function isTimestampOnlyMemoryRecordTouch(op: Op): boolean {
  if (op.module !== 'memory' || op.op !== 'memory_records' || !op.before || !op.after) return false;
  if (typeof op.before !== 'object' || Array.isArray(op.before)) return false;
  if (typeof op.after !== 'object' || Array.isArray(op.after)) return false;
  const b = op.before as Record<string, unknown>;
  const a = op.after as Record<string, unknown>;
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  for (const k of keys) {
    if (k === 'updated_at') continue;
    if (b[k] !== a[k]) return false;
  }
  return true;
}

function rejectGroups(
  ops: readonly Op[],
  rejected: Rejection[],
  reason: string,
  ignoreSeed?: (row: Rejection) => boolean,
) {
  const groups = new Set(
    rejected.flatMap(row => (row.op.group && !ignoreSeed?.(row) ? [row.op.group] : [])),
  );
  if (!groups.size) return false;
  const already = new Set(rejected.map(row => canonical(row.op)));
  let changed = false;
  for (const op of ops)
    if (op.group && groups.has(op.group) && !already.has(canonical(op))) {
      rejected.push({ op, reason });
      already.add(canonical(op));
      changed = true;
    }
  return changed;
}
export function mindLog(
  db: DatabaseSync,
  participants: () => readonly MindParticipant[],
  now: () => number,
  changed: (record: ChangesetRecord) => void = () => {},
) {
  const records = () => db.prepare('SELECT * FROM changesets ORDER BY seq').all().map(decode);
  let initialized = false;
  let tail = { seq: 0, hash: new Uint8Array() as Uint8Array };
  let stopped = false;
  let verification: Promise<void> | undefined;
  async function verify() {
    let previous: Uint8Array = new Uint8Array();
    let through = 0;
    // Yield before reading so opening the core never waits for historical chain validation.
    await setImmediate();
    let started = performance.now();
    while (!stopped) {
      const rows = db.prepare('SELECT * FROM changesets WHERE seq > ? ORDER BY seq LIMIT 32').all(through);
      if (!rows.length) return;
      for (const row of rows) {
        if (stopped) return;
        const record = decode(row);
        if (!equalHash(record.prevHash, previous) || !equalHash(hash(payload(record)), record.hash)) {
          db.prepare('INSERT INTO events VALUES (?,?,?,?)').run(
            randomUUID(),
            'tamper',
            canonical({ reason: 'mind_hash_chain_mismatch', seq: record.seq }),
            now(),
          );
          return;
        }
        previous = record.hash;
        through = record.seq;
        if (performance.now() - started >= 4) {
          await setImmediate();
          started = performance.now();
        }
      }
    }
  }
  function replay() {
    if (!initialized) {
      const last = db.prepare('SELECT seq, hash FROM changesets ORDER BY seq DESC LIMIT 1').get();
      tail = { seq: Number(last?.seq ?? 0), hash: (last?.hash ?? new Uint8Array()) as Uint8Array };
      initialized = true;
    }
    for (const participant of participants()) {
      const through = participant.appliedThrough();
      if (through < tail.seq) {
        for (const row of db.prepare('SELECT * FROM changesets WHERE seq > ? ORDER BY seq').iterate(through))
          participant.apply(decode(row));
      }
    }
  }
  function append(draft: ChangesetDraft, rejected: readonly Rejection[]) {
    const { toolReceipt, ...cleanDraft } = draft;
    // Drop the entire payload (including keys and group identifiers) before hashing.
    const sensitive = rejected.filter(({ op, reason }) =>
      reason === 'secret_or_pii_blocked' || hasRowSecrets(reason) || hasRowSecrets(op) ||
      detectRecordPathSecrets(op.id).length || (op.group && detectRecordPathSecrets(op.group).length));
    const groups = new Set(sensitive.map(row => row.op.group).filter(Boolean));
    rejected = rejected.map(row => {
      if (!sensitive.includes(row) && !groups.has(row.op.group)) return row;
      return {
        reason: row.reason === 'atomic_group_rejected' ? row.reason : 'secret_or_pii_blocked',
        op: { module: row.op.module, op: 'redacted', id: 'redacted', before: null, after: null },
      };
    });
    if (sensitive.length) {
      if (hasRowSecrets(cleanDraft.summary)) cleanDraft.summary = 'Rejected sensitive operation';
      if (hasRowSecrets(cleanDraft.id)) delete cleanDraft.id;
      if (hasRowSecrets(cleanDraft.turn)) delete cleanDraft.turn;
    }
    const record = transaction(db, () => {
      const base = {
        ...cleanDraft,
        id: cleanDraft.id ?? randomUUID(),
        seq: tail.seq + 1,
        createdAt: now(),
        rejected,
        prevHash: tail.hash,
      };
      const record = { ...base, hash: hash(base) };
      db.prepare(
        'INSERT INTO changesets (seq,id,origin,kind,conversation_id,request_id,summary,ops,rejected,reverts,created_at,prev_hash,hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        record.seq,
        record.id,
        record.origin,
        record.kind,
        record.turn?.conversationId ?? null,
        record.turn?.requestId ?? null,
        record.summary,
        canonical(record.ops),
        canonical(rejected),
        record.reverts ?? null,
        record.createdAt,
        record.prevHash,
        record.hash,
      );
      if (toolReceipt && !(sensitive.length && hasRowSecrets(toolReceipt.summary))) {
        const hasReceiptsTable = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_receipts'").get(),
        );
        if (hasReceiptsTable) {
          // Propagate receipt insertion errors so the journal transaction rolls back atomically (#22).
          db.prepare('INSERT OR REPLACE INTO tool_receipts(summary, result, created_at) VALUES (?,?,?)').run(
            toolReceipt.summary,
            toolReceipt.build(record.id, rejected),
            record.createdAt,
          );
        }
      }
      if (record.sleep) {
        db.prepare('UPDATE changesets SET sleep_id=?,sleep_phase=? WHERE id=?').run(
          record.sleep.id,
          record.sleep.phase,
          record.id,
        );
        if (record.sleep.data !== undefined)
          db.prepare('UPDATE changesets SET sleep_data=? WHERE id=?').run(
            JSON.stringify(record.sleep.data),
            record.id,
          );
        db.prepare('UPDATE sleeps SET phase=?,ended_at=?,state=? WHERE id=?').run(
          record.sleep.phase,
          record.sleep.phase === 4 ? record.createdAt : null,
          record.sleep.phase === 4 ? 'completed' : 'sleeping',
          record.sleep.id,
        );
        db.prepare('UPDATE jobs SET phase=?,checkpoint=? WHERE id=?').run(
          String(record.sleep.phase),
          JSON.stringify({ sleepId: record.sleep.id, phase: record.sleep.phase }),
          record.sleep.id,
        );
      }
      return record;
    });
    // Advance after the durable append even if application fails; the next call catches participants up.
    tail = { seq: record.seq, hash: record.hash };
    for (const participant of participants()) participant.apply(record);
    changed(record);
    return record.id;
  }
  function commit(draft: ChangesetDraft) {
    // The synchronous section covers preflight through application, so concurrent callers cannot interleave decisions.
    replay();
    if (draft.reverts) throw new Error('use_revert');
    if (draft.origin === 'turn' && !draft.turn) throw new Error('mind_turn_required');
    draft = {
      ...draft,
      ops: draft.ops.map(op => {
        if (
          op.turn ||
          op.module === 'memory' ||
          op.op === 'expectation_voids' ||
          draft.rejected?.some(rejection => canonical(rejection.op) === canonical(op))
        )
          return op;
        const row = (op.after ?? op.before) as Record<string, unknown> | null;
        let turn =
          row?.conversation_id && row?.request_id
            ? { conversationId: String(row.conversation_id), requestId: String(row.request_id) }
            : undefined;
        if (op.op === 'expectations' && row?.settled_request)
          turn = { conversationId: String(row.settled_conversation), requestId: String(row.settled_request) };
        if (op.op === 'stances') {
          const event = draft.ops.find(
            event =>
              event.op === 'stance_events' &&
              (event.after as Record<string, unknown> | null)?.stance_id === row?.id,
          )?.after as Record<string, unknown> | undefined;
          if (event)
            turn = { conversationId: String(event.conversation_id), requestId: String(event.request_id) };
        }
        turn ??= draft.turn;
        return turn ? { ...op, turn } : op;
      }),
    };
    const rejected: Rejection[] = [...(draft.rejected ?? [])];
    const available = participants();
    for (const op of draft.ops)
      if (!available.some(p => p.name === op.module))
        rejected.push({ op, reason: 'participant_unavailable' });
    const context = (ops: readonly Op[]) => ({
      origin: draft.origin,
      ...(draft.turn ? { turn: draft.turn } : {}),
      now: now(),
      forgetting: draft.kind === 'forget' && (draft.origin === 'owner' || draft.origin === 'rewind') &&
        ops.some(op => op.module === 'memory' && op.op === 'tombstones' && op.before === null &&
          (op.after as Record<string, unknown> | null)?.scope === 'turns'),
    });
    for (const participant of available)
      rejected.push(
        ...participant.validate(
          draft.ops.filter(op => op.module === participant.name),
          context(draft.ops),
        ),
      );
    let prevRejectedCount = 0;
    while (rejected.length > prevRejectedCount) {
      prevRejectedCount = rejected.length;
      if (context(draft.ops).forgetting || draft.kind === 'rewind') {
        for (const op of draft.ops)
          if (!rejected.some(row => canonical(row.op) === canonical(op)))
            rejected.push({ op, reason: 'atomic_group_rejected' });
      }
      rejectGroups(draft.ops, rejected, 'atomic_group_rejected');
      const remaining = draft.ops.filter(op => !rejected.some(row => canonical(row.op) === canonical(op)));
      for (const participant of available)
        for (const rejection of participant.validate(
          remaining.filter(op => op.module === participant.name),
          context(remaining),
        ))
          if (!rejected.some(row => canonical(row.op) === canonical(rejection.op))) rejected.push(rejection);
    }
    const ops = draft.ops.filter(op => !rejected.some(r => canonical(r.op) === canonical(op)));
    return { changesetId: append({ ...draft, ops }, rejected), rejected };
  }
  function revert(
    id: string,
    restored: readonly string[] = [],
    selected?: readonly Op[],
    extra: readonly Op[] = [],
    kind: 'revert' | 'revert_night_phase' | 'rewind_revert' = 'revert',
  ) {
    replay();
    const row = db.prepare('SELECT * FROM changesets WHERE id=?').get(id);
    if (!row) throw new Error('unknown_changeset');
    const decoded = decode(row);
    const original = selected
      ? {
          ...decoded,
          ops: decoded.ops.filter(op => selected.some(candidate => canonical(candidate) === canonical(op))),
        }
      : decoded;
    const skipped: Rejection[] = [];
    const available = participants();
    if (selected)
      for (const op of original.ops)
        if (
          op.group &&
          decoded.ops.some(
            member =>
              member.group === op.group &&
              !original.ops.some(chosen => canonical(chosen) === canonical(member)),
          )
        )
          skipped.push({ op, reason: 'atomic_group_partial' });
    for (const op of original.ops) {
      if (skipped.some(row => canonical(row.op) === canonical(op))) continue;
      if (!available.some(p => p.name === op.module)) skipped.push({ op, reason: 'participant_unavailable' });
      else if (
        db
          .prepare(`SELECT 1 FROM changesets AS c, json_each(c.ops) AS o
        WHERE c.seq > ? AND json_extract(o.value, '$.module') = ?
          AND json_extract(o.value, '$.op') = ? AND json_extract(o.value, '$.id') = ?
          AND c.id NOT IN (SELECT value FROM json_each(?)) LIMIT 1`)
          .get(original.seq, op.module, op.op, op.id, JSON.stringify(restored))
      )
        skipped.push({ op, reason: 'changed_after_changeset' });
    }
    // Removing a conflicted dependent can make its parent impossible to remove too.
    let changed = true;
    while (changed) {
      changed = rejectGroups(
        original.ops,
        skipped,
        'atomic_group_conflict',
        row => row.reason === 'changed_after_changeset' && isTimestampOnlyMemoryRecordTouch(row.op),
      );
      for (const participant of available) {
        const candidate = {
          ...original,
          ops: original.ops.filter(op => !skipped.some(r => canonical(r.op) === canonical(op))),
        };
        const conflicts = participant
          .conflicts(candidate)
          .filter(r => !skipped.some(s => canonical(s.op) === canonical(r.op)));
        if (conflicts.length) {
          skipped.push(...conflicts);
          changed = true;
        }
      }
    }
    const ops: Op[] = [...original.ops]
      .reverse()
      .filter(op => !skipped.some(r => canonical(r.op) === canonical(op)))
      .map(op => ({ ...op, before: op.after, after: op.before }));
    const candidate = {
      ...original,
      ops: original.ops.filter(op => !skipped.some(r => canonical(r.op) === canonical(op))),
    };
    const effects = available.flatMap(participant => participant.revertEffects?.(candidate, now()) ?? []);
    return {
      changesetId: append(
        {
          origin: 'owner',
          kind,
          summary: `Reverted ${id}`,
          reverts: id,
          ops: [...ops, ...effects, ...extra],
        },
        skipped,
      ),
      skipped,
    };
  }
  return {
    commit,
    revert,
    replay,
    verify,
    records,
    startVerification() {
      verification ??= verify();
      return verification;
    },
    async close() {
      stopped = true;
      await verification;
    },
  };
}

// One FIFO protects every production write while startup reconciliation owns the derived trees.
export function readyMindLog(log: ReturnType<typeof mindLog>, ready: () => Promise<void>) {
  let pending: Promise<unknown> = Promise.resolve();
  let initialization: Promise<void> | undefined;
  let initialized = false,
    queued = 0;
  const open = () =>
    (initialization ??= ready().then(() => {
      initialized = true;
    }));
  function enqueue<T>(action: () => T): Promise<T> {
    // Keep preflight through application synchronous once the startup queue has drained.
    if (initialized && !queued) {
      try {
        return Promise.resolve(action());
      } catch (error) {
        return Promise.reject(error);
      }
    }
    queued++;
    const next = pending
      .then(open)
      .then(action)
      .finally(() => {
        queued--;
      });
    pending = next.catch(() => {});
    return next;
  }
  return {
    ...log,
    open,
    commit: (...args: Parameters<typeof log.commit>) => enqueue(() => log.commit(...args)),
    revert: (...args: Parameters<typeof log.revert>) => enqueue(() => log.revert(...args)),
    replay: () => enqueue(() => log.replay()),
    async close() {
      await pending;
      await log.close();
    },
  };
}

export type MindLog = ReturnType<typeof mindLog> | ReturnType<typeof readyMindLog>;
