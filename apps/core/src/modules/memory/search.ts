import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryHit, SessionHit } from '@wivyn/protocol';
import type { ConversationMessage } from '../conversations/index.js';

/** What the index reads conversations through: the conversations Module's api. */
export type SessionSource = {
  list(): Promise<readonly { conversationId: string; title: string; project?: { cwd: string } | null | undefined }[]>;
  messages(conversationId: string, after?: number): Promise<{ messages: readonly ConversationMessage[]; last: number | undefined }>;
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, stamp TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT, last INTEGER);
  CREATE VIRTUAL TABLE IF NOT EXISTS paragraphs USING fts5(text, path UNINDEXED, line UNINDEXED, tokenize = 'trigram');
  CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(text, conversation UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'trigram');
`;

/** A stored message is cut here: the index finds conversations, it does not keep them. */
const MESSAGE_LIMIT = 20_000;
const SNIPPET = 240;

/** A file's paragraphs, separated by blank lines, each with the line it starts on. */
export function paragraphsOf(text: string): { line: number; text: string }[] {
  const paragraphs: { line: number; text: string }[] = [];
  let lines: string[] = [];
  let start = 0;
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim()) {
      if (!lines.length) start = index + 1;
      lines.push(line);
    } else if (lines.length) {
      paragraphs.push({ line: start, text: lines.join('\n') });
      lines = [];
    }
  });
  if (lines.length) paragraphs.push({ line: start, text: lines.join('\n') });
  return paragraphs;
}

/** Up to eight distinct words of a query; a word matches as a substring. */
export function termsOf(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/).filter(Boolean))].slice(0, 8);
}

/** The text around the first term found, on one line. */
export function snippetOf(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase();
  const found = terms.map(term => lower.indexOf(term.toLowerCase())).filter(index => index >= 0);
  const at = found.length ? Math.min(...found) : 0;
  const from = Math.max(0, at - SNIPPET / 3);
  const to = Math.min(text.length, from + SNIPPET);
  return `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`;
}

/**
 * The match condition for an FTS5 trigram table. Words of three characters or more go through the index; shorter ones,
 * which trigrams cannot match, become a substring condition on the text.
 */
function matching(table: string, terms: readonly string[]) {
  const indexed = terms.filter(term => [...term].length >= 3);
  const short = terms.filter(term => [...term].length < 3);
  const clauses: string[] = [];
  const params: string[] = [];
  if (indexed.length) {
    clauses.push(`${table} MATCH ?`);
    params.push(indexed.map(term => `"${term.replaceAll('"', '""')}"`).join(' AND '));
  }
  for (const term of short) {
    clauses.push(`${table}.text LIKE ? ESCAPE '\\'`);
    params.push(`%${term.replace(/[\\%_]/g, character => `\\${character}`)}%`);
  }
  return { where: clauses.join(' AND '), params, ranked: indexed.length > 0 };
}

/**
 * Memory's full-text index of the memory files and of the owner's and Wivyn's messages (ADR-0018). It lives in one
 * SQLite file of its own and is derived: `refresh` brings it up to date with the files that changed and the messages
 * that are new, and a deleted index is rebuilt by the next refresh.
 */
