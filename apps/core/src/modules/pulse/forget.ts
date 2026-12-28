import { ModuleError } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import type { Op } from '../../runtime/mind.js';
import type { ForgetTarget } from '../memory/types.js';
import type { MindLog } from './log.js';

export const forgetTables = {
  injections: {
    digest: false as const,
    keys: ['conversation_id', 'request_id'],
    columns: [
      'conversation_id',
      'request_id',
      'node_ids',
      'tokens',
      'mood',
      'created_at',
      'epoch',
      'mood_written',
      'content',
      'window_versions',
    ],
  },
};

export function mindForgetting(ctx: ModuleContext, log: MindLog) {
  async function forgetUnlocked(
    target: ForgetTarget,
    extra: readonly Op[] = [],
    origin: 'owner' | 'rewind' = 'owner',
  ) {
    if (ctx.has('conversations') && !(await ctx.use('conversations').ensurePreResume())) {
      throw new ModuleError('runtime_unavailable');
    }
    const prepared = ctx.use('memory').forgetting(target, ctx.now());
    return await log.commit({
      origin,
      kind: 'forget',
      summary: 'Forgot memory behind evidence barriers',
      ops: [...extra, ...prepared.ops],
    });
  }
  const forget = (target: ForgetTarget) =>
    ctx.use('conversations').withMutationLock(() => forgetUnlocked(target));
  return { forget, forgetUnlocked };
}
