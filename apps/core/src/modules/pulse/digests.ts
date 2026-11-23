import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
export function mindDigests(db: DatabaseSync, ctx: ModuleContext) {
  return async (initial = false) => {
    for (const participant of ctx.contributions('pulse.participant')) {
      const result = await participant.checkDigest?.(initial);
      if (!result) continue;
      const detail = {
        reason: 'mind_digest_mismatch',
        module: participant.name,
        seq: result.seq,
        expected: Buffer.from(result.expected).toString('hex'),
        actual: Buffer.from(result.actual).toString('hex'),
      };
      const id =
        'digest:' +
        createHash('sha256')
          .update(JSON.stringify([detail.module, detail.expected, detail.actual]))
          .digest('hex');
      if (
        db
          .prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)')
          .run(id, 'tamper', JSON.stringify(detail), ctx.now()).changes
      )
        ctx.emit('changed', {});
    }
  };
}
