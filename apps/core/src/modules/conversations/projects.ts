import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { SidebarProjectSchema, type ConversationMetadata, type ProjectUpdate } from '@wivyn/protocol';
import { projectDirectory } from './project.js';

const saved = z
  .array(SidebarProjectSchema.extend({ hidden: z.boolean() }))
  .refine(items => new Set(items.map(item => item.cwd)).size === items.length);

/** Called on the conversations mutation queue. Hidden entries keep removed projects from being rediscovered. */
export function projectList(path: string, now: () => number) {
  async function read(conversations: ConversationMetadata[]) {
    const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    });
    const entries = saved.parse(JSON.parse(text));
    let discovered = false;
    for (const conversation of [...conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const cwd = conversation.project?.cwd;
      if (cwd && !entries.some(item => item.cwd === cwd)) {
        entries.push({ cwd, pinned: false, hidden: false, lastUsedAt: conversation.updatedAt });
        discovered = true;
      }
    }
    if (discovered) await write(entries);
    return entries;
  }
  const visible = (entries: z.infer<typeof saved>) =>
    entries
      .filter(item => !item.hidden)
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          b.lastUsedAt.localeCompare(a.lastUsedAt) ||
          a.cwd.localeCompare(b.cwd),
      )
      .map(({ hidden: _hidden, ...item }) => item);
  async function write(entries: z.infer<typeof saved>) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(saved.parse(entries), null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return {
    async directories(conversations: ConversationMetadata[]) {
      return (await read(conversations)).map(entry => entry.cwd);
    },
    async list(conversations: ConversationMetadata[]) {
      return visible(await read(conversations));
    },
    async update(input: ProjectUpdate, conversations: ConversationMetadata[]) {
      const entries = await read(conversations);
      const cwd = input.action === 'add' ? await projectDirectory(input.cwd) : input.cwd;
      let entry = entries.find(item => item.cwd === cwd);
      if (input.action === 'add') {
        if (!entry) {
          entry = { cwd, pinned: false, hidden: false, lastUsedAt: new Date(now()).toISOString() };
          entries.push(entry);
        }
        entry.hidden = false;
        entry.lastUsedAt = new Date(now()).toISOString();
      } else if (entry) {
        if (input.action === 'remove') entry.hidden = true;
        else entry.pinned = input.pinned;
      }
      await write(entries);
      return visible(entries);
    },
    async touch(cwd: string, conversations: ConversationMetadata[]) {
      const entries = await read(conversations);
      const entry = entries.find(item => item.cwd === cwd);
      if (entry && !entry.hidden) {
        entry.lastUsedAt = new Date(now()).toISOString();
        await write(entries);
      }
    },
  };
}
