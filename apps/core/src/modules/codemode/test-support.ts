import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import type { TestCore } from '../../testing/core.js';
import type { createContextCapture } from '../../testing/harness/controls.js';

export type Body = {
  messages: { role: string; content: unknown; tool_call_id?: string }[];
  tools?: { function: { name: string } }[];
};

export const submit = (core: TestCore, conversationId: string, message: string) =>
  core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }),
  );

export function lastUserText(body: Body): string {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const msg = body.messages[i]!;
    if (msg.role === 'user') {
      return typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
    }
  }
  return '';
}

export function toolMsgsAfterLastUser(body: Body): { content: string; tool_call_id?: string }[] {
  let lastUser = -1;
  for (let i = body.messages.length - 1; i >= 0; i--) {
    if (body.messages[i]!.role === 'user') {
      lastUser = i;
      break;
    }
  }
  return body.messages
    .slice(lastUser + 1)
    .filter(m => m.role === 'tool')
    .map(m => ({
      content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    }));
}

export function systemTextOf(body: Body): string {
  return JSON.stringify(body.messages.filter(m => m.role === 'system'));
}

export async function containsCanary(root: string, canary: string): Promise<boolean> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    if (bytes.includes(canary)) return true;
  }
  return false;
}

export async function durableEntries(
  capture: ReturnType<typeof createContextCapture>,
  conversationId: string,
): Promise<readonly EntryRecord[]> {
  const native = await capture.context.use('conversations').resolve(conversationId);
  return (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
}
