import { rowMerkle } from './mind-merkle.js';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { appliedThrough, applyOnce, canonical, hash } from './mind-store.js';
import type { MindModule, MindParticipant, MindValue, Op, Rejection } from './mind.js';

export type RowTable = { keys: readonly string[]; columns: readonly string[]; blobs?: readonly string[] };
export function rowParticipant(db: DatabaseSync, name: MindModule, tables: Record<string, RowTable>, now: () => number, changed: (ops: readonly Op[]) => void = () => {}, incremental = false) {
  const merkle=incremental?rowMerkle(db,tables):undefined;
  function table(op: Op) {
    const config = tables[op.op];
    if (!config) throw new Error('unknown_mind_operation');
    return config;
  }
  function key(op: Op): SQLInputValue[] {
    const config = table(op);
    const values: unknown = JSON.parse(op.id);
    if (!Array.isArray(values) || values.length !== config.keys.length || values.some(v => typeof v !== 'string' && typeof v !== 'number')) throw new Error('invalid_object_key');
    return values as SQLInputValue[];
  }
  function read(op: Op): MindValue {
    const config = table(op);
    const row = db.prepare(`SELECT * FROM ${op.op} WHERE ${config.keys.map(k => `${k}=?`).join(' AND ')}`).get(...key(op));
    return row ? row as MindValue : null;
  }
  // Committed history predates schema removals; only pre-log validation can require the current column set.
  function write(op: Op) {
    const config = table(op);
    const keys = key(op);
    if (op.after === null) { db.prepare(`DELETE FROM ${op.op} WHERE ${config.keys.map(k => `${k}=?`).join(' AND ')}`).run(...keys); return; }
    if (typeof op.after !== 'object' || Array.isArray(op.after)) throw new Error('invalid_row');
    const row = op.after as Record<string, MindValue>;
    if (canonical(config.keys.map(k => row[k])) !== canonical(keys)) throw new Error('object_key_mismatch');
    const values = config.columns.map(k => {
      const v = row[k];
      if (config.blobs?.includes(k) && (v instanceof Uint8Array || Array.isArray(v) && v.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255))) return Buffer.from(v as number[]);
      if (v !== null && typeof v !== 'number' && typeof v !== 'string') throw new Error('invalid_column_value');
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('invalid_number');
      return v as SQLInputValue;
    });
    const update = config.columns.filter(k => !config.keys.includes(k));
    db.prepare(`INSERT INTO ${op.op} (${config.columns.join(',')}) VALUES (${config.columns.map(() => '?').join(',')}) ON CONFLICT (${config.keys.join(',')}) ${update.length ? `DO UPDATE SET ${update.map(k => `${k}=excluded.${k}`).join(',')}` : 'DO NOTHING'}`).run(...values);
  }
  const currentImage=(op:Op,value:MindValue):MindValue=>value!==null&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter(([key])=>table(op).columns.includes(key))):value;
  const digest = () => hash(Object.fromEntries(Object.entries(tables).map(([name, config]) => [name, db.prepare(`SELECT * FROM ${name} ORDER BY ${config.keys.join(',')}`).all()])));
  const participant: MindParticipant = {
    name,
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
            if(op.after!==null&&typeof op.after==='object'&&!Array.isArray(op.after)&&canonical(Object.keys(op.after).sort())!==canonical([...table(op).columns].sort()))throw new Error('invalid_row_columns');
            if (canonical(read(op)) !== canonical(op.before)) throw new Error('stale_before');
            write(op);
            db.exec('RELEASE mind_operation');
          } catch (error) {
            db.exec('ROLLBACK TO mind_operation; RELEASE mind_operation');
            rejected.push({ op, reason: error instanceof Error ? error.message : 'invalid_operation' });
          }
        }
      } finally { db.exec('ROLLBACK TO mind_validation; RELEASE mind_validation'); }
      return rejected;
    },
    conflicts(record) {
      const ops = record.ops.filter(op => op.module === name);
      const rejected: Rejection[] = ops.flatMap(op => canonical(read(op)) === canonical(currentImage(op,op.after)) ? [] : [{ op, reason: 'state_differs' }]);
      // A later dependent row must also prevent removal of the row it references.
      for (const op of ops) if (op.before === null && op.after !== null && !rejected.some(r => r.op === op)) {
        const row = op.after as Record<string, MindValue>;
        for (const { name: dependent } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
          const foreign = db.prepare(`PRAGMA foreign_key_list("${String(dependent).replaceAll('"', '""')}")`).all();
          for (const fk of foreign.filter(fk => fk.table === op.op)) {
            const references = db.prepare(`SELECT * FROM "${String(dependent).replaceAll('"', '""')}" WHERE "${String(fk.from)}"=?`).all(row[String(fk.to)] as SQLInputValue);
            if (references.some(reference => !ops.some(other => other.op === dependent && canonical(other.after) === canonical(reference) && (other.before === null || (other.before as Record<string, MindValue>)[String(fk.from)] !== row[String(fk.to)]) && !rejected.some(r => r.op === other)))) {
              rejected.push({ op, reason: 'later_dependent_object' });
              break;
            }
          }
        }
      }
      return rejected;
    },
    apply(record) {
      const ops = record.ops.filter(op => op.module === name);
      const fresh = appliedThrough(db) < record.seq;
      try {
        applyOnce(db, record, now(), () => { for (const op of ops) {
          write(op);
          if(merkle){const row=read(op);merkle.set(op.op,(row??op.before) as Record<string,unknown>,row!==null);}
        } }, merkle?()=>merkle.digest():digest);
      }catch(error){
        if(merkle)for(const op of ops){const row=read(op);merkle.set(op.op,(row??op.after??op.before) as Record<string,unknown>,row!==null);}
        throw error;
      }
      if (fresh && ops.length) changed(ops);
    },
    appliedThrough: () => appliedThrough(db), digest:merkle?()=>merkle.rebuild():digest,
  };
  return { participant, read };
}
