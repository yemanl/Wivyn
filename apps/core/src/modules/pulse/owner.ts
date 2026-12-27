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
              ['unknown_node', 'episode_immutable', 'inactive_node', 'secret_or_pii_blocked'].includes(error.message)
              ? error.message
              : 'mind_change_rejected',
          );
        }
      },
      async forget(id) {
        const result = await forgetting().forget({ nodeId: id });
        if (result.rejected.length) throw new ModuleError('mind_change_rejected');
        return { changesetId: result.changesetId };
      },
      async writeFact(input) {
        const plan = ctx.use('memory').planTypedWrite(input, {
          provenance: 'owner',
          now: ctx.now(),
        });
        if (plan.action === 'blocked_secret') {
          return {
            changesetId: null,
            action: 'blocked_secret',
            message: plan.message,
          };
        }
        if (plan.action === 'rejected') {
          return {
            changesetId: null,
            action: 'rejected',
            message: plan.message ?? plan.reason,
          };
        }
        const result = await log().commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: `Owner wrote typed memory (${plan.recordPath})`,
          ops: plan.ops,
        });
        if (result.rejected.length) throw new ModuleError('mind_change_rejected');
        return {
          changesetId: result.changesetId,
          action: plan.action,
          recordPath: plan.recordPath,
          factId: plan.factId,
          ...(plan.supersededFactId ? { supersededFactId: plan.supersededFactId } : {}),
          ...(plan.redacted ? { redacted: true } : {}),
          ...(plan.message ? { message: plan.message } : {}),
        };
      },
      async forgetFact(input) {
        const plan = ctx.use('memory').planTypedForget(input, {
          provenance: 'owner',
          now: ctx.now(),
        });
        if (plan.status !== 'forgotten') {
          return {
            changesetId: null,
            status: plan.status,
          };
        }
        const result = await log().commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: `Owner forgot typed memory (${plan.recordPath})`,
          ops: plan.ops,
        });
        if (result.rejected.length) throw new ModuleError('mind_change_rejected');
        return {
          changesetId: result.changesetId,
          status: 'forgotten',
          recordPath: plan.recordPath,
          factId: plan.factId,
        };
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