export async function openSearchIndex(path: string) {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
    db.exec(SCHEMA);
  } catch {
    // An index that cannot be opened is rebuilt; the files and the database are the truth.
    await rm(path, { force: true });
    db = new DatabaseSync(path);
    db.exec(SCHEMA);
  }

  const transaction = (work: () => void) => {
    db.exec('BEGIN');
    try { work(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  };

  /** Re-index each memory file whose size or time changed, and forget the ones that are gone. */
  async function refreshFiles(files: readonly string[]) {
    const known = new Map((db.prepare('SELECT path, stamp FROM files').all() as { path: string; stamp: string }[]).map(row => [row.path, row.stamp]));
    const present = new Set<string>();
    for (const file of files) {
      const info = await stat(file).catch(() => undefined);
      if (!info?.isFile()) continue;
      present.add(file);
      const stamp = `${info.mtimeMs}:${info.size}`;
      if (known.get(file) === stamp) continue;
      const text = await readFile(file, 'utf8').catch(() => '');
      transaction(() => {
        db.prepare('DELETE FROM paragraphs WHERE path = ?').run(file);
        const insert = db.prepare('INSERT INTO paragraphs (text, path, line) VALUES (?, ?, ?)');
        for (const paragraph of paragraphsOf(text)) insert.run(paragraph.text, file, paragraph.line);
        db.prepare('INSERT INTO files (path, stamp) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET stamp = excluded.stamp').run(file, stamp);
      });
    }
    for (const file of known.keys()) {
      if (!present.has(file)) transaction(() => { db.prepare('DELETE FROM paragraphs WHERE path = ?').run(file); db.prepare('DELETE FROM files WHERE path = ?').run(file); });
    }
  }

  /** Add the messages each conversation gained since the last refresh, and keep titles and projects current. */
  async function refreshSessions(source: SessionSource) {
    const known = new Map((db.prepare('SELECT id, last FROM conversations').all() as { id: string; last: number | null }[]).map(row => [row.id, row.last ?? undefined]));
    const listed = await source.list();
    for (const conversation of listed) {
      const after = known.get(conversation.conversationId);
      const { messages, last } = await source.messages(conversation.conversationId, after);
      transaction(() => {
        const insert = db.prepare('INSERT INTO messages (text, conversation, role, at) VALUES (?, ?, ?, ?)');
        for (const message of messages) insert.run(message.text.slice(0, MESSAGE_LIMIT), conversation.conversationId, message.role, message.at);
        db.prepare('INSERT INTO conversations (id, title, project, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, project = excluded.project, last = excluded.last')
          .run(conversation.conversationId, conversation.title, conversation.project?.cwd ?? null, last ?? null);
      });
    }
    const ids = new Set(listed.map(conversation => conversation.conversationId));
    for (const id of known.keys()) {
      if (!ids.has(id)) transaction(() => { db.prepare('DELETE FROM messages WHERE conversation = ?').run(id); db.prepare('DELETE FROM conversations WHERE id = ?').run(id); });
    }
  }

  return {
    async refresh(files: readonly string[], sessions: SessionSource) {
      await refreshFiles(files);
      await refreshSessions(sessions);
    },
    searchMemory(query: string, limit: number): MemoryHit[] {
      const terms = termsOf(query);
      if (!terms.length) return [];
      const { where, params, ranked } = matching('paragraphs', terms);
      const rows = db.prepare(`SELECT text, path, line FROM paragraphs WHERE ${where} ORDER BY ${ranked ? 'bm25(paragraphs), ' : ''}path, line LIMIT ?`)
        .all(...params, limit) as { text: string; path: string; line: number }[];
      return rows.map(row => ({ path: row.path, line: Number(row.line), snippet: snippetOf(row.text, terms) }));
    },
    searchSessions(query: string, limit: number, { project, except }: { project?: string | undefined; except?: string | undefined } = {}): SessionHit[] {
      const terms = termsOf(query);
      if (!terms.length) return [];
      const { where, params, ranked } = matching('messages', terms);
      const filters = [where, ...project ? ['conversations.project = ?'] : [], ...except ? ['conversations.id != ?'] : []].join(' AND ');
      const rows = db.prepare(`SELECT messages.text, messages.role, messages.at, conversations.id, conversations.title, conversations.project
        FROM messages JOIN conversations ON conversations.id = messages.conversation
        WHERE ${filters} ORDER BY ${ranked ? 'bm25(messages), ' : ''}messages.at DESC LIMIT ?`)
        .all(...params, ...project ? [project] : [], ...except ? [except] : [], limit) as { text: string; role: SessionHit['role']; at: string; id: string; title: string; project: string | null }[];
      return rows.map(row => ({ conversationId: row.id, title: row.title, project: row.project, role: row.role, at: row.at, snippet: snippetOf(row.text, terms) }));
    },
    close: () => db.close(),
  };
}
export type SearchIndex = Awaited<ReturnType<typeof openSearchIndex>>;

/** Every memory file in the home: the curated ones, each project's memory, the daily notes and Vesper's log. */
export async function memoryFiles(home: string): Promise<string[]> {
  const listed = async (folder: string) => (await readdir(folder, { withFileTypes: true }).catch(() => []));
  const projects = (await listed(join(home, 'projects'))).filter(entry => entry.isDirectory()).map(entry => join(home, 'projects', entry.name, 'MEMORY.md'));
  const notes = (await listed(join(home, 'memory'))).filter(entry => entry.isFile() && entry.name.endsWith('.md')).map(entry => join(home, 'memory', entry.name));
  return [join(home, 'USER.md'), join(home, 'MEMORY.md'), join(home, 'VESPER.md'), ...projects, ...notes];
}
