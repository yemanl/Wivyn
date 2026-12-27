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
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','migration','sleep')),
  source TEXT NOT NULL
    CHECK(source IN ('told','observed','inferred','reflected','migrated')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  scope TEXT,
  legacy_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  forgotten_at INTEGER,
  forget_reason TEXT
);
CREATE INDEX memory_facts_record_status
  ON memory_facts(record_path, status, valid_from DESC, id);
CREATE INDEX memory_facts_type_status
  ON memory_facts(type, status, valid_from DESC, id);
CREATE INDEX memory_facts_dedup
  ON memory_facts(record_path, status, normalized_fact);
CREATE UNIQUE INDEX memory_facts_legacy_ref
  ON memory_facts(legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE TABLE memory_fact_evidence (
  fact_id TEXT NOT NULL REFERENCES memory_facts(id),
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provenance_origin TEXT NOT NULL
    CHECK(provenance_origin IN ('owner','backgroundTask','routine','pulse','internalFeedback','migration','sleep')),
  role TEXT NOT NULL CHECK(role IN ('owner','wivyn','system')),
  quote TEXT NOT NULL,
  start INTEGER NOT NULL DEFAULT 0,
  end INTEGER NOT NULL DEFAULT 0 CHECK(end >= start),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(fact_id, conversation_id, request_id, role, start)
);
CREATE INDEX memory_fact_evidence_turn
  ON memory_fact_evidence(conversation_id, request_id);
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
export const TYPED_MEMORY_PROVENANCE_SCHEMA = `CREATE TABLE memory_record_evidence (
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
CREATE TABLE memory_legacy_refs (
  legacy_ref TEXT PRIMARY KEY,
  fact_id TEXT,
  source_version TEXT,
  suppressed INTEGER NOT NULL DEFAULT 0 CHECK(suppressed IN (0,1)),
  updated_at INTEGER NOT NULL
);`;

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
  memory_records: config(
    ['path'],
    'path type slug name entity_kind aliases goal lifecycle_status summary created_at updated_at',
  ),
  memory_facts: config(
    ['id'],
    'id record_path type fact normalized_fact tokens_json fact_date valid_from valid_until status superseded_by provenance_origin source confidence scope legacy_ref created_at updated_at forgotten_at forget_reason',
  ),
  memory_fact_evidence: config(
    ['fact_id', 'conversation_id', 'request_id', 'role', 'start'],
    'fact_id conversation_id request_id provenance_origin role quote start end created_at',
  ),
  memory_record_evidence: config(
    ['record_path', 'field', 'value', 'conversation_id', 'request_id'],
    'record_path field value conversation_id request_id created_at',
  ),
  memory_legacy_refs: config(
    ['legacy_ref'],
    'legacy_ref fact_id source_version suppressed updated_at',
  ),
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
function parseRecentAccess(raw: unknown): number[] {
  if (typeof raw !== 'string') return raw as number[];
  const len = raw.length;
  if (len <= 2) return [];
  // Fast-path integer timestamp array like "[1700000000000]" or "[1700000000000,1700000001000]".
  if (raw.charCodeAt(0) === 91 && raw.charCodeAt(len - 1) === 93) {
    let num = 0;
    let hasDigit = false;
    let out: number[] | undefined;
    for (let i = 1; i < len - 1; i++) {
      const c = raw.charCodeAt(i);
      if (c >= 48 && c <= 57) {
        num = num * 10 + (c - 48);
        hasDigit = true;
      } else if (c === 44 && hasDigit) {
        if (!out) out = [num];
        else out.push(num);
        num = 0;
        hasDigit = false;
      } else if (c !== 32) {
        return JSON.parse(raw) as number[];
      }
    }
    if (hasDigit) {
      if (!out) return [num];
      out.push(num);
      return out;
    }
  }
  return JSON.parse(raw) as number[];
}

export const NODE_SELECT_SQL =
  'id,kind,title,content,when_to_recall,source,confidence,valence,arousal,salience,scope,status,superseded_by,rewound,valid_from,valid_until,created_at,expired_at,access_count,recent_access,generation';

export function nodeFromTuple(t: readonly unknown[]): MemoryNode {
  return {
    id: t[0] as string,
    kind: t[1] as MemoryNode['kind'],
    title: t[2] as string,
    content: t[3] as string,
    whenToRecall: t[4] as string,
    source: t[5] as MemoryNode['source'],
    confidence: t[6] as number,
    valence: t[7] as number,
    arousal: t[8] as number,
    salience: t[9] as number,
    scope: (t[10] ?? null) as string | null,
    status: t[11] as MemoryNode['status'],
    supersededBy: (t[12] ?? null) as string | null,
    rewound: Boolean(t[13]),
    validFrom: (t[14] ?? null) as number | null,
    validUntil: (t[15] ?? null) as number | null,
    createdAt: t[16] as number,
    expiredAt: (t[17] ?? null) as number | null,
    accessCount: t[18] as number,
    recentAccess: parseRecentAccess(t[19]),
    generation: t[20] as number,
  };
}

export function nodeFromRow(row: Record<string, unknown>): MemoryNode {
  const scope = row.scope;
  const supersededBy = row.superseded_by;
  const validFrom = row.valid_from;
  const validUntil = row.valid_until;
  const expiredAt = row.expired_at;
  return {
    id: row.id as string,
    kind: row.kind as MemoryNode['kind'],
    title: row.title as string,
    content: row.content as string,
    whenToRecall: row.when_to_recall as string,
    source: row.source as MemoryNode['source'],
    confidence: row.confidence as number,
    valence: row.valence as number,
    arousal: row.arousal as number,
    salience: row.salience as number,
    scope: (scope === undefined ? null : scope) as string | null,
    status: row.status as MemoryNode['status'],
    supersededBy: (supersededBy === undefined ? null : supersededBy) as string | null,
    rewound: Boolean(row.rewound),
    validFrom: (validFrom === undefined ? null : validFrom) as number | null,
    validUntil: (validUntil === undefined ? null : validUntil) as number | null,
    createdAt: row.created_at as number,
    expiredAt: (expiredAt === undefined ? null : expiredAt) as number | null,
    accessCount: row.access_count as number,
    recentAccess: parseRecentAccess(row.recent_access),
    generation: row.generation as number,
  };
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
    TYPED_MEMORY_SCHEMA,
    TYPED_MEMORY_PROVENANCE_SCHEMA,
  ]);
  const triggers = new TriggerIndex();
  let nodeTerms: Map<string, Set<string>> | null = null;
  let nodeMetadataStmt: ReturnType<typeof db.prepare> | undefined;
  function ensureNodeTerms(): Map<string, Set<string>> {
    if (!nodeTerms) {
      nodeTerms = new Map<string, Set<string>>();
      const stmt = db.prepare('SELECT term, node_id FROM triggers');
      stmt.setReturnArrays(true);
      for (const tuple of stmt.iterate() as IterableIterator<[string, string]>) {
        const id = tuple[1];
        let set = nodeTerms.get(id);
        if (!set) {
          set = new Set<string>();
          nodeTerms.set(id, set);
        }
        set.add(tuple[0]);
      }
    }
    return nodeTerms;
  }
  function indexTerm(term: string, id: string, present: boolean) {
    const map = ensureNodeTerms();
    const terms = map.get(id) ?? new Set<string>();
    if (present) {
      terms.add(term);
      map.set(id, terms);
    } else {
      terms.delete(term);
      if (!terms.size) map.delete(id);
    }
    if (!nodeMetadataStmt) nodeMetadataStmt = db.prepare('SELECT created_at,status FROM nodes WHERE id=?');
    const node = present ? nodeMetadataStmt.get(id) : undefined;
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
        const terms = ensureNodeTerms().get(id);
        if (terms) {
          for (const term of terms) {
            triggers.update(term, id, after?.status === 'active', Number(after?.created_at ?? 0));
            changed = true;
          }
        }
      }
    }
    if (changed) triggers.build();
    for (const listener of listeners) listener(ops);
  }
  // Single JOIN with tuple rows loads active trigger terms directly without N+1 queries or null-proto objects.
  {
    const loadTriggersStmt = db.prepare(
      "SELECT t.term, t.node_id, n.created_at FROM triggers t JOIN nodes n ON n.id = t.node_id WHERE n.status = 'active'",
    );
    loadTriggersStmt.setReturnArrays(true);
    for (const row of loadTriggersStmt.iterate() as IterableIterator<[string, string, number]>) {
      triggers.bulkAdd(row[0], row[1], row[2]);
    }
  }
  const base = await rowParticipant(db, 'memory', memoryTables, now, update, true);
  const apply = base.participant.apply,
    conflicts = base.participant.conflicts,
    validate = base.participant.validate;
  // Immutable historical vector rows are retired derivations; new proposals still reject the unknown operation.
  base.participant.apply = record =>
    apply({ ...record, ops: record.ops.filter(op => op.op !== 'cue_embeddings') });
  const loadTombstonedTurns = (): Set<string> => {
    const out = new Set<string>();
    for (const row of db.prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'").all()) {
      try {
        const spans = JSON.parse(String(row.spans)) as [string, string][];
        for (const [c, r] of spans) out.add(JSON.stringify([c, r]));
      } catch {
        // Ignore malformed span rows.
      }
    }
    return out;
  };
  base.participant.conflicts = record => {
    const filtered = record.ops.filter(op => op.op !== 'cue_embeddings');
    const baseConflicts = conflicts({ ...record, ops: filtered });
    const tombstonedTurns = loadTombstonedTurns();
    const extra: { op: Op; reason: string }[] = [];
    const seen = new Set(baseConflicts.map(r => `${r.op.module}:${r.op.op}:${r.op.id}:${r.reason}`));
    const pushConflict = (op: Op, reason: string) => {
      const k = `${op.module}:${op.op}:${op.id}:${reason}`;
      if (!seen.has(k)) {
        seen.add(k);
        extra.push({ op, reason });
      }
    };

    const isTombstonedRow = (row: Record<string, MindValue> | null): boolean => {
      if (!row) return false;
      return tombstonedTurns.has(JSON.stringify([String(row.conversation_id ?? ''), String(row.request_id ?? '')]));
    };

    // Track non-tombstoned evidence rows being restored in this revert candidate.
    const restoredFactEvidence = new Map<string, Record<string, MindValue>[]>();
    for (const op of filtered) {
      if (op.module !== 'memory') continue;
      if (op.op === 'tombstones' && op.after !== null && op.before === null) {
        const scope = String((op.after as Record<string, MindValue>).scope ?? '');
        const isIrreversibleErasure =
          record.kind === 'forget' ||
          record.origin === 'rewind' ||
          filtered.some(
            other =>
              other.op === 'memory_facts' ||
              other.op === 'memory_fact_evidence' ||
              other.op === 'memory_records' ||
              other.op === 'memory_record_evidence',
          );
        if (scope !== 'reflection' && isIrreversibleErasure) {
          pushConflict(op, 'tombstone_irreversible');
        }
        continue;
      }
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence' || op.op === 'evidence') &&
        op.before !== null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const row = op.before as Record<string, MindValue>;
        if (isTombstonedRow(row)) {
          pushConflict(op, 'forgotten_evidence');
        } else if (op.op === 'memory_fact_evidence') {
          const fid = String(row.fact_id ?? '');
          const list = restoredFactEvidence.get(fid) ?? [];
          list.push(row);
          restoredFactEvidence.set(fid, list);
        }
      }
    }

    // Prevent reverting a fact deletion (or erase compensation) if the fact would be resurrected without
    // non-tombstoned evidence (or without owner support for protected types, #14).
    const resurrectedRecordPaths = new Set<string>();
    for (const op of filtered) {
      if (op.module !== 'memory') continue;
      if (
        op.op === 'memory_facts' &&
        op.before !== null &&
        op.after === null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const beforeRow = op.before as Record<string, MindValue>;
        const fid = String(beforeRow.id ?? '');
        const fType = String(beforeRow.type ?? '');
        const dbEv = db
          .prepare('SELECT conversation_id, request_id, provenance_origin, role FROM memory_fact_evidence WHERE fact_id=?')
          .all(fid) as Record<string, MindValue>[];
        const allValidEv = [
          ...dbEv.filter(ev => !isTombstonedRow(ev)),
          ...(restoredFactEvidence.get(fid) ?? []),
        ];
        const isProtected = fType === 'user_profile' || fType === 'behavior';
        const hasValidSupport = isProtected
          ? allValidEv.some(
              ev =>
                (String(ev.provenance_origin) === 'owner' && String(ev.role) === 'owner') ||
                (String(ev.provenance_origin) === 'migration' &&
                  (String(ev.role) === 'owner' || String(ev.role) === 'system')),
            )
          : allValidEv.length > 0;
        if (!hasValidSupport) {
          pushConflict(op, 'forgotten_evidence');
        } else {
          resurrectedRecordPaths.add(String(beforeRow.record_path ?? ''));
        }
      } else if (
        op.op === 'nodes' &&
        op.before !== null &&
        op.after === null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const nodeId = String((op.before as Record<string, MindValue>).id ?? '');
        const hadTombstonedEv = filtered.some(
          evOp =>
            evOp.module === 'memory' &&
            evOp.op === 'evidence' &&
            evOp.before !== null &&
            typeof evOp.before === 'object' &&
            !Array.isArray(evOp.before) &&
            String((evOp.before as Record<string, MindValue>).node_id) === nodeId &&
            isTombstonedRow(evOp.before as Record<string, MindValue>),
        );
        if (hadTombstonedEv) {
          pushConflict(op, 'forgotten_evidence');
        }
      }
    }

    for (const op of filtered) {
      if (
        op.module === 'memory' &&
        op.op === 'memory_records' &&
        op.before !== null &&
        op.after === null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const recPath = String((op.before as Record<string, MindValue>).path ?? '');
        const hadTombstonedRecEv = filtered.some(
          evOp =>
            evOp.module === 'memory' &&
            evOp.op === 'memory_record_evidence' &&
            evOp.before !== null &&
            typeof evOp.before === 'object' &&
            !Array.isArray(evOp.before) &&
            String((evOp.before as Record<string, MindValue>).record_path) === recPath &&
            isTombstonedRow(evOp.before as Record<string, MindValue>),
        );
        const hasSurvivingFacts =
          resurrectedRecordPaths.has(recPath) ||
          Boolean(db.prepare('SELECT 1 FROM memory_facts WHERE record_path=? LIMIT 1').get(recPath));
        if (hadTombstonedRecEv && !hasSurvivingFacts) {
          pushConflict(op, 'forgotten_evidence');
        }
      }
    }

    return extra.length ? [...baseConflicts, ...extra] : baseConflicts;
  };
  base.participant.validate = (ops, context) => {
    const provenanceRejected: { op: Op; reason: string }[] = [];
    const ownerProvenance = new Set(['owner', 'migration']);
    const protectedTypes = new Set(['user_profile', 'behavior']);
    const isErasureChangeset = ops.some(
      op =>
        op.module === 'memory' &&
        op.op === 'tombstones' &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after) &&
        String((op.after as Record<string, MindValue>).scope ?? '') !== 'reflection',
    );
    const tombstonedTurns = loadTombstonedTurns();
    for (const op of ops) {
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after)
      ) {
        const row = op.after as Record<string, MindValue>;
        if (
          tombstonedTurns.has(
            JSON.stringify([String(row.conversation_id ?? ''), String(row.request_id ?? '')]),
          )
        ) {
          provenanceRejected.push({ op, reason: 'forgotten_evidence' });
        }
      }
    }
    const supersededOwnerTargets = new Set<string>();
    for (const op of ops) {
      if (op.op !== 'memory_facts' || op.before === null || op.after === null) continue;
      const before = op.before as Record<string, MindValue>;
      const after = op.after as Record<string, MindValue>;
      if (
        protectedTypes.has(String(before.type)) &&
        ownerProvenance.has(String(before.provenance_origin)) &&
        after.status === 'superseded' &&
        typeof after.superseded_by === 'string'
      ) {
        supersededOwnerTargets.add(after.superseded_by);
      }
    }
    for (const op of ops) {
      if (op.op !== 'memory_facts' || op.after === null || typeof op.after !== 'object' || Array.isArray(op.after))
        continue;
      const after = op.after as Record<string, MindValue>;
      const before =
        op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)
          ? (op.before as Record<string, MindValue>)
          : null;
      const type = String(after.type ?? '');
      const origin = String(after.provenance_origin ?? '');
      if (protectedTypes.has(type)) {
        if (context.origin === 'explore') {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (!ownerProvenance.has(origin)) {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (before !== null && ownerProvenance.has(String(before.provenance_origin ?? '')) && origin !== String(before.provenance_origin)) {
          provenanceRejected.push({ op, reason: 'provenance_downgrade_forbidden' });
          continue;
        }
        if (context.origin === 'sleep' && before === null && !supersededOwnerTargets.has(String(after.id ?? ''))) {
          // Allow sleep conservative promotion only when backed by an existing owner-evidenced legacy node.
          const legacyRef = typeof after.legacy_ref === 'string' ? after.legacy_ref : null;
          let ownerLegacy = false;
          if (legacyRef?.startsWith('node:')) {
            const nodeId = legacyRef.slice('node:'.length);
            const legacyNode = db
              .prepare("SELECT id FROM nodes WHERE id=? AND status='active' AND rewound=0")
              .get(nodeId);
            const evRows = legacyNode
              ? (db.prepare('SELECT conversation_id, request_id, role FROM evidence WHERE node_id=?').all(nodeId) as {
                  conversation_id: string;
                  request_id: string;
                  role: string;
                }[])
              : [];
            const hasOwnerEv = evRows.some(e => e.role === 'owner');
            const anyTombstoned =
              hasOwnerEv &&
              db
                .prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'")
                .all()
                .some(row => {
                  const spans = JSON.parse(String(row.spans)) as [string, string][];
                  return evRows.some(ev =>
                    spans.some(([c, r]) => c === ev.conversation_id && r === ev.request_id),
                  );
                });
            ownerLegacy = hasOwnerEv && !anyTombstoned;
          }
          if (!ownerLegacy) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
        }
      } else {
        if (
          before !== null &&
          ownerProvenance.has(String(before.provenance_origin ?? '')) &&
          context.origin === 'explore'
        ) {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (!isErasureChangeset && before !== null && String(before.provenance_origin ?? '') === 'owner' && origin !== 'owner') {
          provenanceRejected.push({ op, reason: 'provenance_downgrade_forbidden' });
          continue;
        }
      }
    }
    const baseRejected = validate(ops, context);
    if (!provenanceRejected.length) return baseRejected;
    const seen = new Set(baseRejected.map(r => `${r.op.op}:${r.op.id}:${r.reason}`));
    const merged = [...baseRejected];
    for (const r of provenanceRejected) {
      const key = `${r.op.op}:${r.op.id}:${r.reason}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(r);
      }
    }
    return merged;
  };
  // The SQL function keeps derived indexes in the same transaction, including validation savepoints.
  db.function('cjk_bigrams', { deterministic: true }, text => bigrams(String(text)));
  const existingTriggers = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN ('nodes_index_delete','nodes_index_insert','nodes_index_update')",
      )
      .get()!.n,
  );
  if (existingTriggers < 3) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS nodes_index_delete AFTER DELETE ON nodes BEGIN
      DELETE FROM nodes_fts WHERE rowid=old.rowid; DELETE FROM nodes_bi WHERE rowid=old.rowid; END;
      CREATE TRIGGER IF NOT EXISTS nodes_index_insert AFTER INSERT ON nodes BEGIN
      INSERT INTO nodes_fts(rowid,title,when_to_recall,content) VALUES(new.rowid,new.title,new.when_to_recall,new.content);
      INSERT INTO nodes_bi(rowid,cue,body) VALUES(new.rowid,cjk_bigrams(new.title||' '||new.when_to_recall),cjk_bigrams(new.content)); END;
      CREATE TRIGGER IF NOT EXISTS nodes_index_update AFTER UPDATE ON nodes BEGIN
      DELETE FROM nodes_fts WHERE rowid=old.rowid; DELETE FROM nodes_bi WHERE rowid=old.rowid;
      INSERT INTO nodes_fts(rowid,title,when_to_recall,content) VALUES(new.rowid,new.title,new.when_to_recall,new.content);
      INSERT INTO nodes_bi(rowid,cue,body) VALUES(new.rowid,cjk_bigrams(new.title||' '||new.when_to_recall),cjk_bigrams(new.content)); END;`);
  }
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
    CREATE TRIGGER IF NOT EXISTS memory_facts_index_update AFTER UPDATE ON memory_facts BEGIN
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
  let nodeByIdPrepareRef: typeof db.prepare | undefined;
  let nodeByIdStmt: ReturnType<typeof db.prepare> | undefined;
  let unconsolidatedStmt: ReturnType<typeof db.prepare> | undefined;
  const nodes = (ids: readonly string[]) => {
    if (nodeByIdPrepareRef !== db.prepare || !nodeByIdStmt) {
      nodeByIdPrepareRef = db.prepare;
      nodeByIdStmt = db.prepare(`SELECT ${NODE_SELECT_SQL} FROM nodes WHERE id=?`);
      try {
        nodeByIdStmt.setReturnArrays(true);
      } catch {
        // Test harnesses may wrap StatementSync in a Proxy whose receiver rejects native setter calls.
      }
    }
    const out: MemoryNode[] = [];
    for (let i = 0; i < ids.length; i++) {
      const row = nodeByIdStmt.get(ids[i]!);
      if (row) out.push(Array.isArray(row) ? nodeFromTuple(row) : nodeFromRow(row as Record<string, unknown>));
    }
    return out;
  };
  const lexical = lexicalQuery(db);
  return {
    db,
    participant: base.participant,
    triggers,
    nodes,
    lexical,
    lexicalIds: lexical.ids,
    onChange(listener: (ops: readonly Op[]) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    unconsolidated(at: number, since = -1) {
      unconsolidatedStmt ??= db.prepare(
        "SELECT coalesce(sum(salience),0) AS pressure FROM nodes WHERE kind='episode' AND status='active' AND created_at<=? AND created_at>?",
      );
      return Number(unconsolidatedStmt.get(at, since)!.pressure);
    },
    close() {
      db.close();
    },
  };
}
export const lexicalLimits = Object.freeze({ hits: 128, terms: 32 });
export function lexicalQuery(db: import('node:sqlite').DatabaseSync) {
  let freqFtsStmt: ReturnType<typeof db.prepare> | undefined;
  let freqBiStmt: ReturnType<typeof db.prepare> | undefined;
  const searchSql = {
    nodes_fts: `SELECT n.id,bm25(nodes_fts,2,2,1) AS rank FROM nodes_fts CROSS JOIN nodes n ON n.rowid=nodes_fts.rowid WHERE nodes_fts MATCH ? AND n.status='active' ORDER BY rank,n.id LIMIT ?`,
    nodes_bi: `SELECT n.id,bm25(nodes_bi,2,1) AS rank FROM nodes_bi CROSS JOIN nodes n ON n.rowid=nodes_bi.rowid WHERE nodes_bi MATCH ? AND n.status='active' ORDER BY rank,n.id LIMIT ?`,
  } as const;
  let searchPrepareRef: typeof db.prepare | undefined;
  let searchStmts: {
    nodes_fts?: ReturnType<typeof db.prepare>;
    nodes_bi?: ReturnType<typeof db.prepare>;
  } = {};
  function getSearchStmt(table: 'nodes_fts' | 'nodes_bi') {
    if (searchPrepareRef !== db.prepare) {
      searchPrepareRef = db.prepare;
      searchStmts = {};
    }
    let stmt = searchStmts[table];
    if (!stmt) {
      stmt = db.prepare(searchSql[table]);
      searchStmts[table] = stmt;
    }
    return stmt;
  }
  const epochStmt = db.prepare('SELECT total_changes() AS tc, data_version AS dv FROM pragma_data_version');
  epochStmt.setReturnArrays(true);
  let cachedTc = -1;
  let cachedDv = -1;
  const ftsFreqCache = new Map<string, number>();
  const biFreqCache = new Map<string, number>();
  const resultCache = new Map<string, readonly string[]>();

  function syncEpoch() {
    const [tc, dv] = epochStmt.get() as unknown as [number, number];
    if (tc !== cachedTc || dv !== cachedDv) {
      cachedTc = tc;
      cachedDv = dv;
      ftsFreqCache.clear();
      biFreqCache.clear();
      resultCache.clear();
    }
  }

  function tokenFreq(table: 'nodes_fts' | 'nodes_bi', token: string): number {
    const cache = table === 'nodes_fts' ? ftsFreqCache : biFreqCache;
    const hit = cache.get(token);
    if (hit !== undefined) return hit;
    let stmt: ReturnType<typeof db.prepare>;
    if (table === 'nodes_fts') {
      freqFtsStmt ??= db.prepare(
        `SELECT count(*) AS n FROM (SELECT DISTINCT doc FROM nodes_fts_vocab WHERE term=? LIMIT ${lexicalLimits.hits + 1})`,
      );
      stmt = freqFtsStmt;
    } else {
      freqBiStmt ??= db.prepare(
        `SELECT count(*) AS n FROM (SELECT DISTINCT doc FROM nodes_bi_vocab WHERE term=? LIMIT ${lexicalLimits.hits + 1})`,
      );
      stmt = freqBiStmt;
    }
    const n = Number(stmt.get(token)?.n ?? 0);
    if (cache.size >= 8192) cache.clear();
    cache.set(token, n);
    return n;
  }

  function lexicalIds(text: string, limit = 64): readonly string[] {
    syncEpoch();
    const cacheKey = `${limit}\0${text}`;
    const cached = resultCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const rawTerms = text.match(/[\p{L}\p{N}_]+/gu);
    const terms = rawTerms ? [...new Set(rawTerms)] : [];
    const candidates: { table: 'nodes_fts' | 'nodes_bi'; term: string; count: number; order: number }[] = [];
    let order = 0;

    for (let t = 0; t < terms.length; t++) {
      const term = terms[t]!;
      const lower = term.toLowerCase();
      const chars = [...lower];
      if (chars.length < 3) continue;
      let count = lexicalLimits.hits + 1;
      for (let i = 0; i <= chars.length - 3; i++) {
        const c = tokenFreq('nodes_fts', chars[i]! + chars[i + 1]! + chars[i + 2]!);
        if (c < count) count = c;
        if (!count) break;
      }
      candidates.push({ table: 'nodes_fts', term, count, order: order++ });
    }

    const biStr = bigrams(text);
    if (biStr) {
      const biTerms = biStr.split(' ');
      for (let b = 0; b < biTerms.length; b++) {
        const term = biTerms[b]!;
        const count = tokenFreq('nodes_bi', term.toLowerCase());
        candidates.push({ table: 'nodes_bi', term, count, order: order++ });
      }
    }

    candidates.sort((a, b) => a.count - b.count);
    let hits = 0,
      selected = 0;
    const ftsSelected: typeof candidates = [];
    const biSelected: typeof candidates = [];
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      if (selected === lexicalLimits.terms) break;
      if (!candidate.count || hits + candidate.count > lexicalLimits.hits) continue;
      if (candidate.table === 'nodes_fts') ftsSelected.push(candidate);
      else biSelected.push(candidate);
      hits += candidate.count;
      selected++;
    }

    const matchedIds: string[] = [];
    for (const [table, group] of [
      ['nodes_fts', ftsSelected],
      ['nodes_bi', biSelected],
    ] as const) {
      if (!group.length) continue;
      group.sort((a, b) => a.order - b.order);
      const query = group.map(c => `"${c.term.replaceAll('"', '""')}"`).join(' OR ');
      for (const row of getSearchStmt(table).all(query, limit)) {
        matchedIds.push(String(row.id));
      }
    }

    if (resultCache.size >= 256) resultCache.clear();
    resultCache.set(cacheKey, matchedIds);
    return matchedIds;
  }

  function lexical(text: string, limit = 64) {
    const matchedIds = lexicalIds(text, limit);
    const scores = new Map<string, number>();
    for (let i = 0; i < matchedIds.length; i++) {
      const id = matchedIds[i]!;
      scores.set(id, (scores.get(id) ?? 0) + 1);
    }
    return scores;
  }
  lexical.ids = lexicalIds;
  return lexical;
}
export type MemoryStore = Awaited<ReturnType<typeof openMemoryStore>>;
