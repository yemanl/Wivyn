import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { FILE_SEARCH_LIMITS } from '@wivyn/protocol';
import { systemNow } from '../../runtime/clock.js';
import type { InputPart } from '../conversations/index.js';
import { filesUnder } from './search.js';

/** `files`: the mentions/attachments of one message attached at most. `bytes`: the bytes of one file attached whole. `total`: of all. */
export const MENTION_LIMITS = { files: 10, bytes: 100_000, total: 250_000, directoryEntries: 50 } as const;
/** How long a project's file list serves searches before it is listed again. */
const LIST_MS = 10_000;

/** Punctuation that can end a sentence right after a path, in either language. */
const PUNCTUATION = /[,.;:!?)\]}'"，。；：！？）】」』、]/gu;

/**
 * The mentions in a message, each once, in order: `@` and what follows it up to a space or the next `@`. An `@` right
 * after a Latin letter, a digit or `_.+-` belongs to an email address, not a mention; after Chinese it is one.
 */
export function mentionsIn(message: string): string[] {
  return [...new Set([...message.matchAll(/(?<![\w.+-])@([^\s@]+)/gu)].map(match => match[1]!))];
}

/** The paths a mention may mean, longest first: all of it, then each part before a punctuation mark in it. */
export function pathsOf(mention: string): string[] {
  const cuts = [...mention.matchAll(PUNCTUATION)].map(match => match.index).filter(index => index > 0).reverse();
  return [...new Set([mention, ...cuts.map(index => mention.slice(0, index))])];
}

const where = (cwd: string, path: string) => resolve(cwd, path.startsWith('~/') ? `${homedir()}${path.slice(1)}` : path);
const sizeOf = (bytes: number) => bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

async function readAttachedFile(path: string, file: string, size: number, room: number): Promise<{ part: InputPart; bytes: number }> {
  const tag = `<file path=${JSON.stringify(path)}`;
  const limit = Math.min(MENTION_LIMITS.bytes, room);
  if (size > limit) return { part: { type: 'text', text: `${tag} omitted="${sizeOf(size)}, too large to attach; read the parts you need" />` }, bytes: 0 };
  const handle = await open(file).catch(() => undefined);
  if (!handle) return { part: { type: 'text', text: `${tag} omitted="not found or unreadable" />` }, bytes: 0 };
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size), 0, size, 0);
    const content = buffer.subarray(0, bytesRead);
    if (content.includes(0)) return { part: { type: 'text', text: `${tag} omitted="binary file; read it with your tools if you need it" />` }, bytes: 0 };
    return { part: { type: 'text', text: `${tag}>\n${content.toString('utf8')}\n</file>` }, bytes: bytesRead };
  } finally { await handle.close(); }
}

async function attachExplicit(path: string, target: string, room: number): Promise<{ part: InputPart; bytes: number }> {
  const info = await stat(target).catch(() => undefined);
  if (info?.isFile()) return readAttachedFile(path, target, info.size, room);
  if (info?.isDirectory()) {
    const entries = await readdir(target, { withFileTypes: true }).catch(() => undefined);
    if (!entries) return { part: { type: 'text', text: `<directory path=${JSON.stringify(path)} omitted="unreadable directory" />` }, bytes: 0 };
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    const shown = sorted.slice(0, MENTION_LIMITS.directoryEntries).map(entry => entry.isDirectory() ? `${entry.name}/` : entry.name);
    const extra = sorted.length > MENTION_LIMITS.directoryEntries ? ` truncated="${sorted.length - MENTION_LIMITS.directoryEntries} more"` : '';
    return {
      part: { type: 'text', text: `<directory path=${JSON.stringify(path)} entries=${JSON.stringify(shown.join(', '))}${extra} note="directory attached; inspect or read files inside with your tools" />` },
      bytes: 0,
    };
  }
  return { part: { type: 'text', text: `<file path=${JSON.stringify(path)} omitted="not found or unreadable" />` }, bytes: 0 };
}

