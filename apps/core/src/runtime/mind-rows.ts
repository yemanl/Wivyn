import { rowMerkle } from './mind-merkle.js';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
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
  const nullable = new Map(
    Object.keys(tables).map(name => [
      name,
      new Set(
        db
          .prepare(`PRAGMA table_info("${name.replaceAll('"', '""')}")`)
          .all()
          .filter(
            row =>
              Number(row.notnull) === 0 &&
              (row.dflt_value === null || String(row.dflt_value).toUpperCase() === 'NULL'),
          )
          .map(row => String(row.name)),
      ),
    ]),
  );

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
  function read(op: Op): MindValue {
    const config = table(op);
    const row = db
      .prepare(`SELECT * FROM ${op.op} WHERE ${config.keys.map(k => `${k}=?`).join(' AND ')}`)
      .get(...key(op));
    return row ? (row as MindValue) : null;
  }
  // Historical row images can omit appended nullable columns; their SQL meaning is NULL, never a new decision.
  function write(op: Op) {
    const config = table(op);
    const keys = key(op);
    if (op.after === null) {
      db.prepare(`DELETE FROM ${op.op} WHERE ${config.keys.map(k => `${k}=?`).join(' AND ')}`).run(...keys);
      return;
    }
    if (typeof op.after !== 'object' || Array.isArray(op.after)) throw new Error('invalid_row');
    const row = op.after as Record<string, MindValue>;
    if (canonical(config.keys.map(k => row[k])) !== canonical(keys)) throw new Error('object_key_mismatch');
    const values = config.columns.map(k => {
      const v = Object.hasOwn(row, k) ? row[k] : nullable.get(op.op)!.has(k) ? null : undefined;
      if (
        config.blobs?.includes(k) &&
        (v instanceof Uint8Array ||
          (Array.isArray(v) &&
            v.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)))
      )
        return Buffer.from(v as number[]);
      if (v !== null && typeof v !== 'number' && typeof v !== 'string')
        throw new Error('invalid_column_value');
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('invalid_number');
      return v as SQLInputValue;
    });
    const update = config.columns.filter(k => !config.keys.includes(k));
    db.prepare(
      `INSERT INTO ${op.op} (${config.columns.join(',')}) VALUES (${config.columns.map(() => '?').join(',')}) ON CONFLICT (${config.keys.join(',')}) ${update.length ? `DO UPDATE SET ${update.map(k => `${k}=excluded.${k}`).join(',')}` : 'DO NOTHING'}`,
    ).run(...values);
  }
  const currentImage = (op: Op, value: MindValue): MindValue => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const row = Object.fromEntries(Object.entries(value).filter(([key]) => table(op).columns.includes(key)));
    for (const key of table(op).columns)
      if (!Object.hasOwn(row, key) && nullable.get(op.op)!.has(key)) row[key] = null;
    return row;
  };
  // SQLite rolls these derived dirty keys back with validation savepoints and failed writes.
  db.exec(
    'CREATE TEMP TABLE mind_dirty(table_name TEXT, object_key TEXT, PRIMARY KEY(table_name,object_key)) WITHOUT ROWID',
  );
  for (const [name, config] of Object.entries(digestTables))
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      const source = event === 'DELETE' ? 'old' : 'new';
      db.exec(`CREATE TEMP TRIGGER mind_dirty_${name}_${event} AFTER ${event} ON main.${name} BEGIN
      INSERT INTO mind_dirty VALUES ('${name}',json_array(${config.keys.map(key => `${source}.${key}`).join(',')})) ON CONFLICT DO NOTHING; END`);
    }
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
            if (
              op.after !== null &&
              typeof op.after === 'object' &&
              !Array.isArray(op.after) &&
              canonical(Object.keys(op.after).sort()) !== canonical([...table(op).columns].sort())
            )
              throw new Error('invalid_row_columns');
            if (canonical(read(op)) !== canonical(op.before)) throw new Error('stale_before');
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
