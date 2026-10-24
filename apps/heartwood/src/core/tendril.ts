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
      const changes: FileChangeCapture[] = [];
      const wrapped = new Proxy(env, {
        get(target, key) {
          if (key === 'writeFile') return async (...params: Parameters<typeof env.writeFile>) => {
            const [path, content, ctx] = params;
            const originalPath = await target.canonicalPath(path, ctx);
            const info = await target.fileInfo(originalPath.ok ? originalPath.value : path, ctx);
            const previous = info.ok && info.value.size <= CAPTURE_LIMIT * 4 ? await target.readTextFile(path, ctx) : null;
            const before = previous?.ok ? previous.value : !info.ok && info.error.code === 'not_found' ? null : undefined;
            const result = await target.writeFile(...params);
            const canonical = await target.canonicalPath(path, ctx);
            const absolute = await target.absolutePath(path, ctx);
            const resolved = canonical.ok ? canonical.value : absolute.ok ? absolute.value : undefined;
            if (result.ok && resolved && resolved.length <= 4096 && before !== undefined && typeof content === 'string' &&
              (before === null || before.length <= CAPTURE_LIMIT) && content.length <= CAPTURE_LIMIT &&
              !before?.includes('\0') && !content.includes('\0')) changes.push({ path: resolved, before, after: content });
            return result;
          };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const result = await tool.execute(args, { ...api, env: wrapped }, context);
      const details = result.details && typeof result.details === 'object' && !Array.isArray(result.details) ? result.details : {};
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
