import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ConversationMessage } from '../conversations/index.js';
import { openSearchIndex, snippetOf, type SessionSource } from './search.js';

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';

/** Conversations as the conversations Module's api gives them, with messages that can grow. */
function sessions(): SessionSource & {
  add(id: string, role: ConversationMessage['role'], text: string): void;
  replace(id: string, list: ConversationMessage[]): void;
  project: Map<string, string>;
} {
  const messages = new Map<string, ConversationMessage[]>();
  const project = new Map<string, string>();
  return {
    project,
    add(id, role, text) {
      const list = messages.get(id) ?? [];
      list.push({
        entry: list.length + 1,
        role,
        text,
        at: new Date(Date.UTC(2026, 10, 7, 9, list.length)).toISOString(),
      });
      messages.set(id, list);
    },
    replace(id, list) {
      messages.set(id, list);
    },
    async list() {
      return [...messages.keys()].map(id => ({
        conversationId: id,
        title: `Talk ${id.slice(0, 1)}`,
        project: project.has(id) ? { cwd: project.get(id)! } : null,
      }));
    },
    async messages(id, after) {
      const list = (messages.get(id) ?? []).filter(message => after === undefined || message.entry > after);
      return { messages: list, last: list.at(-1)?.entry ?? after };
    },
  };
}

test('a snippet shows the text around the first word found', () => {
  assert.equal(snippetOf('short text', ['text']), 'short text');
  const long = `${'a'.repeat(300)} needle ${'b'.repeat(300)}`;
  const snippet = snippetOf(long, ['NEEDLE']);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…') && snippet.includes('needle'));
});

