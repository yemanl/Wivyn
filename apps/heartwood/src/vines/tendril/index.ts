import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { serve, tendril, VineError } from '@wivyn/accord';
import { defineVine, type Effect, type ToolContent, type VineTool } from '@wivyn/vine';
import { INPUT_POINT, type ConversationsApi, type InputContribution } from '../conversations/index.js';
import { attachMentions, fileLists, rankFiles } from './mentions.js';
import { searchTools } from './search.js';

/** What each coding tool does to files and how its output reads. `bash` can do anything. */
const metadata: Record<string, { effect: Effect; content?: ToolContent }> = {
  read: { effect: 'none', content: 'file' },
  write: { effect: 'files' },
  edit: { effect: 'files' },
  bash: { effect: 'unknown', content: 'terminal' },
};

/**
 * Tendril: the real computer every conversation gets, `read`, `write`, `edit` and `bash`, ungated (ADR-0014), and the
 * read-only `find` and `grep`. Tools run at the conversation's `cwd`; a conversation without one starts in the owner's
 * home directory. The owner mentions a file as `@path`: `files` finds the project's files to mention, and a mentioned
 * small text file goes to the model with the message.
 */
export default defineVine(ctx => {
  const listed = fileLists();
  const attach: InputContribution = ({ message, cwd }) => attachMentions(message, cwd ?? homedir());
  return {
    name: 'tendril',
    essential: true,
    description: 'The computer: read, write, edit, bash, find and grep, and the files a message mentions.',
    tools: [...(createCodingTools().tools ?? []).map((tool): VineTool => ({ ...tool, ...metadata[tool.name] })), ...searchTools],
    provides: { env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? homedir() }) },
    contributes: { [INPUT_POINT]: attach },
    methods: serve(tendril, {
      async files({ conversationId, query }) {
        const conversation = (await ctx.use<ConversationsApi>('conversations').list()).find(item => item.conversationId === conversationId);
        if (!conversation) throw new VineError('unknown_conversation');
        const root = conversation.project?.cwd ?? null;
        return { root, files: root ? rankFiles(await listed(root).catch(() => []), query) : [] };
      },
    }),
  };
});
