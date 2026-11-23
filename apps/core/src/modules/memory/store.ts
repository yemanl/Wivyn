import { MEMORY_VIEW_SCHEMA } from './views.js';
import { join } from 'node:path';
import { APPLIED_SCHEMA, openMindStore } from '../../runtime/mind-store.js';
import { rowParticipant, type RowTable } from '../../runtime/mind-rows.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { bigrams, TriggerIndex } from './lexical.js';
import type { MemoryNode } from './types.js';

export const MEMORY_SCHEMA = `CREATE TABLE nodes (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('episode','concept','belief','procedure')),
 title TEXT NOT NULL, content TEXT NOT NULL, when_to_recall TEXT NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('told','observed','inferred','reflected')),
 confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
 valence REAL NOT NULL CHECK(valence BETWEEN -1 AND 1), arousal REAL NOT NULL CHECK(arousal BETWEEN -1 AND 1),
 salience REAL NOT NULL CHECK(salience BETWEEN 0 AND 1), scope TEXT,
 status TEXT NOT NULL CHECK(status IN ('active','superseded','archived')), superseded_by TEXT REFERENCES nodes(id),
 rewound INTEGER NOT NULL CHECK(rewound IN (0,1)), valid_from INTEGER, valid_until INTEGER, created_at INTEGER NOT NULL, expired_at INTEGER,
 access_count INTEGER NOT NULL CHECK(access_count>=0), recent_access TEXT NOT NULL CHECK(json_valid(recent_access)), generation INTEGER NOT NULL CHECK(generation>=0)
);
CREATE TRIGGER episode_immutable BEFORE UPDATE OF title,content,when_to_recall,kind ON nodes
 WHEN old.kind='episode' AND (new.title<>old.title OR new.content<>old.content OR new.when_to_recall<>old.when_to_recall OR new.kind<>old.kind)
 BEGIN SELECT RAISE(ABORT,'episode_immutable'); END;
CREATE TABLE edges (src TEXT REFERENCES nodes(id), dst TEXT REFERENCES nodes(id), kind TEXT NOT NULL CHECK(kind IN ('evokes','caused_by','refines','contradicts','relates_to','similar_cue','co_activated')), weight REAL NOT NULL CHECK(weight>=0 AND weight<=1), updated_at INTEGER NOT NULL, PRIMARY KEY(src,dst,kind)) WITHOUT ROWID;
CREATE TABLE triggers (term TEXT NOT NULL CHECK(length(term)>0), node_id TEXT REFERENCES nodes(id), PRIMARY KEY(term,node_id)) WITHOUT ROWID;
CREATE TABLE evidence (node_id TEXT REFERENCES nodes(id), conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','wivyn')), quote TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL CHECK(end>=start), PRIMARY KEY(node_id,conversation_id,request_id,role,start));
CREATE TABLE cue_embeddings (node_id TEXT PRIMARY KEY REFERENCES nodes(id), model TEXT NOT NULL, dims INTEGER NOT NULL, vector BLOB NOT NULL, text_hash BLOB NOT NULL);
CREATE TABLE tombstones (id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('node','turns','reflection')), spans TEXT NOT NULL, simhash BLOB, created_at INTEGER NOT NULL);
${APPLIED_SCHEMA}
CREATE VIRTUAL TABLE nodes_fts USING fts5(title,when_to_recall,content,tokenize='trigram');
CREATE VIRTUAL TABLE nodes_bi USING fts5(cue,body,tokenize='unicode61');`;
const config = (keys: string[], columns: string): RowTable => ({ keys, columns: columns.split(' ') });
export const memoryTables = {
  evidence_order: config(['conversation_id', 'request_id'], 'conversation_id request_id entry'),
  nodes: config(
    ['id'],
    'id kind title content when_to_recall source confidence valence arousal salience scope status superseded_by rewound valid_from valid_until created_at expired_at access_count recent_access generation',
  ),
  edges: config(['src', 'dst', 'kind'], 'src dst kind weight updated_at'),
  triggers: config(['term', 'node_id'], 'term node_id'),
  evidence: config(
    ['node_id', 'conversation_id', 'request_id', 'role', 'start'],
    'node_id conversation_id request_id role quote start end',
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
export function nodeFromRow(row: Record<string, unknown>): MemoryNode {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()),
      k === 'rewound' ? Boolean(v) : k === 'recent_access' ? JSON.parse(String(v)) : v,
    ]),
  ) as MemoryNode;
}
export async function openMemoryStore(directory: string, now: () => number) {
  const db = await openMindStore(join(directory, 'memory.sqlite'), [
    MEMORY_SCHEMA,
    `CREATE TABLE evidence_order(conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, entry INTEGER NOT NULL, PRIMARY KEY(conversation_id,request_id));`,
    'ALTER TABLE tombstones DROP COLUMN simhash;',
    'CREATE INDEX cue_edges_kind ON edges(kind,src); CREATE INDEX cue_vectors_model ON cue_embeddings(model,node_id);',
    'CREATE TRIGGER nodes_cue_delete AFTER DELETE ON nodes BEGIN DELETE FROM cue_embeddings WHERE node_id=old.id; END;',
    MEMORY_VIEW_SCHEMA,
    "CREATE VIRTUAL TABLE nodes_fts_vocab USING fts5vocab(nodes_fts,'instance'); CREATE VIRTUAL TABLE nodes_bi_vocab USING fts5vocab(nodes_bi,'instance');",
    'CREATE INDEX nodes_archive ON nodes(status,created_at,id);',
  ]);
  const triggers = new TriggerIndex();
  const nodeTerms = new Map<string, Set<string>>();
  const nodeMetadata = db.prepare('SELECT created_at,status FROM nodes WHERE id=?');
  function indexTerm(term: string, id: string, present: boolean) {
    const terms = nodeTerms.get(id) ?? new Set<string>();
    if (present) {
      terms.add(term);
      nodeTerms.set(id, terms);
    } else {
      terms.delete(term);
      if (!terms.size) nodeTerms.delete(id);
    }
    const node = present ? nodeMetadata.get(id) : undefined;
    triggers.update(term, id, present && node?.status === 'active', Number(node?.created_at ?? 0));
  }
  const listeners = new Set<(ops: readonly Op[]) => void>();
  function update(ops: readonly Op[]) {
    let changed = false;
    for (const op of ops) {
      if (op.op === 'triggers') {
        const row = (op.after ?? op.before) as Record<string, string>;
        indexTerm(row.term!, row.node_id!, op.after !== null);
        changed = true;
      } else if (op.op === 'nodes') {
        const before = op.before as Record<string, unknown> | null,
          after = op.after as Record<string, unknown> | null;
        if (before?.created_at === after?.created_at && before?.status === after?.status) continue;
        const id = String((after ?? before)!.id);
        for (const term of nodeTerms.get(id) ?? []) {
          triggers.update(term, id, after?.status === 'active', Number(after?.created_at ?? 0));
          changed = true;
        }
      }
    }
    if (changed) triggers.build();
    for (const listener of listeners) listener(ops);
  }
  for (const row of db.prepare('SELECT * FROM triggers').all())
    indexTerm(String(row.term), String(row.node_id), true);
  triggers.build();
  const base = await rowParticipant(db, 'memory', memoryTables, now, update, true);
  const apply = base.participant.apply,
    conflicts = base.participant.conflicts;
  // Immutable historical vector rows are retired derivations; new proposals still reject the unknown operation.
  base.participant.apply = record =>
    apply({ ...record, ops: record.ops.filter(op => op.op !== 'cue_embeddings') });
  base.participant.conflicts = record =>
    conflicts({ ...record, ops: record.ops.filter(op => op.op !== 'cue_embeddings') });
  db.exec(`CREATE TRIGGER IF NOT EXISTS nodes_index_delete AFTER DELETE ON nodes BEGIN
    DELETE FROM nodes_fts WHERE rowid=old.rowid; DELETE FROM nodes_bi WHERE rowid=old.rowid; END;`);
  // The SQL function keeps derived indexes in the same transaction, including validation savepoints.
  db.function('cjk_bigrams', { deterministic: true }, text => bigrams(String(text)));
  db.exec(`CREATE TRIGGER IF NOT EXISTS nodes_index_insert AFTER INSERT ON nodes BEGIN
    INSERT INTO nodes_fts(rowid,title,when_to_recall,content) VALUES(new.rowid,new.title,new.when_to_recall,new.content);
    INSERT INTO nodes_bi(rowid,cue,body) VALUES(new.rowid,cjk_bigrams(new.title||' '||new.when_to_recall),cjk_bigrams(new.content)); END;
    CREATE TRIGGER IF NOT EXISTS nodes_index_update AFTER UPDATE ON nodes BEGIN
    DELETE FROM nodes_fts WHERE rowid=old.rowid; DELETE FROM nodes_bi WHERE rowid=old.rowid;
    INSERT INTO nodes_fts(rowid,title,when_to_recall,content) VALUES(new.rowid,new.title,new.when_to_recall,new.content);
    INSERT INTO nodes_bi(rowid,cue,body) VALUES(new.rowid,cjk_bigrams(new.title||' '||new.when_to_recall),cjk_bigrams(new.content)); END;`);
  const nodes = (ids: readonly string[]) =>
    ids.flatMap(id => {
      const row = db.prepare('SELECT * FROM nodes WHERE id=?').get(id);
      return row ? [nodeFromRow(row)] : [];
    });
  const lexical = lexicalQuery(db);
  return {
    db,
    participant: base.participant,
    triggers,
    nodes,
    lexical,
    onChange(listener: (ops: readonly Op[]) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unconsolidated(at: number, since = -1) {
      return Number(
        db
          .prepare(
            "SELECT coalesce(sum(salience),0) AS pressure FROM nodes WHERE kind='episode' AND status='active' AND created_at<=? AND created_at>?",
          )
          .get(at, since)!.pressure,
      );
    },
    close() {
      db.close();
    },
  };
}
export const lexicalLimits = Object.freeze({ hits: 128, terms: 32 });
export function lexicalQuery(db: import('node:sqlite').DatabaseSync) {
  const frequencies = {
    nodes_fts: db.prepare(
      `SELECT count(*) AS n FROM (SELECT DISTINCT doc FROM nodes_fts_vocab WHERE term=? LIMIT ${lexicalLimits.hits + 1})`,
    ),
    nodes_bi: db.prepare(
      `SELECT count(*) AS n FROM (SELECT DISTINCT doc FROM nodes_bi_vocab WHERE term=? LIMIT ${lexicalLimits.hits + 1})`,
    ),
  };
  function lexical(text: string, limit = 64) {
    const scores = new Map<string, number>();
    const terms = [...new Set(text.match(/[\p{L}\p{N}_]+/gu) ?? [])];
    const candidates = [
      ...terms.filter(t => [...t].length >= 3).map(term => ({ table: 'nodes_fts' as const, term })),
      ...bigrams(text)
        .split(' ')
        .filter(Boolean)
        .map(term => ({ table: 'nodes_bi' as const, term })),
    ]
      .map((candidate, order) => {
        const chars = [...candidate.term.toLowerCase()];
        const tokens =
          candidate.table === 'nodes_fts'
            ? chars.slice(2).map((_, i) => chars.slice(i, i + 3).join(''))
            : [candidate.term.toLowerCase()];
        // An intersection cannot exceed its rarest posting list; vocab follows SQLite transactions.
        let count = lexicalLimits.hits + 1;
        for (const token of tokens) {
          count = Math.min(count, Number(frequencies[candidate.table].get(token)?.n ?? 0));
          if (!count) break;
        }
        return { ...candidate, count, order };
      })
      .sort((a, b) => a.count - b.count);
    let hits = 0,
      selected = 0;
    const queries = { nodes_fts: [] as typeof candidates, nodes_bi: [] as typeof candidates };
    for (const candidate of candidates) {
      if (selected === lexicalLimits.terms) break;
      if (!candidate.count || hits + candidate.count > lexicalLimits.hits) continue;
      queries[candidate.table].push(candidate);
      hits += candidate.count;
      selected++;
    }
    for (const table of ['nodes_fts', 'nodes_bi'] as const) {
      const query = queries[table]
        .sort((a, b) => a.order - b.order)
        .map(candidate => `"${candidate.term.replaceAll('"', '""')}"`)
        .join(' OR ');
      if (!query) continue;
      const weights = table === 'nodes_fts' ? '2,2,1' : '2,1';
      // Keep bounded FTS postings outermost even when node status indexes look cheaper to SQLite.
      for (const row of db
        .prepare(
          `SELECT n.id,bm25(${table},${weights}) AS rank FROM ${table} CROSS JOIN nodes n ON n.rowid=${table}.rowid WHERE ${table} MATCH ? AND n.status='active' ORDER BY rank,n.id LIMIT ?`,
        )
        .all(query, limit))
        scores.set(String(row.id), (scores.get(String(row.id)) ?? 0) + 1);
    }
    return scores;
  }
  return lexical;
}
export type MemoryStore = Awaited<ReturnType<typeof openMemoryStore>>;
