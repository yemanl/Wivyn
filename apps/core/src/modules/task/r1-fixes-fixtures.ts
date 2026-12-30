import { gateway } from '../../testing/core.js';
import type { WorkspaceLease } from './workspace.js';

export function testGateway(handler: Parameters<typeof gateway>[0]) {
  return gateway((body, response, request) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return handler(body, response, request);
  });
}

export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part =>
      part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : '',
    )
    .join('');
}

export function turnToolsOf<T extends { role: string }>(messages: readonly T[]): T[] {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  return messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
}

export function makeFakeLease(projectCwd: string, mountPath: string, branch: string): WorkspaceLease {
  return {
    branch,
    workspaceHandle: `fake-handle-${branch}`,
    mountPath,
    projectCwd,
    warmStart: false,
    syncedFiles: 0,
    async finalize() {
      return { changedFiles: [], mergedFiles: [], conflictFiles: [], conflictDetails: [] };
    },
    async resetToCheckpoint() {
      return { workspaceHandle: `fake-handle-${branch}`, mountPath };
    },
    async release() {},
  };
}