test('session search reads only new messages, filters by project, and leaves out one conversation on request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-sessions-'));
  const source = sessions();
  const read: (number | undefined)[] = [];
  const counting: SessionSource = {
    list: () => source.list(),
    messages: (id, after) => {
      read.push(after);
      return source.messages(id, after);
    },
  };
  let index = await openSearchIndex(join(root, 'index.sqlite'));
  const search = async (query: string, options?: { project?: string; except?: string }) => {
    await index.refresh(counting);
    return index.searchSessions(query, 10, options).map(hit => `${hit.title}/${hit.role}: ${hit.snippet}`);
  };
  try {
    source.add(ONE, 'owner', '我们把部署脚本放在 scripts/deploy.sh');
    source.add(ONE, 'wivyn', '好的，我记下了。');
    source.project.set(ONE, '/work/site');
    source.add(TWO, 'owner', '部署之前要先备份数据库');
    assert.deepEqual(await search('部署脚本'), ['Talk 1/owner: 我们把部署脚本放在 scripts/deploy.sh']);
    assert.equal((await search('部署')).length, 2);
    assert.deepEqual(await search('部署', { project: '/work/site' }), [
      'Talk 1/owner: 我们把部署脚本放在 scripts/deploy.sh',
    ]);
    assert.deepEqual(await search('部署', { except: ONE }), ['Talk 2/owner: 部署之前要先备份数据库']);
    assert.deepEqual(await search('记下'), ['Talk 1/wivyn: 好的，我记下了。']);

    read.length = 0;
    source.add(TWO, 'wivyn', '备份已经完成。');
    assert.deepEqual(await search('备份已经'), ['Talk 2/wivyn: 备份已经完成。']);
    assert.deepEqual(read, [2, 1], 'each conversation is read after the last entry indexed');
    const before = await search('部署');
    index.close();
    await writeFile(join(root, 'index.sqlite'), 'corrupt index');
    index = await openSearchIndex(join(root, 'index.sqlite'));
    await index.refresh(source);
    assert.deepEqual(
      index.searchSessions('部署', 10).map(hit => `${hit.title}/${hit.role}: ${hit.snippet}`),
      before,
    );
  } finally {
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('search index rebuilds pre-upgrade schema version 0 databases and supports per-conversation invalidation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-search-version-'));
  const dbPath = join(root, 'index.sqlite');
  try {
    // Seed a pre-upgrade index (PRAGMA user_version = 0) containing a stale owner-role legacy report row.
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT, last INTEGER);
      CREATE VIRTUAL TABLE messages USING fts5(text, conversation UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'trigram');
      INSERT INTO conversations (id, title, project, last) VALUES ('${ONE}', 'Talk 1', NULL, 2);
      INSERT INTO messages (text, conversation, role, at) VALUES ('STALE_LEGACY_REPORT_TOKEN', '${ONE}', 'owner', '2026-01-01T00:00:00.000Z');
    `);
    legacyDb.close();

    const source = sessions();
    source.add(ONE, 'owner', 'FRESH_OWNER_MESSAGE_TOKEN');
    source.add(ONE, 'wivyn', 'FRESH_WIVYN_REPLY_TOKEN');

    const index = await openSearchIndex(dbPath);
    try {
      await index.refresh(source);
      assert.equal(index.searchSessions('STALE_LEGACY_REPORT_TOKEN', 10).length, 0);
      assert.equal(index.searchSessions('FRESH_OWNER_MESSAGE_TOKEN', 10).length, 1);

      // Even at the current schema version, invalidating one conversation forces a full re-index of it.
      source.replace(ONE, [
        { entry: 1, role: 'wivyn', text: 'ONLY_WIVYN_AFTER_MIGRATION', at: '2026-01-01T00:00:02.000Z' },
      ]);
      index.invalidate(ONE);
      await index.refresh(source);
      assert.equal(index.searchSessions('FRESH_OWNER_MESSAGE_TOKEN', 10).length, 0);
      assert.equal(index.searchSessions('ONLY_WIVYN_AFTER_MIGRATION', 10).length, 1);
    } finally {
      index.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('search index migrates populated schema version 1 databases and purges stale continuation/candidate/narration rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-search-v1-migration-'));
  const dbPath = join(root, 'index.sqlite');
  try {
    const v1Db = new DatabaseSync(dbPath);
    v1Db.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT, last INTEGER);
      CREATE VIRTUAL TABLE messages USING fts5(text, conversation UNINDEXED, role UNINDEXED, at UNINDEXED, tokenize = 'trigram');
      PRAGMA user_version = 1;
      INSERT INTO conversations (id, title, project, last) VALUES ('${ONE}', 'Talk 1', NULL, 10);
      INSERT INTO messages (text, conversation, role, at) VALUES ('STALE_V1_CONTINUATION_PROMPT', '${ONE}', 'owner', '2026-01-01T00:00:01.000Z');
      INSERT INTO messages (text, conversation, role, at) VALUES ('STALE_V1_CANDIDATE_DRAFT', '${ONE}', 'wivyn', '2026-01-01T00:00:02.000Z');
      INSERT INTO messages (text, conversation, role, at) VALUES ('STALE_V1_TOOL_NARRATION', '${ONE}', 'wivyn', '2026-01-01T00:00:03.000Z');
    `);
    v1Db.close();

    const source = sessions();
    source.add(ONE, 'owner', 'REAL_OWNER_AFTER_V2_REBUILD');
    source.add(ONE, 'wivyn', 'FINAL_SETTLED_REPLY_V2');

    const index = await openSearchIndex(dbPath);
    try {
      await index.refresh(source);
      assert.equal(index.searchSessions('STALE_V1_CONTINUATION_PROMPT', 10).length, 0);
      assert.equal(index.searchSessions('STALE_V1_CANDIDATE_DRAFT', 10).length, 0);
      assert.equal(index.searchSessions('STALE_V1_TOOL_NARRATION', 10).length, 0);
      assert.equal(index.searchSessions('REAL_OWNER_AFTER_V2_REBUILD', 10).length, 1);
      assert.equal(index.searchSessions('FINAL_SETTLED_REPLY_V2', 10).length, 1);
    } finally {
      index.close();
    }

    const checkDb = new DatabaseSync(dbPath);
    try {
      const version = Number(
        (checkDb.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0,
      );
      assert.equal(version, 2);
    } finally {
      checkDb.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
