import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConversationMessage } from '../conversations/index.js';
import { openSearchIndex, snippetOf, type SessionSource } from './search.js';

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';

/** Conversations as the conversations Module's api gives them, with messages that can grow. */
function sessions(): SessionSource & {
  add(id: string, role: ConversationMessage['role'], text: string): void;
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
