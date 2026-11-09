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
  message: string;
  /** The project's directory; null for a conversation without one, which works in the owner's home. */
  cwd: string | null;
}) => Promise<readonly InputPart[]>;

declare module '../../runtime/module.js' {
  /** `conversations.input`: what a Module adds to each owner's message before the model reads it. */
  interface ContributionPoints { 'conversations.input': InputContribution }
}

/**
 * What the model reads of an owner's message: the typed text first, then its images, then what each Module adds. Only
 * the text when nothing is added. Whatever reads a message back takes its first block as what the owner typed.
 */
export function inputOf(message: string, images: readonly MessageImage[], added: readonly InputPart[][]) {
  const parts: InputPart[] = [...images.map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mediaType })), ...added.flat()];
  return parts.length ? [{ type: 'text' as const, text: message }, ...parts] : message;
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
      readFile(file(requestId), 'utf8').then(text => ImagesSchema.parse(JSON.parse(text)), () => []),
    drop: (requestId: string) => rm(file(requestId), { force: true }),
    /** The request IDs with images waiting. */
    ids: async () => (await readdir(folder()).catch(() => [])).flatMap(name => name.endsWith('.json') ? [name.slice(0, -5)] : []),
  };
}
