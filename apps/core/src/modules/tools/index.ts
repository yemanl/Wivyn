import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { serve, tools, ModuleError } from '@wivyn/protocol';
import { defineModule, type Effect, type ToolContent, type ModuleTool } from '../../runtime/module.js';
import { attachContext, fileLists, rankFiles } from './mentions.js';
import { searchTools } from './search.js';

/** What each coding tool does to files and how its output reads. `bash` can do anything. */
const metadata: Record<string, { effect: Effect; content?: ToolContent }> = {
  read: { effect: 'none', content: 'file' },
  write: { effect: 'files' },
  edit: { effect: 'files' },
  bash: { effect: 'unknown', content: 'terminal' },
};

/**
 * Tools: the real computer every conversation gets, `read`, `write`, `edit` and `bash`, ungated (ADR-0014), and the
 * read-only `find` and `grep`. Tools run at the conversation's `cwd`; a conversation without one starts in the owner's
 * home directory. The owner mentions a file as `@path` or attaches file/directory paths on the composer: `files` finds
 * the project's files to mention, and attached or mentioned small text files go to the model with the message.
 */
export default defineModule(ctx => {
  const listed = fileLists();
  return {
    name: 'tools',
    description: 'The computer: read, write, edit, bash, find and grep, and the files a message mentions.',
    tools: [...(createCodingTools().tools ?? []).map((tool): ModuleTool => ({ ...tool, ...metadata[tool.name] })), ...searchTools],
    provides: { env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? homedir() }) },
    contributes: { 'conversations.input': ({ message, files, cwd }) => attachContext(message, files, cwd ?? homedir()) },
    methods: serve(tools, {
      async files({ conversationId, cwd, query }) {
        let root: string | null = null;
        if (conversationId) {
          const conversation = (await ctx.use('conversations').workspaces()).find(item => item.conversationId === conversationId);
          if (!conversation) throw new ModuleError('unknown_conversation');
          root = conversation.project?.cwd ?? null;
        } else if (cwd) {
          const resolved = await realpath(cwd).catch(() => null);
          if (resolved && (await stat(resolved).catch(() => null))?.isDirectory()) {
            root = resolved;
          }
        }
        return { root, files: root ? rankFiles(await listed(root).catch(() => []), query) : [] };
      },
    }),
  };
});
