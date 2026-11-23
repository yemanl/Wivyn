import { join } from 'node:path';
import { defineModule, type ModuleContext } from '../runtime/module.js';
import {
  APPLIED_SCHEMA,
  appliedThrough,
  applyOnce,
  canonical,
  hash,
  openMindStore,
} from '../runtime/mind-store.js';
import type { MindParticipant, MindModule } from '../runtime/mind.js';

export function testParticipant(name: MindModule, crash = false) {
  return defineModule((ctx: ModuleContext) => {
    let db: Awaited<ReturnType<typeof openMindStore>>;
    const digest = () => hash(db.prepare('SELECT * FROM objects ORDER BY id').all());
    const participant: MindParticipant = {
      name,
      validate: ops =>
        ops.filter(op => op.after === 'reject').map(op => ({ op, reason: 'fixture_rejection' })),
      conflicts: record =>
        record.ops
          .filter(op => op.module === name && canonical(read(op.id)) !== canonical(op.after))
          .map(op => ({ op, reason: 'state_differs' })),
      apply(record) {
        if (crash) process.kill(process.pid, 'SIGKILL');
        applyOnce(
          db,
          record,
          ctx.now(),
          () => {
            for (const op of record.ops.filter(op => op.module === name)) {
              if (op.after === null) db.prepare('DELETE FROM objects WHERE id=?').run(op.id);
              else db.prepare('INSERT OR REPLACE INTO objects VALUES (?,?)').run(op.id, canonical(op.after));
            }
          },
          digest,
        );
      },
      appliedThrough: () => appliedThrough(db),
      digest,
    };
    const read = (id: string) => {
      const row = db.prepare('SELECT value FROM objects WHERE id=?').get(id);
      return row ? JSON.parse(String(row.value)) : null;
    };
    return {
      name: `fixture-${name}`,
      contributes: { 'pulse.participant': participant },
      api: { participant, read },
      async start() {
        db = await openMindStore(join(ctx.directory, 'fixture.sqlite'), [
          `CREATE TABLE objects(id TEXT PRIMARY KEY, value TEXT NOT NULL); ${APPLIED_SCHEMA}`,
        ]);
      },
      stop() {
        db?.close();
      },
    };
  });
}
