import { join } from 'node:path';
import { APPLIED_SCHEMA, openMindStore } from '../../runtime/mind-store.js';
import { rowParticipant, type RowTable } from '../../runtime/mind-rows.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { attachMemoryValidation } from './store-validation.js';
import { bigrams } from './typed-normalize.js';

export const TYPED_MEMORY_SCHEMA = `CREATE TABLE memory_records (
  path TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('world','user_profile','behavior','workstream')),
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  entity_kind TEXT CHECK(
    (type = 'world' AND entity_kind IN ('person','place','organization'))
    OR (type <> 'world' AND entity_kind IS NULL)
  ),
  aliases TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases)),
  goal TEXT,
  lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK(lifecycle_status IN ('active','paused','completed','archived')),
  summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX memory_records_type_status
  ON memory_records(type, lifecycle_status, updated_at DESC, path);
CREATE TABLE memory_facts (
  id TEXT PRIMARY KEY,
  record_path TEXT NOT NULL REFERENCES memory_records(path),
  type TEXT NOT NULL CHECK(type IN ('world','user_profile','behavior','workstream')),
  fact TEXT NOT NULL,
  normalized_fact TEXT NOT NULL,
  tokens_json TEXT NOT NULL CHECK(json_valid(tokens_json)),
  fact_date TEXT NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER,
  status TEXT NOT NULL CHECK(status IN ('active','superseded','forgotten','archived')),
  superseded_by TEXT REFERENCES memory_facts(id),
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','sleep')),
  source TEXT NOT NULL
    CHECK(source IN ('told','observed','inferred','reflected')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  scope TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  forgotten_at INTEGER,
  forget_reason TEXT
);
CREATE INDEX memory_facts_record_status
  ON memory_facts(record_path, status, valid_from DESC, id);
CREATE INDEX memory_facts_type_status
  ON memory_facts(type, status, valid_from DESC, id);
CREATE INDEX memory_facts_record_norm
  ON memory_facts(record_path, status, normalized_fact);
CREATE TABLE memory_fact_evidence (
  fact_id TEXT NOT NULL REFERENCES memory_facts(id),
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','sleep')),
  role TEXT NOT NULL CHECK(role IN ('owner','wivyn','system')),
  quote TEXT NOT NULL,
  start INTEGER NOT NULL DEFAULT 0,
  end INTEGER NOT NULL DEFAULT 0 CHECK(end >= start),
  attestation TEXT NOT NULL DEFAULT 'direct' CHECK(attestation IN ('direct','inherited')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(fact_id, conversation_id, request_id, role, start)
);
CREATE INDEX memory_fact_evidence_turn
  ON memory_fact_evidence(conversation_id, request_id);
CREATE TABLE memory_record_evidence (
  record_path TEXT NOT NULL REFERENCES memory_records(path),
  field TEXT NOT NULL CHECK(field IN ('record','name','alias','goal','lifecycle','summary')),
  value TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(record_path, field, value, conversation_id, request_id)
);
CREATE INDEX memory_record_evidence_turn
  ON memory_record_evidence(conversation_id, request_id);
CREATE TABLE tombstones (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('turns')),
  spans TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
${APPLIED_SCHEMA}
CREATE VIRTUAL TABLE memory_facts_fts USING fts5(
  record_path,
  record_name,
  record_aliases,
  fact,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE memory_facts_bi USING fts5(
  record_meta,
  fact_bi,
  tokenize = 'unicode61'
);
CREATE VIRTUAL TABLE memory_facts_fts_vocab USING fts5vocab(memory_facts_fts, 'instance');
CREATE VIRTUAL TABLE memory_facts_bi_vocab USING fts5vocab(memory_facts_bi, 'instance');`;

const config = (keys: string[], columns: string): RowTable => ({ keys, columns: columns.split(' ') });
export const memoryTables = {
  memory_records: config(
    ['path'],
    'path type slug name entity_kind aliases goal lifecycle_status summary created_at updated_at',
  ),
  memory_facts: config(
    ['id'],
    'id record_path type fact normalized_fact tokens_json fact_date valid_from valid_until status superseded_by provenance_origin source confidence scope created_at updated_at forgotten_at forget_reason',
  ),
  memory_fact_evidence: config(
    ['fact_id', 'conversation_id', 'request_id', 'role', 'start'],
    'fact_id conversation_id request_id provenance_origin role quote start end attestation created_at',
  ),
  memory_record_evidence: config(
    ['record_path', 'field', 'value', 'conversation_id', 'request_id'],
    'record_path field value conversation_id request_id created_at',
  ),
  tombstones: config(['id'], 'id scope spans created_at'),
};

export const memoryOp = (
  table: keyof typeof memoryTables,
  after: MindValue,
  before: MindValue = null,
): Op => {
  const row = (after ?? before) as Record<string, MindValue>;
  return {
    module: 'memory',
    op: table,
    id: JSON.stringify(memoryTables[table].keys.map(k => row[k])),
    before,
    after,
  };
};

