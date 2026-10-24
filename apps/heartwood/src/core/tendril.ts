import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { TurnChangesDoc, capturePathAllowed, captureGitAllowed, isGitProject } from './turn-changes.js';
import { relative } from 'node:path';
import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { CAPTURE_LIMIT, fileDiff, type FileChangeCapture } from './file-changes.js';

/** The real computer every conversation gets: `read`, `write`, `edit` and `bash`, ungated (ADR-0014). */
const coding = createCodingTools();
const tools: readonly import('@earendil-works/pi-durable').ToolRegistration[] = coding.tools ?? [];
export const tendrilExtension = {
  ...coding,
  name: 'wivyn.tendril',
  tools: tools.map(tool => tool.name !== 'write' && tool.name !== 'edit' ? tool : {
    ...tool,
    async execute(...[args, api, context]: Parameters<typeof tool.execute>) {
      const env = api.env;
      if (!env) return tool.execute(args, api, context);
      const nativeAgent = await api.agent(context);
      const cwd = nativeAgent.cwd ?? homedir();
      const git = await isGitProject(cwd);
      const allowed = async (path: string) => {
        const local = relative(cwd, path);
        return capturePathAllowed(local.startsWith('..') ? path.replace(/^[/\\]+/, '') : local) &&
          (!git || (!local.startsWith('..') && await captureGitAllowed(cwd, path)));
      };
      const changes: FileChangeCapture[] = [];
      let excluded = false;
      const wrapped = new Proxy(env, {
        get(target, key) {
          if (key === 'writeFile') return async (...params: Parameters<typeof env.writeFile>) => {
            const [path, content, ctx] = params;
            const originalPath = await target.canonicalPath(path, ctx);
            const absoluteIntent = await target.absolutePath(path, ctx);
            const eligibleBefore = absoluteIntent.ok && await allowed(absoluteIntent.value) &&
              (!originalPath.ok || await allowed(originalPath.value));
            if (!eligibleBefore) excluded = true;
            const info = await target.fileInfo(originalPath.ok ? originalPath.value : path, ctx);
            const previous = eligibleBefore && info.ok && info.value.size <= CAPTURE_LIMIT * 4 ? await target.readTextFile(path, ctx) : null;
            const before = previous?.ok ? previous.value : !info.ok && info.error.code === 'not_found' ? null : undefined;
            await api.commit(async tx => {
              const turn = (await tx.doc(TurnChangesDoc, api.conversationId)).turns.find(item => item.delta === null);
              if (!turn) return;
              if (absoluteIntent.ok && absoluteIntent.value.length <= 4096 && eligibleBefore &&
                before !== undefined && (before === null || before.length <= CAPTURE_LIMIT) && !before?.includes('\0') &&
                typeof content === 'string' && content.length <= CAPTURE_LIMIT && !content.includes('\0') && turn.intents.length < 200) {
                if (!turn.intents.some(item => item.path === absoluteIntent.value)) turn.intents.push({ path: absoluteIntent.value, before, after: null });
              } else turn.uncertain = true;
            }, BACKGROUND_CONTEXT);
            const result = await target.writeFile(...params);
            const canonical = await target.canonicalPath(path, ctx);
            const absolute = await target.absolutePath(path, ctx);
            const resolved = canonical.ok ? canonical.value : absolute.ok ? absolute.value : undefined;
            const eligibleAfter = !!resolved && await allowed(resolved);
            if (!eligibleAfter) excluded = true;
            if (result.ok && resolved && eligibleBefore && eligibleAfter && resolved.length <= 4096 && before !== undefined && typeof content === 'string' &&
              (before === null || before.length <= CAPTURE_LIMIT) && content.length <= CAPTURE_LIMIT &&
              !before?.includes('\0') && !content.includes('\0')) changes.push({ path: resolved, before, after: content });
            return result;
          };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const result = await tool.execute(args, { ...api, env: wrapped }, context);
      const rawDetails = excluded && result.details && typeof result.details === 'object' ?
        Object.fromEntries(Object.entries(result.details).filter(([key]) => !['diff', 'patch', 'firstChangedLine'].includes(key))) : result.details;
      const details = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails) ? rawDetails : {};
      return { ...result, details: { ...details, wivynFileChanges: changes,
        ...(tool.name === 'write' && changes[0] ? { diff: fileDiff(changes[0].before, changes[0].after) } : {}),
      } };
    },
  }),
};

/** Tools run at the conversation's `cwd`; a conversation without one starts in the owner's home directory. */
export function tendrilEnv({ cwd }: { cwd?: string }) {
  return new NodeExecutionEnv({ cwd: cwd ?? homedir() });
}
