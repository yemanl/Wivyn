import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { attachContext, attachMentions, MENTION_LIMITS, mentionsIn, pathsOf, rankFiles } from './mentions.js';

test('a mention runs from @ to a space or the next @, each once, and an email address is none', () => {
  assert.deepEqual(mentionsIn('@a.ts 和 @src/b.ts，还有 @a.ts'), ['a.ts', 'src/b.ts，还有']);
  assert.deepEqual(mentionsIn('mail me@example.com\n看看@c.md。@d.md'), ['c.md。', 'd.md']);
  assert.deepEqual(pathsOf('src/b.ts，还有'), ['src/b.ts，还有', 'src/b.ts', 'src/b']);
  assert.deepEqual(pathsOf('notes.md'), ['notes.md', 'notes']);
});

test('a mentioned small text file is attached whole, a large or binary one as a note, anything else stays text', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'wivyn-mentions-'));
  try {
    await mkdir(join(cwd, 'src'));
    await writeFile(join(cwd, 'src', 'a.ts'), 'export const a = 1;');
    await writeFile(join(cwd, 'big.log'), 'x'.repeat(MENTION_LIMITS.bytes + 1));
    await writeFile(join(cwd, 'shot.png'), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    const parts = await attachMentions('看 @src/a.ts。@big.log @shot.png @src @missing.ts', cwd);
    assert.deepEqual(parts.map(part => part.type === 'text' ? part.text : part.type), [
      '<file path="src/a.ts">\nexport const a = 1;\n</file>',
      '<file path="big.log" omitted="101 KB, too large to attach; read the parts you need" />',
      '<file path="shot.png" omitted="binary file; read it with your tools if you need it" />',
    ]);
    assert.deepEqual(await attachMentions('no mentions here', cwd), []);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('explicit attached paths handle spaces, Chinese names, external files, directories and deduplicate with @mentions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-attach-'));
  const cwd = join(root, 'project');
  const outside = join(root, '外部 文件夹');
  try {
    await mkdir(join(cwd, '文档 草稿'), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(cwd, '文档 草稿', '设计 说明.md'), '# 设计\n内容');
    await writeFile(join(cwd, 'src.ts'), 'export const x = 2;');
    const externalFile = join(outside, '会议 纪要.txt');
    await writeFile(externalFile, 'EXTERNAL_NOTE');
    const parts = await attachContext(
      '请结合 @src.ts 一起看',
      ['文档 草稿/设计 说明.md', externalFile, '文档 草稿', 'src.ts', '不存在 的文件.md'],
      cwd,
    );
    assert.deepEqual(parts.map(part => part.type === 'text' ? part.text : part.type), [
      '<file path="文档 草稿/设计 说明.md">\n# 设计\n内容\n</file>',
      `<file path=${JSON.stringify(externalFile)}>\nEXTERNAL_NOTE\n</file>`,
      '<directory path="文档 草稿" entries="设计 说明.md" note="directory attached; inspect or read files inside with your tools" />',
      '<file path="src.ts">\nexport const x = 2;\n</file>',
      '<file path="不存在 的文件.md" omitted="not found or unreadable" />',
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('files rank by their name first, then by where the query falls, and an empty query shows the shallowest', () => {
  const files = ['apps/heartwood/src/index.ts', 'apps/pergola/src/composer/Composer.tsx', 'packages/accord/src/composer.ts', 'README.md', 'docs/COMPOSER.md'];
  assert.deepEqual(rankFiles(files, 'composer'), ['docs/COMPOSER.md', 'packages/accord/src/composer.ts', 'apps/pergola/src/composer/Composer.tsx'], 'names that start with it, shortest path first');
  assert.deepEqual(rankFiles(files, 'compts').slice(0, 2), ['packages/accord/src/composer.ts', 'apps/pergola/src/composer/Composer.tsx']);
  assert.deepEqual(rankFiles(files, 'hwidx'), ['apps/heartwood/src/index.ts'], 'characters in order across the path');
  assert.deepEqual(rankFiles(files, 'zzz'), []);
  assert.deepEqual(rankFiles(files, ''), ['README.md', 'docs/COMPOSER.md', 'apps/heartwood/src/index.ts', 'packages/accord/src/composer.ts', 'apps/pergola/src/composer/Composer.tsx']);
  assert.deepEqual(rankFiles(files, '', 2), ['README.md', 'docs/COMPOSER.md']);
});
