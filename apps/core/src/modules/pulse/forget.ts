import type { DatabaseSync } from 'node:sqlite';
import { ModuleError } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import type { Op } from '../../runtime/mind.js';
import type { ForgetTarget } from '../memory/types.js';
import type { MindLog } from './log.js';

export const FORGET_SCHEMA = `CREATE TABLE context_edits(
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
 entry_id INTEGER, messages TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','applied','unreachable')), created_at INTEGER NOT NULL
);`;

export const forgetTables = {
  context_edits: {
    digest: false as const,
    keys: ['id'],
    columns: ['id', 'conversation_id', 'request_id', 'entry_id', 'messages', 'state', 'created_at'],
  },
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

export function mindForgetting(_db: DatabaseSync, ctx: ModuleContext, log: MindLog) {
  async function recover(_options?: { wait?: boolean }) {
    // Typed memory is rendered fresh from SQLite on every turn via section("typed_memory"); no historical <inner> node edits are required.
  }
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
  return { forget, forgetUnlocked, recover };
}
