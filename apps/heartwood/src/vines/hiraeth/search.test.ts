import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConversationMessage } from '../conversations/index.js';
import { memoryFiles, openSearchIndex, paragraphsOf, snippetOf, type SessionSource } from './search.js';

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';

/** Conversations as the conversations Vine's api gives them, with messages that can grow. */
function sessions(): SessionSource & { add(id: string, role: ConversationMessage['role'], text: string): void; project: Map<string, string> } {
  const messages = new Map<string, ConversationMessage[]>();
  const project = new Map<string, string>();
  return {
    project,
    add(id, role, text) {
      const list = messages.get(id) ?? [];
      list.push({ entry: list.length + 1, role, text, at: new Date(Date.UTC(2026, 10, 7, 9, list.length)).toISOString() });
      messages.set(id, list);
    },
    async list() { return [...messages.keys()].map(id => ({ conversationId: id, title: `Talk ${id.slice(0, 1)}`, project: project.has(id) ? { cwd: project.get(id)! } : null })); },
    async messages(id, after) {
      const list = (messages.get(id) ?? []).filter(message => after === undefined || message.entry > after);
      return { messages: list, last: list.at(-1)?.entry ?? after };
    },
  };
}

test('paragraphs keep the line they start on, and a snippet shows the text around the first word found', () => {
  assert.deepEqual(paragraphsOf('# Title\n\nFirst line\nsecond line\n\n\nLast'), [{ line: 1, text: '# Title' }, { line: 3, text: 'First line\nsecond line' }, { line: 7, text: 'Last' }]);
  assert.equal(snippetOf('short text', ['text']), 'short text');
  const long = `${'a'.repeat(300)} needle ${'b'.repeat(300)}`;
  const snippet = snippetOf(long, ['NEEDLE']);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…') && snippet.includes('needle'));
});

test('memory search follows file changes, matches Chinese of any length, and an index rebuilt from scratch finds the same', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-index-'));
  const home = join(root, 'home');
  const path = join(root, 'index.sqlite');
  const source = sessions();
  try {
    await mkdir(join(home, 'memory'), { recursive: true });
    await mkdir(join(home, 'projects', 'wivyn-0a1b2c3d'), { recursive: true });
    await writeFile(join(home, 'MEMORY.md'), '# 记忆\n\n主人喜欢喝乌龙茶。\n\nThe owner deploys on Fridays.');
    await writeFile(join(home, 'projects', 'wivyn-0a1b2c3d', 'MEMORY.md'), '提交前先运行 pnpm verify。');
    await writeFile(join(home, 'memory', '2026-11-07.md'), '今天修好了构建脚本。');
    let index = await openSearchIndex(path);
    const files = () => memoryFiles(home);
    const memory = async (query: string) => { await index.refresh(await files(), source); return index.searchMemory(query, 10).map(hit => `${hit.path.slice(home.length + 1)}:${hit.line}`); };

    assert.deepEqual(await memory('乌龙茶'), ['MEMORY.md:3']);
    assert.deepEqual(await memory('乌龙'), ['MEMORY.md:3'], 'two characters fall back to a substring match');
    assert.deepEqual(await memory('茶'), ['MEMORY.md:3']);
    assert.deepEqual(await memory('pnpm verify'), ['projects/wivyn-0a1b2c3d/MEMORY.md:1']);
    assert.deepEqual(await memory('构建脚本'), ['memory/2026-11-07.md:1'], 'daily notes are searched');
    assert.deepEqual(await memory('deploys fridays'), ['MEMORY.md:5'], 'every word must match, in any case');
    assert.deepEqual(await memory('deploys 周一'), []);
    assert.deepEqual(await memory('50%_'), [], 'LIKE wildcards in a query are literal');

    await writeFile(join(home, 'MEMORY.md'), '# 记忆\n\n主人改喝红茶了。');
    assert.deepEqual(await memory('乌龙'), [], 'a changed file is indexed again');
    assert.deepEqual(await memory('红茶'), ['MEMORY.md:3']);
    await rm(join(home, 'memory', '2026-11-07.md'));
    assert.deepEqual(await memory('构建'), [], 'a deleted file leaves the index');

    const before = [await memory('红茶'), await memory('pnpm')];
    index.close();
    await rm(path);
    index = await openSearchIndex(path);
    assert.deepEqual([await memory('红茶'), await memory('pnpm')], before, 'a rebuilt index finds the same');
    index.close();

    await writeFile(path, 'not a database');
    index = await openSearchIndex(path);
    assert.deepEqual(await memory('红茶'), ['MEMORY.md:3'], 'an index that cannot be opened is rebuilt');
    index.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('session search reads only new messages, filters by project, and leaves out one conversation on request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-sessions-'));
  const source = sessions();
  const read: (number | undefined)[] = [];
  const counting: SessionSource = { list: () => source.list(), messages: (id, after) => { read.push(after); return source.messages(id, after); } };
  const index = await openSearchIndex(join(root, 'index.sqlite'));
  const search = async (query: string, options?: { project?: string; except?: string }) => {
    await index.refresh([], counting);
    return index.searchSessions(query, 10, options).map(hit => `${hit.title}/${hit.role}: ${hit.snippet}`);
  };
  try {
    source.add(ONE, 'owner', '我们把部署脚本放在 scripts/deploy.sh');
    source.add(ONE, 'wivyn', '好的，我记下了。');
    source.project.set(ONE, '/work/site');
    source.add(TWO, 'owner', '部署之前要先备份数据库');
    assert.deepEqual(await search('部署脚本'), ['Talk 1/owner: 我们把部署脚本放在 scripts/deploy.sh']);
    assert.equal((await search('部署')).length, 2);
    assert.deepEqual(await search('部署', { project: '/work/site' }), ['Talk 1/owner: 我们把部署脚本放在 scripts/deploy.sh']);
    assert.deepEqual(await search('部署', { except: ONE }), ['Talk 2/owner: 部署之前要先备份数据库']);
    assert.deepEqual(await search('记下'), ['Talk 1/wivyn: 好的，我记下了。']);

    read.length = 0;
    source.add(TWO, 'wivyn', '备份已经完成。');
    assert.deepEqual(await search('备份已经'), ['Talk 2/wivyn: 备份已经完成。']);
    assert.deepEqual(read, [2, 1], 'each conversation is read after the last entry indexed');
  } finally { index.close(); await rm(root, { recursive: true, force: true }); }
});
