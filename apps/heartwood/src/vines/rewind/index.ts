import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { REWIND_LIMITS, rewind, serve, VineError } from '@wivyn/accord';
import { defineVine } from '@wivyn/vine';
import type { ChangesApi } from '../changes/index.js';
import type { ConversationsApi } from '../conversations/index.js';

/** One file to put back: its text before the turns undone, or null to delete it because it did not exist then. */
type Step = { path: string; before: string | null };

/** A file's text now: null when it does not exist, undefined when it cannot be read. */
async function textOf(path: string): Promise<string | null | undefined> {
  try { return await readFile(path, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined; }
}

const SUFFIX = '（回退）';
/** A fork's title: the source's, marked once however often it goes back. */
export const forkTitle = (title: string) => `${title.replace(new RegExp(`${SUFFIX}$`), '').slice(0, 100 - SUFFIX.length)}${SUFFIX}`;

/**
 * Rewind: back to just before one of the owner's messages. Files go back through the changes Vine's baseline, only
 * those it saw, and what it could not see is said, never pretended; without changes, no file goes back. The
 * conversation goes back as a fork from just before the message, through the conversations Vine; the original stays.
 */
export default defineVine(ctx => {
  const conversations = () => ctx.use<ConversationsApi>('conversations');

  /** The turns undone, from `requestId` on, and the files to put back: those not already as they were. */
  async function plan(conversationId: string, requestId: string) {
    const turns = await conversations().turns(conversationId);
    const index = turns.findIndex(turn => turn.requestId === requestId);
    if (index === -1) throw new VineError('unknown_request');
    if (turns.some(turn => turn.status === 'pending')) throw new VineError('conversation_busy');
    const undone = turns.slice(index).map(turn => turn.requestId);
    if (!ctx.has('changes')) return { turns: undone.length, steps: [], missed: [], incomplete: true };
    const native = (await conversations().resolve(conversationId)).id;
    const baseline = await ctx.use<ChangesApi>('changes').baseline(native, undone);
    const steps: Step[] = [];
    for (const file of baseline.files) if (await textOf(file.path) !== file.before) steps.push(file);
    // Past the limit a file is not put back, and says so.
    const missed = [...baseline.missed, ...steps.slice(REWIND_LIMITS.files).map(step => step.path)].slice(0, REWIND_LIMITS.files);
    return { turns: undone.length, steps: steps.slice(0, REWIND_LIMITS.files), missed, incomplete: baseline.incomplete };
  }

  async function restore(steps: readonly Step[]) {
    const restored: string[] = [];
    const failed: string[] = [];
    for (const { path, before } of steps) {
      try {
        if (before === null) await rm(path, { force: true });
        else { await mkdir(dirname(path), { recursive: true }); await writeFile(path, before); }
        restored.push(path);
      } catch { failed.push(path); }
    }
    return { restored, failed };
  }

  return {
    name: 'rewind',
    description: 'Back to just before a message: the files as they were, the conversation as a fork.',
    methods: serve(rewind, {
      async preview({ conversationId, requestId }) {
        const { turns, steps, missed, incomplete } = await plan(conversationId, requestId);
        return { turns, files: steps.map(({ path, before }) => ({ path, action: before === null ? 'delete' as const : 'restore' as const })), missed, incomplete };
      },
      async rewind({ conversationId, requestId, files, conversation }) {
        const { steps } = await plan(conversationId, requestId);
        let forked: string | null = null;
        if (conversation) {
          const title = (await conversations().list()).find(item => item.conversationId === conversationId)?.title;
          if (!title) throw new VineError('unknown_conversation');
          forked = (await conversations().fork(conversationId, requestId, forkTitle(title))).conversationId;
        }
        return { ...(files ? await restore(steps) : { restored: [], failed: [] }), conversationId: forked };
      },
    }),
  };
});