/** One mention as the model reads it: the file whole, or why it is left for the model to read itself. */
async function attach(cwd: string, mention: string, room: number, seen: Set<string>): Promise<{ part: InputPart; bytes: number } | undefined> {
  for (const path of pathsOf(mention)) {
    const file = where(cwd, path);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) continue;
    if (seen.has(file)) return undefined;
    seen.add(file);
    return readAttachedFile(path, file, info.size, room);
  }
  return undefined;
}

/**
 * Explicit tray file/directory attachments plus inline `@` mentions, deduplicated by resolved target path.
 * Explicit attachments include directories and missing-path notes; inline `@` mentions that are not files stay plain text.
 */
export async function attachContext(message: string, files: readonly string[], cwd: string): Promise<InputPart[]> {
  const parts: InputPart[] = [];
  const seen = new Set<string>();
  let room: number = MENTION_LIMITS.total;
  for (const raw of files) {
    if (parts.length === MENTION_LIMITS.files) break;
    const path = raw.trim();
    if (!path) continue;
    const target = where(cwd, path);
    if (seen.has(target)) continue;
    seen.add(target);
    const attached = await attachExplicit(path, target, room);
    parts.push(attached.part);
    room -= attached.bytes;
  }
  for (const mention of mentionsIn(message)) {
    if (parts.length === MENTION_LIMITS.files) break;
    const attached = await attach(cwd, mention, room, seen);
    if (!attached) continue;
    parts.push(attached.part);
    room -= attached.bytes;
  }
  return parts;
}

/**
 * The files a message mentions, attached for the model: each small text file whole, a large or binary one as a note to
 * read it. A mention that is not a file stays plain text. Paths resolve against the conversation's directory.
 */
export async function attachMentions(message: string, cwd: string): Promise<InputPart[]> {
  return attachContext(message, [], cwd);
}

/**
 * How well `path` matches `query`, higher is better, or undefined when the query's characters are not all in it, in
 * order. A query the file's name holds matches there, else across the whole path. Characters in the name, at the start
 * of a word and right after one another count most; a name that starts with the query counts more; shorter paths win ties.
 */
function scoreOf(path: string, query: string): number | undefined {
  const text = path.toLowerCase();
  const name = text.lastIndexOf('/') + 1;
  return matchFrom(text, query, name) ?? (name > 0 ? matchFrom(text, query, 0) : undefined);
}

function matchFrom(text: string, query: string, from: number): number | undefined {
  const name = text.lastIndexOf('/') + 1;
  let score = 0;
  let at = from - 1;
  for (const char of query) {
    const found = text.indexOf(char, at + 1);
    if (found < 0) return undefined;
    score += 1 + (at >= from && found === at + 1 ? 5 : 0) + (found === 0 || '/-_. '.includes(text[found - 1]!) ? 3 : 0) + (found >= name ? 2 : 0);
    at = found;
  }
  if (text.startsWith(query, name)) score += 10;
  return score - text.length / 100;
}

/** The best `limit` of `files` for `query`; for an empty query, the shallowest. */
export function rankFiles(files: readonly string[], query: string, limit: number = FILE_SEARCH_LIMITS.files): string[] {
  const wanted = query.toLowerCase().replace(/\s+/g, '');
  if (!wanted) return [...files].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, limit);
  const scored: { file: string; score: number }[] = [];
  for (const file of files) {
    const score = scoreOf(file, wanted);
    if (score !== undefined) scored.push({ file, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, limit).map(item => item.file);
}

/** The files of each project, listed at most every `LIST_MS`, so a search per keystroke does not list them again. */
export function fileLists(now: () => number = systemNow) {
  const lists = new Map<string, { at: number; files: Promise<string[]> }>();
  return (root: string) => {
    const cached = lists.get(root);
    if (cached && now() - cached.at < LIST_MS) return cached.files;
    const files = filesUnder(root);
    lists.set(root, { at: now(), files });
    files.catch(() => lists.delete(root));
    return files;
  };
}
