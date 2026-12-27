import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { SleepPhase } from './sleep.js';

export function sleepEmotion(_db: DatabaseSync, ctx: ModuleContext): SleepPhase {
  return {
    phase: 3,
    async plan({ now, changesetId }) {
      return {
        ops: [...(ctx.has('emotion') ? ctx.use('emotion').sleepPlan(now, changesetId) : [])],
      };
    },
  };
}
