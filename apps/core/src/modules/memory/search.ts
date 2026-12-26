import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import type { ConversationMessage } from '../conversations/index.js';
import type { SessionHit } from './types.js';

/** What the index reads conversations through: the conversations Module's api. */
export type SessionSource = {
  list(): Promise<
    readonly { conversationId: string; title: string; project?: { cwd: string } | null | undefined }[]
  >;
  messages(
    conversationId: string,
    after?: number,
  ): Promise<{ messages: readonly ConversationMessage[]; last: number | undefined }>;
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT, last INTEGER);
  CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(text, conversation UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'trigram');
`;

/** A stored message is cut here: the index finds conversations, it does not keep them. */
const MESSAGE_LIMIT = 20_000;
const SNIPPET = 240;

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

const PRAGMAS = 'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;';
/** Bump whenever message filtering semantics change so pre-upgrade derived FTS indexes rebuild once. */
const INDEX_SCHEMA_VERSION = 1;

/** Rebuildable index of original owner and assistant messages, without tool output or injected thoughts. */
export async function openSearchIndex(path: string) {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
    db.exec(PRAGMAS);
    db.exec(SCHEMA);
  } catch {
    // The conversation ledger remains authoritative if the derived index is corrupt.
    await rm(path, { force: true });
    db = new DatabaseSync(path);
    db.exec(PRAGMAS);
    db.exec(SCHEMA);
  }
  const currentVersion = Number(
    (db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0,
  );
  if (currentVersion !== INDEX_SCHEMA_VERSION) {
    db.exec(`BEGIN; DELETE FROM messages; DELETE FROM conversations; PRAGMA user_version = ${INDEX_SCHEMA_VERSION}; COMMIT;`);
  }

  const selectKnownStmt = db.prepare('SELECT id, title, project, last FROM conversations');
  selectKnownStmt.setReturnArrays(true);
  const dataVersionStmt = db.prepare('PRAGMA data_version');
  dataVersionStmt.setReturnArrays(true);
  const insertMsgStmt = db.prepare('INSERT INTO messages (text, conversation, role, at) VALUES (?, ?, ?, ?)');
  const upsertConvStmt = db.prepare(
    'INSERT INTO conversations (id, title, project, last) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, project = excluded.project, last = excluded.last',
  );
  const deleteMsgsStmt = db.prepare('DELETE FROM messages WHERE conversation = ?');
  const deleteConvStmt = db.prepare('DELETE FROM conversations WHERE id = ?');
  const searchStmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const queryResultCache = new Map<string, SessionHit[]>();
  let indexVersion = 0;

  type KnownRow = { id: string; title: string; project: string | null; last: number | null };
  let knownMap: Map<string, KnownRow> | null = null;
  let knownDataVersion = -1;

  function loadKnown(): Map<string, KnownRow> {
    const dv = (dataVersionStmt.get() as unknown as [number])[0];
    if (knownMap && dv === knownDataVersion) return knownMap;
    const map = new Map<string, KnownRow>();
    for (const row of selectKnownStmt.all() as unknown as [string, string, string | null, number | null][]) {
      map.set(row[0], { id: row[0], title: row[1], project: row[2], last: row[3] });
    }
    knownMap = map;
    knownDataVersion = dv;
    return map;
  }

  const transaction = (work: () => void) => {
    db.exec('BEGIN');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  /** Add the messages each conversation gained since the last refresh, and keep titles and projects current. */
  async function refreshSessions(source: SessionSource) {
    const known = loadKnown();
    const listed = await source.list();
    const count = listed.length;

    // Issue all incremental message checks concurrently instead of awaiting 200 serial hops.
    const msgPromises: Promise<{ messages: readonly ConversationMessage[]; last: number | undefined }>[] = new Array(
      count,
    );
    let knownHits = 0;
    for (let i = 0; i < count; i++) {
      const conversation = listed[i]!;
      const prev = known.get(conversation.conversationId);
      if (prev !== undefined) knownHits++;
      msgPromises[i] = source.messages(conversation.conversationId, prev?.last ?? undefined);
    }
    const fetched = await Promise.all(msgPromises);

    const pendingWrites: {
      conversation: (typeof listed)[number];
      messages: readonly ConversationMessage[];
      last: number | null;
      project: string | null;
    }[] = [];

    for (let i = 0; i < count; i++) {
      const conversation = listed[i]!;
      const prev = known.get(conversation.conversationId);
      const { messages, last } = fetched[i]!;
      const nextLast = last ?? null;
      const nextProject = conversation.project?.cwd ?? null;
      if (
        messages.length === 0 &&
        prev !== undefined &&
        prev.title === conversation.title &&
        prev.project === nextProject &&
        prev.last === nextLast
      ) {
        continue;
      }
      pendingWrites.push({ conversation, messages, last: nextLast, project: nextProject });
    }

    // Fast skip deletion scan when every known conversation is still present in `listed`.
    let toDelete: string[] | null = null;
    if (knownHits < known.size) {
      const listedIds = new Set<string>();
      for (let i = 0; i < count; i++) listedIds.add(listed[i]!.conversationId);
      toDelete = [];
      for (const id of known.keys()) {
        if (!listedIds.has(id)) toDelete.push(id);
      }
    }

    if (pendingWrites.length === 0 && (!toDelete || toDelete.length === 0)) return;

    transaction(() => {
      for (let i = 0; i < pendingWrites.length; i++) {
        const item = pendingWrites[i]!;
        const cid = item.conversation.conversationId;
        for (let j = 0; j < item.messages.length; j++) {
          const message = item.messages[j]!;
          insertMsgStmt.run(message.text.slice(0, MESSAGE_LIMIT), cid, message.role, message.at);
        }
        upsertConvStmt.run(cid, item.conversation.title, item.project, item.last);
        known.set(cid, { id: cid, title: item.conversation.title, project: item.project, last: item.last });
      }
      if (toDelete) {
        for (let i = 0; i < toDelete.length; i++) {
          const id = toDelete[i]!;
          deleteMsgsStmt.run(id);
          deleteConvStmt.run(id);
          known.delete(id);
        }
      }
    });
    indexVersion++;
    queryResultCache.clear();
  }

  return {
    refresh: refreshSessions,
    invalidate(conversationId?: string): void {
      transaction(() => {
        if (conversationId === undefined) {
          db.exec('DELETE FROM messages; DELETE FROM conversations;');
        } else {
          deleteMsgsStmt.run(conversationId);
          deleteConvStmt.run(conversationId);
        }
      });
      if (conversationId === undefined) {
        knownMap = null;
      } else {
        knownMap?.delete(conversationId);
      }
      indexVersion++;
      queryResultCache.clear();
    },
    searchSessions(
      query: string,
      limit: number,
      { project, except }: { project?: string | undefined; except?: string | undefined } = {},
    ): SessionHit[] {
      const terms = termsOf(query);
      if (!terms.length) return [];
      const cacheKey = `${indexVersion}\0${limit}\0${project ?? ''}\0${except ?? ''}\0${terms.join('\x1f')}`;
      const cached = queryResultCache.get(cacheKey);
      if (cached) return cached;

      const { where, params, ranked } = matching('messages', terms);
      const filters = [
        where,
        ...(project ? ['conversations.project = ?'] : []),
        ...(except ? ['conversations.id != ?'] : []),
      ].join(' AND ');
      const sql = `SELECT messages.text, messages.role, messages.at, conversations.id, conversations.title, conversations.project
        FROM messages JOIN conversations ON conversations.id = messages.conversation
        WHERE ${filters} ORDER BY ${ranked ? 'bm25(messages), ' : ''}messages.at DESC LIMIT ?`;
      let stmt = searchStmtCache.get(sql);
      if (!stmt) {
        if (searchStmtCache.size >= 64) searchStmtCache.clear();
        stmt = db.prepare(sql);
        searchStmtCache.set(sql, stmt);
      }
      const rows = stmt.all(...params, ...(project ? [project] : []), ...(except ? [except] : []), limit) as {
        text: string;
        role: SessionHit['role'];
        at: string;
        id: string;
        title: string;
        project: string | null;
      }[];
      const result = rows.map(row => ({
        conversationId: row.id,
        title: row.title,
        project: row.project,
        role: row.role,
        at: row.at,
        snippet: snippetOf(row.text, terms),
      }));
      if (queryResultCache.size >= 128) queryResultCache.clear();
      queryResultCache.set(cacheKey, result);
      return result;
    },
    close: () => db.close(),
  };
}
export type SearchIndex = Awaited<ReturnType<typeof openSearchIndex>>;
