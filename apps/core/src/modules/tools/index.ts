import { ownGroup, shellEnv } from '../../runtime/shell.js';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { serve, tools, ModuleError } from '@wivyn/protocol';
import { defineModule, defineTool, Type, type Effect, type ToolContent, type ModuleTool } from '../../runtime/module.js';
import { attachContext, fileLists, rankFiles } from './mentions.js';
import { createApplyPatchTool } from './apply-patch.js';
import { wrapReadTool } from './read-format.js';
import { searchTools } from './search.js';
import { LspManager } from './lsp-manager.js';
import { createLspTool, wrapFileWriteWithDiagnostics } from './lsp-tool.js';
import {
  FileConcurrencyTracker,
  wrapReadWithSnapshot,
} from './file-concurrency.js';
import { getGitStatus, NOT_A_GIT_REPO } from './git.js';

/** What each coding tool does to files and how its output reads. `bash` can do anything. */
const metadata: Record<string, { effect: Effect; content?: ToolContent }> = {
  read: { effect: 'none', content: 'file' },
  bash: { effect: 'unknown', content: 'terminal' },
};

/**
 * Tools: the real computer every conversation gets, `read`, `apply_patch` and `bash`, ungated (ADR-0014), and the
 * read-only `find` and `grep`. Tools run at the conversation's `cwd`; a conversation without one starts in the owner's
 * home directory. The owner mentions a file as `@path` or attaches file/directory paths on the composer: `files` finds
 * the project's files to mention, and attached or mentioned small text files go to the model with the message.
 */
export default defineModule(ctx => {
  const listed = fileLists(ctx.now);
  let stopped = false;
  let emitQueued = false;
  const emitLspChanged = () => {
    if (stopped || emitQueued) return;
    emitQueued = true;
    queueMicrotask(() => {
      emitQueued = false;
      if (stopped) return;
      void lsp.status().then(overview => {
        if (!stopped) ctx.emit('lspChanged', overview);
      }).catch(() => {});
    });
  };
  const lsp = new LspManager({
    home: ctx.home,
    onChange: emitLspChanged,
    now: ctx.now,
  });
  const fileConcurrency = new FileConcurrencyTracker();
  const codingTools: ModuleTool[] = [];
  for (const raw of createCodingTools().tools ?? []) {
    if (raw.name === 'write' || raw.name === 'edit') continue;
    const tool: ModuleTool = { ...raw, ...metadata[raw.name] };
    if (tool.name === 'read') {
      codingTools.push(wrapReadWithSnapshot(wrapReadTool(tool), fileConcurrency));
    } else {
      codingTools.push(tool);
    }
  }
  codingTools.push(wrapFileWriteWithDiagnostics(createApplyPatchTool(fileConcurrency), lsp));
  const resolveRoot = async (conversationId?: string, cwd?: string): Promise<string | null> => {
    if (conversationId) {
      const conversation = (await ctx.use('conversations').workspaces()).find(item => item.conversationId === conversationId);
      if (!conversation) throw new ModuleError('unknown_conversation');
      return conversation.project?.cwd ?? null;
    }
    if (cwd) {
      const resolved = await realpath(cwd).catch(() => null);
      if (resolved && (await stat(resolved).catch(() => null))?.isDirectory()) {
        return resolved;
      }
    }
    return null;
  };
  const INTERNAL_ONLY_DEFERRED_TOOLS = new Set(['routine_report_silent', 'exploration_defer']);
  const toolSearch: ModuleTool = {
    ...defineTool({
      name: 'tool_search',
      description:
        'Find built-in deferred tools (schedule, reminders, automations, proactivity, briefings, telegram, feishu) by keywords and load them for use.',
      parameters: Type.Object({ query: Type.String() }),
      replay: 'safe',
      async execute(args) {
        const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
        const matches: Array<{ name: string; description: string; inputSchema: unknown }> = [];
        for (const tool of ctx.tools()) {
          if (!tool.deferred || INTERNAL_ONLY_DEFERRED_TOOLS.has(tool.name)) continue;
          if (terms.every(term => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(term))) {
            matches.push({ name: tool.name, description: tool.description ?? tool.name, inputSchema: tool.parameters });
          }
        }
        const limited = matches.slice(0, 20);
        return {
          output: [{ type: 'text' as const, text: JSON.stringify(limited) }],
          control: { addTools: limited.map(item => item.name) },
        };
      },
    }),
    effect: 'none',
  };
  return {
    name: 'tools',
    description: 'The computer: read, apply_patch, bash, find, grep, lsp, tool_search, and the files a message mentions.',
    tools: [...codingTools, ...searchTools, createLspTool(lsp), toolSearch],
    provides: { env: ({ cwd }) => new NodeExecutionEnv({
      cwd: cwd ?? homedir(), shellEnv,
      ownShellGroup: pid => ctx.has('processes') ? ctx.use('processes').ownShellGroup(pid) : ownGroup(pid),
    }) },
    contributes: { 'conversations.input': ({ message, files, cwd }) => attachContext(message, files, cwd ?? homedir()) },
    async stop() {
      stopped = true;
      await lsp.closeAll();
    },
    methods: serve(tools, {
      async files({ conversationId, cwd, query }) {
        const root = await resolveRoot(conversationId, cwd);
        return { root, files: root ? rankFiles(await listed(root).catch(() => []), query) : [] };
      },
      lspStatus: () => lsp.status(),
      lspToggle: ({ id, enabled }) => lsp.setEnabled(id, enabled),
      lspStop: ({ id, root }) => lsp.stopServer(id, root),
      async gitStatus({ conversationId, cwd }) {
        const root = await resolveRoot(conversationId, cwd);
        return root ? getGitStatus(root) : NOT_A_GIT_REPO;
      },
    }),
  };
});
