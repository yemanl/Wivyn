import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { SleepPhase } from './sleep.js';
export function sleepEmotion(db: DatabaseSync, ctx: ModuleContext): SleepPhase {
  return {
    phase: 3,
    async plan({ id, now, changesetId }) {
      const row = db.prepare('SELECT sleep_data FROM changesets WHERE sleep_id=? AND sleep_phase=1').get(id);
      const replayed =
        (JSON.parse(String(row?.sleep_data ?? '{}')) as { replayed?: string[] }).replayed ?? [];
      return {
        ops: [
          ...(ctx.has('emotion') ? ctx.use('emotion').sleepPlan(now, changesetId) : []),
          ...(ctx.has('memory') ? ctx.use('memory').reappraise(replayed, now) : []),
        ],
      };
    },
  };
}
