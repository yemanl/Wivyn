import { ModuleError } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import type { MemoryActions } from '../memory/views.js';
import type { EmotionActions } from '../emotion/views.js';
import type { MindLog } from './log.js';
import type { mindForgetting } from './forget.js';
export function ownerMindActions(
  ctx: ModuleContext,
  log: () => MindLog,
  forgetting: () => ReturnType<typeof mindForgetting>,
): { memory: MemoryActions; emotion: EmotionActions } {
  return {
    memory: {
      async revise({ id, ...changes }) {
        try {
          const plan = ctx.use('memory').editPlan(id, changes, ctx.now());
          const result = await log().commit({
            origin: 'owner',
            kind: 'owner_revise',
            summary: 'Revised a memory',
            ops: plan.ops,
          });
          if (result.rejected.length) throw new ModuleError('mind_change_rejected');
          return { changesetId: result.changesetId, nodeId: plan.nodeId };
        } catch (error) {
          if (error instanceof ModuleError) throw error;
          throw new ModuleError(
            error instanceof Error &&
              ['unknown_node', 'episode_immutable', 'inactive_node'].includes(error.message)
              ? error.message
              : 'mind_change_rejected',
          );
        }
      },
      async forget(id) {
        const result = await forgetting().forget({ nodeId: id });
        return { changesetId: result.changesetId };
      },
    },
    emotion: {
      async release(id) {
        try {
          const operation = ctx.use('emotion').concern({ id, status: 'released' }, ctx.now());
          const result = await log().commit({
            origin: 'owner',
            kind: 'release_concern',
            summary: 'Released a concern',
            ops: [operation],
          });
          if (result.rejected.length) throw new ModuleError('mind_change_rejected');
          return { changesetId: result.changesetId };
        } catch {
          throw new ModuleError('invalid_concern_transition');
        }
      },
    },
  };
}