export async function openMemoryStore(directory: string, now: () => number) {
  const db = await openMindStore(join(directory, 'memory.sqlite'), [TYPED_MEMORY_SCHEMA]);
  const listeners = new Set<(ops: readonly Op[]) => void>();
  function update(ops: readonly Op[]) {
    for (const listener of listeners) listener(ops);
  }
  const base = await rowParticipant(db, 'memory', memoryTables, now, update, true);
  base.participant.onRewind = (turns, mode) => {
    if (mode !== 'remember' || !turns.length) return [];
    const rows = db.prepare(`
      WITH targets AS (SELECT json_extract(value,'$.conversationId') AS c,
                              json_extract(value,'$.requestId') AS r FROM json_each(?))
      SELECT f.* FROM memory_facts f JOIN memory_fact_evidence e ON e.fact_id=f.id
      LEFT JOIN targets ON c=e.conversation_id AND r=e.request_id
      WHERE e.attestation='direct' GROUP BY f.id HAVING count(*)=count(c)
    `).all(JSON.stringify(turns));
    return rows.map(row => memoryOp('memory_facts',
      { ...row, confidence: Number(row.confidence) * 0.7, updated_at: now() } as MindValue, row as MindValue));
  };
  attachMemoryValidation(db, base.participant);
  db.function('cjk_bigrams', { deterministic: true }, text => bigrams(String(text)));
  const existingTypedTriggers = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN ('memory_facts_index_delete','memory_facts_index_insert','memory_facts_index_update','memory_records_index_update')",
      )
      .get()!.n,
  );
  if (existingTypedTriggers < 4) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS memory_facts_index_delete AFTER DELETE ON memory_facts BEGIN
      DELETE FROM memory_facts_fts WHERE rowid=old.rowid;
      DELETE FROM memory_facts_bi WHERE rowid=old.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS memory_facts_index_insert AFTER INSERT ON memory_facts BEGIN
      INSERT INTO memory_facts_fts(rowid,record_path,record_name,record_aliases,fact)
        SELECT new.rowid,r.path,r.name,r.aliases,new.fact FROM memory_records r WHERE r.path=new.record_path;
      INSERT INTO memory_facts_bi(rowid,record_meta,fact_bi)
        SELECT new.rowid,cjk_bigrams(r.path||' '||r.name||' '||r.aliases),cjk_bigrams(new.fact)
        FROM memory_records r WHERE r.path=new.record_path;
    END;
    CREATE TRIGGER IF NOT EXISTS memory_facts_index_update AFTER UPDATE OF fact,record_path ON memory_facts BEGIN
      DELETE FROM memory_facts_fts WHERE rowid=old.rowid;
      DELETE FROM memory_facts_bi WHERE rowid=old.rowid;
      INSERT INTO memory_facts_fts(rowid,record_path,record_name,record_aliases,fact)
        SELECT new.rowid,r.path,r.name,r.aliases,new.fact FROM memory_records r WHERE r.path=new.record_path;
      INSERT INTO memory_facts_bi(rowid,record_meta,fact_bi)
        SELECT new.rowid,cjk_bigrams(r.path||' '||r.name||' '||r.aliases),cjk_bigrams(new.fact)
        FROM memory_records r WHERE r.path=new.record_path;
    END;
    CREATE TRIGGER IF NOT EXISTS memory_records_index_update AFTER UPDATE OF name,aliases ON memory_records
      WHEN new.name<>old.name OR new.aliases<>old.aliases BEGIN
      DELETE FROM memory_facts_fts WHERE rowid IN (SELECT rowid FROM memory_facts WHERE record_path=new.path);
      DELETE FROM memory_facts_bi WHERE rowid IN (SELECT rowid FROM memory_facts WHERE record_path=new.path);
      INSERT INTO memory_facts_fts(rowid,record_path,record_name,record_aliases,fact)
        SELECT f.rowid,new.path,new.name,new.aliases,f.fact FROM memory_facts f WHERE f.record_path=new.path;
      INSERT INTO memory_facts_bi(rowid,record_meta,fact_bi)
        SELECT f.rowid,cjk_bigrams(new.path||' '||new.name||' '||new.aliases),cjk_bigrams(f.fact)
        FROM memory_facts f WHERE f.record_path=new.path;
    END;`);
  }
  let unconsolidatedStmt: ReturnType<typeof db.prepare> | undefined;
  return {
    db,
    participant: base.participant,
    onChange(listener: (ops: readonly Op[]) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unconsolidated(at: number, since = -1) {
      unconsolidatedStmt ??= db.prepare(
        "SELECT count(*) AS pressure FROM memory_facts WHERE status='active' AND created_at<=? AND created_at>?",
      );
      return Number(unconsolidatedStmt.get(at, since)!.pressure);
    },
    blocked(turns: readonly { conversationId: string; requestId: string }[]): boolean {
      const tombstones = db.prepare("SELECT spans FROM tombstones WHERE scope='turns'").all();
      return tombstones.some(row =>
        (JSON.parse(String(row.spans)) as [string, string][]).some(([conversationId, requestId]) =>
          turns.some(turn => turn.conversationId === conversationId && turn.requestId === requestId),
        ),
      );
    },
    close() {
      db.close();
    },
  };
}

export type MemoryStore = Awaited<ReturnType<typeof openMemoryStore>>;
