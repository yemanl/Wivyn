import { rowMerkle } from './mind-merkle.js';
import { detectSecrets, sanitizeRowSecrets } from './mind-secrets.js';

export const REDACTED_TRIGGER_SENTINEL = '__redacted_triggers__';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { appliedThrough, applyOnce, canonical } from './mind-store.js';
import type { MindModule, MindParticipant, MindValue, Op, Rejection } from './mind.js';

export type RowTable = {
  keys: readonly string[];
  columns: readonly string[];
  blobs?: readonly string[];
  digest?: false | readonly string[];
};
export async function rowParticipant(
  db: DatabaseSync,
  name: MindModule,
  tables: Record<string, RowTable>,
  now: () => number,
  changed: (ops: readonly Op[]) => void = () => {},
  deferred = false,
) {
  const digestTables = Object.fromEntries(
    Object.entries(tables)
      .filter(([, config]) => config.digest !== false)
      .map(([name, config]) => [
        name,
        { ...config, columns: Array.isArray(config.digest) ? config.digest : config.columns },
      ]),
  );
  let merkle = rowMerkle(db, digestTables);
  const nullableCache = new Map<string, Set<string>>();
  function getNullable(tableName: string): Set<string> {
    let set = nullableCache.get(tableName);
    if (!set) {
      set = new Set(
        db
          .prepare(`PRAGMA table_info("${tableName.replaceAll('"', '""')}")`)
          .all()
          .filter(
            row =>
              Number(row.notnull) === 0 &&
              (row.dflt_value === null || String(row.dflt_value).toUpperCase() === 'NULL'),
          )
          .map(row => String(row.name)),
      );
      nullableCache.set(tableName, set);
    }
    return set;
  }

  const mismatch = (actual: Uint8Array) => {
    const row = db.prepare('SELECT seq,digest FROM applied ORDER BY seq DESC LIMIT 1').get();
    if (!row) return null;
    const expected = Buffer.from(row.digest as Uint8Array),
      value = Buffer.from(actual);
    // Scope tags distinguish schema/digest changes from evidence of an out-of-band write.
    if (!expected.subarray(0, -32).equals(value.subarray(0, -32))) return null;
    return expected.equals(value) ? null : { seq: Number(row.seq), expected, actual };
  };
  let initialization: Promise<ReturnType<typeof mismatch>> | undefined;
  const initialize = () => (initialization ??= merkle.rebuildAsync().then(mismatch));
  if (!deferred) await initialize();
  function table(op: Op) {
    const config = tables[op.op];
    if (!config) throw new Error('unknown_mind_operation');
    return config;
  }
  function key(op: Op): SQLInputValue[] {
    const config = table(op);
    const values: unknown = JSON.parse(op.id);
    if (
      !Array.isArray(values) ||
      values.length !== config.keys.length ||
      values.some(v => typeof v !== 'string' && typeof v !== 'number')
    )
      throw new Error('invalid_object_key');
    return values as SQLInputValue[];
  }
  type TableStmts = {
    select?: StatementSync;
    remove?: StatementSync;
    upsert?: StatementSync;
    selectSql: string;
    removeSql: string;
    upsertSql: string;
    colSet: Set<string>;
    blobs: Set<string>;
  };
  const stmts = new Map<string, TableStmts>();
  for (const [tableName, config] of Object.entries(tables)) {
    const whereClause = config.keys.map(k => `${k}=?`).join(' AND ');
    const updateCols = config.columns.filter(k => !config.keys.includes(k));
    const colList = config.columns.join(',');
    const placeholders = config.columns.map(() => '?').join(',');
    const conflictClause = updateCols.length
      ? `DO UPDATE SET ${updateCols.map(k => `${k}=excluded.${k}`).join(',')}`
      : 'DO NOTHING';
    stmts.set(tableName, {
      selectSql: `SELECT * FROM ${tableName} WHERE ${whereClause}`,
      removeSql: `DELETE FROM ${tableName} WHERE ${whereClause}`,
      upsertSql: `INSERT INTO ${tableName} (${colList}) VALUES (${placeholders}) ON CONFLICT (${config.keys.join(',')}) ${conflictClause}`,
      colSet: new Set(config.columns),
      blobs: new Set(config.blobs ?? []),
    });
  }

  function read(op: Op): MindValue {
    table(op);
    const keys = key(op);
    // Support secret-free purge of sensitive legacy triggers without journaling raw PII (#7).
    if (op.op === 'triggers' && keys[0] === REDACTED_TRIGGER_SENTINEL) {
      const rows = db.prepare('SELECT term FROM triggers WHERE node_id=?').all(keys[1]!) as { term: string }[];
      const hasSensitive = rows.some(r => detectSecrets(String(r.term)).length > 0);
      return hasSensitive ? ({ term: REDACTED_TRIGGER_SENTINEL, node_id: keys[1]! } as MindValue) : null;
    }
    const entry = stmts.get(op.op)!;
    if (!entry.select) entry.select = db.prepare(entry.selectSql);
    const row = entry.select.get(...keys);
    return row ? (row as MindValue) : null;
  }
  // Historical row images can omit appended nullable columns; their SQL meaning is NULL, never a new decision.
  function write(op: Op) {
    const config = table(op);
    const entry = stmts.get(op.op)!;
    const keys = key(op);
    if (op.after === null) {
      if (op.op === 'triggers' && keys[0] === REDACTED_TRIGGER_SENTINEL) {
        const rows = db.prepare('SELECT term FROM triggers WHERE node_id=?').all(keys[1]!) as { term: string }[];
        if (!entry.remove) entry.remove = db.prepare(entry.removeSql);
        for (const r of rows) {
          if (detectSecrets(String(r.term)).length > 0) {
            entry.remove.run(r.term, keys[1]!);
          }
        }
        return;
      }
      if (!entry.remove) entry.remove = db.prepare(entry.removeSql);
      entry.remove.run(...keys);
      return;
    }
    if (typeof op.after !== 'object' || Array.isArray(op.after)) throw new Error('invalid_row');
    const row = op.after as Record<string, MindValue>;
    for (let i = 0; i < config.keys.length; i++) {
      if (row[config.keys[i]!] !== keys[i]) throw new Error('object_key_mismatch');
    }
    const nullCols = getNullable(op.op);
    const values: SQLInputValue[] = new Array(config.columns.length);
    for (let i = 0; i < config.columns.length; i++) {
      const k = config.columns[i]!;
      const v = Object.hasOwn(row, k) ? row[k] : nullCols.has(k) ? null : undefined;
      if (
        entry.blobs.has(k) &&
        (v instanceof Uint8Array ||
          (Array.isArray(v) &&
            v.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)))
      ) {
        values[i] = Buffer.from(v as number[]);
        continue;
      }
      if (v !== null && typeof v !== 'number' && typeof v !== 'string')
        throw new Error('invalid_column_value');
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('invalid_number');
      values[i] = v as SQLInputValue;
    }
    if (!entry.upsert) entry.upsert = db.prepare(entry.upsertSql);
    entry.upsert.run(...values);
  }
  const currentImage = (op: Op, value: MindValue): MindValue => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const row = Object.fromEntries(Object.entries(value).filter(([key]) => table(op).columns.includes(key)));
    for (const key of table(op).columns)
      if (!Object.hasOwn(row, key) && getNullable(op.op).has(key)) row[key] = null;
    return row;
  };
  // SQLite rolls these derived dirty keys back with validation savepoints and failed writes.
  const dirtyDdl: string[] = [
    'CREATE TEMP TABLE mind_dirty(table_name TEXT, object_key TEXT, PRIMARY KEY(table_name,object_key)) WITHOUT ROWID',
  ];
  for (const [tableName, config] of Object.entries(digestTables)) {
    const newCols = config.keys.map(k => `new.${k}`).join(',');
    const oldCols = config.keys.map(k => `old.${k}`).join(',');
    dirtyDdl.push(
      `CREATE TEMP TRIGGER mind_dirty_${tableName}_INSERT AFTER INSERT ON main.${tableName} BEGIN INSERT INTO mind_dirty VALUES ('${tableName}',json_array(${newCols})) ON CONFLICT DO NOTHING; END`,
      `CREATE TEMP TRIGGER mind_dirty_${tableName}_UPDATE AFTER UPDATE ON main.${tableName} BEGIN INSERT INTO mind_dirty VALUES ('${tableName}',json_array(${newCols})) ON CONFLICT DO NOTHING; END`,
      `CREATE TEMP TRIGGER mind_dirty_${tableName}_DELETE AFTER DELETE ON main.${tableName} BEGIN INSERT INTO mind_dirty VALUES ('${tableName}',json_array(${oldCols})) ON CONFLICT DO NOTHING; END`,
    );
  }
  db.exec(dirtyDdl.join(';'));
  function refresh(dirty: readonly { table_name: string; object_key: string }[]) {
    for (const key of dirty) {
      const op = { op: key.table_name, id: key.object_key } as Op;
      const row = read(op);
      const identity = Object.fromEntries(table(op).keys.map((key, i) => [key, JSON.parse(op.id)[i]]));
      merkle.set(op.op, (row ?? identity) as Record<string, unknown>, row !== null);
    }
  }
  const participant: MindParticipant = {
    name,
    async checkDigest(startup = false) {
      if (startup) return initialize();
      await initialize();
      for (;;) {
        const through = appliedThrough(db),
          check = rowMerkle(db, digestTables);
        const actual = await check.rebuildAsync();
        if (through === appliedThrough(db)) {
          const result = mismatch(actual);
          merkle = check;
          return result;
        }
      }
    },
    validate(ops) {
      const rejected: Rejection[] = [];
      const seen = new Set<string>();
      db.exec('SAVEPOINT mind_validation');
      try {
        for (const op of ops) {
          db.exec('SAVEPOINT mind_operation');
          try {
            const id = `${op.op}:${op.id}`;
            if (seen.has(id)) throw new Error('duplicate_object');
            seen.add(id);
            const config = table(op);
            if (op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
              const afterKeys = Object.keys(op.after);
              const colSet = stmts.get(op.op)!.colSet;
              if (afterKeys.length !== colSet.size) throw new Error('invalid_row_columns');
              for (let i = 0; i < afterKeys.length; i++) {
                if (!colSet.has(afterKeys[i]!)) throw new Error('invalid_row_columns');
              }
            }
            const current = read(op);
            if (
              canonical(current) !== canonical(op.before) &&
              canonical(sanitizeRowSecrets(current, config.keys)) !== canonical(op.before)
            )
              throw new Error('stale_before');
            write(op);
            db.exec('RELEASE mind_operation');
          } catch (error) {
            db.exec('ROLLBACK TO mind_operation; RELEASE mind_operation');
            rejected.push({ op, reason: error instanceof Error ? error.message : 'invalid_operation' });
          }
        }
      } finally {
        db.exec('ROLLBACK TO mind_validation; RELEASE mind_validation');
      }
      return rejected;
    },
    conflicts(record) {
      const ops = record.ops.filter(op => op.module === name);
      const rejected: Rejection[] = ops.flatMap(op =>
        canonical(read(op)) === canonical(currentImage(op, op.after))
          ? []
          : [{ op, reason: 'state_differs' }],
      );
      // A later dependent row must also prevent removal of the row it references.
      for (const op of ops)
        if (op.before === null && op.after !== null && !rejected.some(r => r.op === op)) {
          const row = op.after as Record<string, MindValue>;
          for (const dependent of Object.keys(tables)) {
            const foreign = db
              .prepare(`PRAGMA foreign_key_list("${String(dependent).replaceAll('"', '""')}")`)
              .all();
            for (const fk of foreign.filter(fk => fk.table === op.op)) {
              const references = db
                .prepare(
                  `SELECT * FROM "${String(dependent).replaceAll('"', '""')}" WHERE "${String(fk.from)}"=?`,
                )
                .all(row[String(fk.to)] as SQLInputValue);
              if (
                references.some(
                  reference =>
                    !ops.some(
                      other =>
                        other.op === dependent &&
                        canonical(other.after) === canonical(reference) &&
                        (other.before === null ||
                          (other.before as Record<string, MindValue>)[String(fk.from)] !==
                            row[String(fk.to)]) &&
                        !rejected.some(r => r.op === other),
                    ),
                )
              ) {
                rejected.push({ op, reason: 'later_dependent_object' });
                break;
              }
            }
          }
        }
      return rejected;
    },
    apply(record) {
      if (!initialization) initialization = Promise.resolve(mismatch(merkle.rebuild()));
      const ops = record.ops.filter(op => op.module === name);
      const fresh = appliedThrough(db) < record.seq;
      let dirty: { table_name: string; object_key: string }[] = [];
      try {
        applyOnce(
          db,
          record,
          now(),
          () => {
            for (const op of ops) write(op);
            dirty = db.prepare('SELECT * FROM mind_dirty').all() as typeof dirty;
            refresh(dirty);
            db.exec('DELETE FROM mind_dirty');
          },
          () => merkle.digest(),
        );
      } catch (error) {
        refresh(dirty);
        throw error;
      }
      if (fresh && ops.length) changed(ops);
    },
    appliedThrough: () => appliedThrough(db),
    digest: () => merkle.rebuild(),
  };
  return { participant, read };
}

/**
 * Wraps a lazily-initialized `MindParticipant` so a module can register its `pulse.participant`
 * contribution before `start()` opens its SQLite store.
 */
export function lazyMindParticipant(
  name: MindModule,
  getParticipant: () => MindParticipant,
  hooks: Pick<MindParticipant, 'onRewind' | 'revertEffects'> = {},
): MindParticipant {
  return {
    name,
    checkDigest: initial => getParticipant().checkDigest!(initial),
    ...(hooks.onRewind ? { onRewind: hooks.onRewind } : {}),
    ...(hooks.revertEffects ? { revertEffects: hooks.revertEffects } : {}),
    validate: (ops, changesetId) => getParticipant().validate(ops, changesetId),
    conflicts: record => getParticipant().conflicts(record),
    apply: record => getParticipant().apply(record),
    appliedThrough: () => getParticipant().appliedThrough(),
    digest: () => getParticipant().digest(),
  };
}
