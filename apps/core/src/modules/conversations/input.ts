import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { MessageImageSchema, type MessageImage } from '@wivyn/protocol';

/** Content the model reads after the owner's message. */
export type InputPart = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/**
 * What a Module adds to an owner's message before the model reads it, such as the files the message mentions. It is
 * asked once per message, when the message first goes in, and again after a restart only for a message that never
 * reached the model. The transcript, the title and memory keep the message as the owner typed it. One that throws adds
 * nothing.
 */
export type InputContribution = (input: {
  conversationId: string;
  requestId: string;
  message: string;
  files: readonly string[];
  /** The project's directory; null for a conversation without one, which works in the owner's home. */
  cwd: string | null;
}) => Promise<readonly InputPart[]>;

declare module '../../runtime/module.js' {
  /** `conversations.input`: what a Module adds to each owner's message before the model reads it. */
  interface ContributionPoints {
    'conversations.input': InputContribution;
  }
}

/**
 * What the model reads of an owner's message: the typed text first (when non-empty), then its images, then what each
 * Module adds. Text alone stays plain text; attachment-only sends omit the empty text block so providers accept them.
 */
export function inputOf(
  message: string,
  images: readonly MessageImage[],
  added: readonly InputPart[][],
  files: readonly string[] = [],
) {
  const parts: InputPart[] = [
    ...images.map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mediaType })),
    ...added.flat(),
  ];
  if (message) return parts.length ? [{ type: 'text' as const, text: message }, ...parts] : message;
  if (parts.length) return parts;
  return files.length
    ? [{ type: 'text' as const, text: files.map(path => `<file path=${JSON.stringify(path)} />`).join('\n') }]
    : message;
}

const ImagesSchema = z.array(MessageImageSchema);

/**
 * A message's images between admission and the model: the ledger keeps only text, so they wait in a file of their own
 * until the message is submitted, and a start after a crash in between still submits them.
 */
export function waitingImages(directory: () => string) {
  const folder = () => join(directory(), 'waiting');
  const file = (requestId: string) => join(folder(), `${requestId}.json`);
  return {
    async keep(requestId: string, images: readonly MessageImage[]) {
      await mkdir(folder(), { recursive: true });
      const temporary = `${file(requestId)}.tmp`;
      await writeFile(temporary, JSON.stringify(images));
      await rename(temporary, file(requestId));
    },
    /** The images kept for `requestId`, none when there are none or they cannot be read. */
    read: async (requestId: string): Promise<MessageImage[]> =>
      readFile(file(requestId), 'utf8').then(
        text => ImagesSchema.parse(JSON.parse(text)),
        () => [],
      ),
    drop: (requestId: string) => rm(file(requestId), { force: true }),
    /** The request IDs with images waiting. */
    ids: async () =>
      (await readdir(folder()).catch(() => [])).flatMap(name =>
        name.endsWith('.json') ? [name.slice(0, -5)] : [],
      ),
  };
}

const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * Persists owner-sent images as local files so the native app can render real thumbnails and lightbox previews
 * without shipping multi-megabyte base64 blobs on every transcript snapshot.
 */
export function storedImages(directory: () => string) {
  const folder = () => join(directory(), 'attachments');
  const cache = new Map<string, string[]>();
  const sanitize = (key: string) => key.replace(/[^a-zA-Z0-9._-]/g, '_');

  async function writeBlocks(
    key: string,
    blocks: readonly { data: string; mimeType: string }[],
  ): Promise<string[]> {
    if (!blocks.length) return [];
    const safeKey = sanitize(key);
    const dir = folder();
    await mkdir(dir, { recursive: true });
    const paths: string[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      const ext = IMAGE_EXT[block.mimeType] ?? 'png';
      const target = join(dir, `${safeKey}-${i}.${ext}`);
      if (!existsSync(target)) {
        const tmp = `${target}.tmp`;
        await writeFile(tmp, Buffer.from(block.data, 'base64'));
        await rename(tmp, target);
      }
      paths.push(target);
    }
    cache.set(key, paths);
    return paths;
  }

  return {
    save: (requestId: string, images: readonly MessageImage[]) =>
      writeBlocks(
        requestId,
        images.map(img => ({ data: img.data, mimeType: img.mediaType })),
      ),
    materialize: async (
      key: string,
      blocks: readonly { data: string; mimeType: string }[],
    ): Promise<string[]> => {
      const hit = cache.get(key);
      if (hit && hit.length === blocks.length && hit.every(p => existsSync(p))) return hit;
      return writeBlocks(key, blocks);
    },
    paths: (key: string): string[] | undefined => {
      const hit = cache.get(key);
      return hit?.length ? hit : undefined;
    },
  };
}
