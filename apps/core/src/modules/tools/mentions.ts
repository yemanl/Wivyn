import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { FILE_SEARCH_LIMITS } from '@wivyn/protocol';
import type { InputPart } from '../conversations/index.js';
import { filesUnder } from './search.js';

/** `files`: the mentions of one message attached at most. `bytes`: the bytes of one file attached whole. `total`: of all. */
export const MENTION_LIMITS = { files: 10, bytes: 100_000, total: 250_000 } as const;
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

/** One mention as the model reads it: the file whole, or why it is left for the model to read itself. */
async function attach(cwd: string, mention: string, room: number): Promise<{ part: InputPart; bytes: number } | undefined> {
  for (const path of pathsOf(mention)) {
    const file = where(cwd, path);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) continue;
    const tag = `<file path=${JSON.stringify(path)}`;
    const limit = Math.min(MENTION_LIMITS.bytes, room);
    if (info.size > limit) return { part: { type: 'text', text: `${tag} omitted="${sizeOf(info.size)}, too large to attach; read the parts you need" />` }, bytes: 0 };
    const handle = await open(file);
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(info.size), 0, info.size, 0);
      const content = buffer.subarray(0, bytesRead);
      if (content.includes(0)) return { part: { type: 'text', text: `${tag} omitted="binary file; read it with your tools if you need it" />` }, bytes: 0 };
      return { part: { type: 'text', text: `${tag}>\n${content.toString('utf8')}\n</file>` }, bytes: bytesRead };
    } finally { await handle.close(); }
  }
  return undefined;
}

/**
 * The files a message mentions, attached for the model: each small text file whole, a large or binary one as a note to
 * read it. A mention that is not a file stays plain text. Paths resolve against the conversation's directory.
 */
export async function attachMentions(message: string, cwd: string): Promise<InputPart[]> {
  const parts: InputPart[] = [];
  let room: number = MENTION_LIMITS.total;
  for (const mention of mentionsIn(message)) {
    if (parts.length === MENTION_LIMITS.files) break;
    const attached = await attach(cwd, mention, room);
    if (!attached) continue;
    parts.push(attached.part);
    room -= attached.bytes;
  }
  return parts;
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
export function fileLists() {
  const lists = new Map<string, { at: number; files: Promise<string[]> }>();
  return (root: string) => {
    const cached = lists.get(root);
    if (cached && Date.now() - cached.at < LIST_MS) return cached.files;
    const files = filesUnder(root);
    lists.set(root, { at: Date.now(), files });
    files.catch(() => lists.delete(root));
    return files;
  };
}
