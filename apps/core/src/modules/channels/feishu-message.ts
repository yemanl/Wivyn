import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import { IMAGE_LIMITS, type MessageImage } from '@wivyn/protocol';
import { z } from 'zod';
import { atomicWriteFile } from '../../runtime/atomic-file.js';
import type { FeishuClient, FeishuEvent, MediaKind } from './feishu-client.js';

export const FILE_LIMIT = 10 * 1024 * 1024;
const imageLimit = Math.floor(IMAGE_LIMITS.bytes / 4) * 3;
const key = z.string().regex(/^[\w-]{1,512}$/);
const post = z.object({
  title: z.string().optional(),
  content: z.array(z.array(z.object({
    tag: z.string(), text: z.string().optional(), href: z.string().optional(),
    user_name: z.string().optional(), image_key: key.optional(),
  }))),
});
type Resource = { kind: MediaKind; key: string; name?: string | undefined };

export function messageContent(message: FeishuEvent['message'], bot: string) {
  const body = JSON.parse(message.content) as unknown;
  const resources: Resource[] = [];
  let text = '';
  switch (message.message_type) {
    case 'text': text = z.object({ text: z.string() }).parse(body).text; break;
    case 'post': {
      const localized = z.union([post, z.record(z.string(), post)]).parse(body);
      const data = Array.isArray(localized.content) ? post.parse(localized) : post.parse(Object.values(localized)[0]);
      const lines = [data.title ?? ''];
      for (const line of data.content) {
        lines.push(line.map(node => {
          if (node.tag === 'img' && node.image_key) resources.push({ kind: 'image', key: node.image_key });
          if (node.tag === 'a') return [node.text, node.href].filter(Boolean).join(' ');
          return node.text ?? node.user_name ?? '';
        }).join(''));
      }
      text = lines.join('\n');
      break;
    }
    case 'image': resources.push({ kind: 'image', key: z.object({ image_key: key }).parse(body).image_key }); break;
    case 'file': {
      const file = z.object({ file_key: key, file_name: z.string().optional() }).parse(body);
      resources.push({ kind: 'file', key: file.file_key, name: file.file_name });
      break;
    }
    default: return undefined;
  }
  for (const mention of message.mentions ?? []) {
    if (mention.key) text = text.replaceAll(mention.key, () => mention.id.open_id === bot ? '' : '@' + mention.name);
  }
  if (resources.length > IMAGE_LIMITS.count) throw new Error('too_many_resources');
  return { text: text.trim(), resources };
}

export function feishuId(app: string, chat: string, message?: string) {
  const bytes = createHash('sha256').update(JSON.stringify(['feishu', app, chat, message])).digest();
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function bounded(stream: Readable, limit: number, signal: AbortSignal) {
  const parts: Buffer[] = [];
  let size = 0;
  const cancel = () => stream.destroy();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for await (const part of stream) {
      size += part.length;
      if (size > limit) throw new Error('resource_too_large');
      parts.push(Buffer.from(part));
    }
    signal.throwIfAborted();
    if (!size) throw new Error('empty_resource');
    return Buffer.concat(parts, size);
  } finally {
    signal.removeEventListener('abort', cancel);
    stream.destroy();
  }
}

function mediaType(data: Buffer): MessageImage['mediaType'] {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw new Error('unsupported_image');
}

export async function attachments(
  client: Pick<FeishuClient, 'download'>, messageId: string, resources: Resource[], folder: string, signal: AbortSignal, redact = (text: string) => text,
) {
  const files: string[] = [];
  const images: MessageImage[] = [];
  for (const item of resources) {
    signal.throwIfAborted();
    const stream = await client.download(messageId, item.kind, item.key);
    const data = await bounded(stream, item.kind === 'image' ? imageLimit : FILE_LIMIT, signal);
    if (item.kind === 'image') {
      images.push({ mediaType: mediaType(data), data: data.toString('base64') });
    } else {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const name = basename(redact(item.name || 'attachment')).replace(/[^\p{L}\p{N}._-]/gu, '_').slice(-60);
      const path = join(folder, 'file-' + name);
      await atomicWriteFile(path, data, { mode: 0o600 });
      files.push(path);
    }
  }
  return { ...(files.length ? { files } : {}), ...(images.length ? { images } : {}) };
}

/** Keep files available through queued turns and recovery. Reap abandoned downloads after a day. */
export async function pruneAttachments(directory: string, now: number) {
  for (const name of await readdir(directory).catch(() => [])) {
    if (!/^[a-f0-9-]{36}$/.test(name)) continue;
    const path = join(directory, name);
    const info = await stat(path).catch(() => undefined);
    if (info && now - info.mtimeMs > 86_400_000) await rm(path, { recursive: true, force: true });
  }
}

/** Feishu limits the encoded content. Count JSON bytes and never split a Unicode code point. */
export function feishuChunks(text: string) {
  const chunks: string[] = [];
  let chunk = '';
  let bytes = 0;
  for (const char of text) {
    const length = Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes + length > 12_000) { chunks.push(chunk); chunk = ''; bytes = 0; }
    chunk += char;
    bytes += length;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}
