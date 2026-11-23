import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { serve, tools, ModuleError } from '@wivyn/protocol';
import { defineModule, type Effect, type ToolContent, type ModuleTool } from '../../runtime/module.js';
import { attachContext, fileLists, rankFiles } from './mentions.js';
import { wrapReadTool } from './read-format.js';
import { searchTools } from './search.js';
import { LspManager, type ServerSpec } from './lsp-manager.js';
import { createLspTool, wrapFileWriteWithDiagnostics } from './lsp-tool.js';
import { getGitStatus, NOT_A_GIT_REPO } from './git.js';

export type ToolsApi = {
  refreshLsp(): void;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    tools: ToolsApi;
  }
}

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
    pluginSpecs: async () => {
      if (!ctx.has('plugins')) return [];
      const fromPlugins = await ctx.use('plugins').getEnabledLspSpecs().catch(() => []);
      return fromPlugins.map((entry): ServerSpec => ({
        id: entry.id,
        displayName: entry.displayName,
        extensions: entry.extensions,
        binaries: [entry.command],
        args: entry.args,
        rootMarkers: entry.rootMarkers,
        installHint: entry.installHint,
        plugin: entry.plugin,
        icon: entry.icon,
        languageId: (ext: string) => entry.extensionToLanguage[ext.toLowerCase()] ?? entry.id,
      }));
    },
  });
  const codingTools = (createCodingTools().tools ?? []).map((raw): ModuleTool => {
    const tool: ModuleTool = { ...raw, ...metadata[raw.name] };
    if (tool.name === 'read') return wrapReadTool(tool);
    if (tool.name === 'write' || tool.name === 'edit') return wrapFileWriteWithDiagnostics(tool, lsp);
    return tool;
  });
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
  return {
    name: 'tools',
    description: 'The computer: read, write, edit, bash, find, grep and lsp, and the files a message mentions.',
    api: { refreshLsp: () => lsp.refreshPluginSpecs() } satisfies ToolsApi,
    tools: [...codingTools, ...searchTools, createLspTool(lsp)],
    provides: { env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? homedir() }) },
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
