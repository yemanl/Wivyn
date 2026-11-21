import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { contentType } from '../conversations/transcript.js';
import { filesUnder, findFiles, grepFiles, matches, searchTools } from './search.js';

const run = promisify(execFile);

async function project(files: Record<string, string | Buffer>) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-search-'));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

test('find and grep change nothing and read as searches in the transcript', () => {
  assert.deepEqual(searchTools.map(tool => [tool.name, tool.effect, contentType(tool, null, 'src/words.ts')]), [['find', 'none', 'search'], ['grep', 'none', 'search']]);
});

test('a glob matches the name without a slash and the relative path with one', () => {
  assert.ok(matches('src/a/words.ts', '*.ts'));
  assert.ok(matches('src/a/words.ts', 'src/**/*.ts'));
  assert.ok(!matches('test/words.ts', 'src/**/*.ts'));
  assert.ok(!matches('src/words.tsx', '*.ts'));
});

test('outside Git, a search walks every file but .git and node_modules', async () => {
  const root = await project({ 'src/words.ts': 'export const LIMIT = 200;\n', 'node_modules/x/index.js': 'LIMIT', '.git/config': 'LIMIT', 'notes.md': 'limit of 200 words\n' });
  try {
    assert.deepEqual(await filesUnder(root), ['notes.md', 'src/words.ts']);
    assert.deepEqual(await findFiles(root, '*.ts'), { text: 'src/words.ts', matches: 1 });
    assert.deepEqual(await grepFiles(root, { pattern: 'limit', ignoreCase: true }), { text: 'notes.md:1: limit of 200 words\nsrc/words.ts:1: export const LIMIT = 200;', matches: 2 });
    assert.deepEqual(await grepFiles(root, { pattern: 'LIMIT', glob: '*.md' }), { text: 'No lines match LIMIT.', matches: 0 });
    await assert.rejects(grepFiles(root, { pattern: '(' }), /not a valid regular expression/);
    await assert.rejects(findFiles(join(root, 'missing'), '*'), /no such directory/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('in Git, a search follows .gitignore, keeps untracked files and skips binary ones', async () => {
  const root = await project({ '.gitignore': 'build/\n', 'src/count.ts': 'countWords()\n', 'build/out.js': 'countWords()\n', 'draft.ts': 'countWords(draft)\n', 'logo.bin': Buffer.from([0, 1, 2, 99, 111, 117, 110, 116]) });
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await run('git', ['add', 'src/count.ts', '.gitignore', 'logo.bin'], { cwd: root });
    assert.deepEqual(await filesUnder(root), ['.gitignore', 'draft.ts', 'logo.bin', 'src/count.ts']);
    assert.equal((await grepFiles(root, { pattern: 'countWords\\(' })).text, 'draft.ts:1: countWords(draft)\nsrc/count.ts:1: countWords()');
    assert.equal((await findFiles(join(root, 'src'), '*.ts')).text, 'count.ts', 'a folder inside the work tree lists its own files');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('results stop at their limit and say how many more there are', async () => {
  const root = await project(Object.fromEntries(Array.from({ length: 205 }, (_, index) => [`f${String(index).padStart(3, '0')}.txt`, 'hit\n'])));
  try {
    const found = await findFiles(root, '*.txt');
    assert.equal(found.matches, 205);
    assert.equal(found.text.split('\n').length, 201);
    assert.equal(found.text.split('\n').at(-1), '…and 5 more files; narrow the search.');
    const grepped = await grepFiles(root, { pattern: 'hit' });
    assert.equal(grepped.matches, 205);
    assert.match(grepped.text, /…and 5 more lines; narrow the search\.$/);
    const filesOnly = await grepFiles(root, { pattern: 'hit', filesOnly: true });
    assert.equal(filesOnly.matches, 205);
    assert.equal(filesOnly.text.split('\n').length, 201);
    assert.equal(filesOnly.text.split('\n').at(-1), '…and 5 more files; narrow the search.');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('grep supports contextLines, filesOnly, and identical results across ripgrep and Node fallback', async () => {
  const root = await project({
    'src/app.ts': [
      'const a = 1;',
      'const targetOne = 2;',
      'const b = 3;',
      'const c = 4;',
      'const d = 5;',
      'const targetTwo = 6;',
      'const e = 7;',
      '',
    ].join('\n'),
    'src/other.ts': 'export const targetOther = true;\n',
    'notes.md': 'no hits here\n',
  });
  try {
    for (const useRipgrep of [true, false]) {
      const withContext = await grepFiles(root, { pattern: 'target', glob: 'src/**/*.ts', contextLines: 1, useRipgrep });
      assert.equal(withContext.matches, 3);
      assert.equal(withContext.text, [
        'src/app.ts:1- const a = 1;',
        'src/app.ts:2: const targetOne = 2;',
        'src/app.ts:3- const b = 3;',
        '--',
        'src/app.ts:5- const d = 5;',
        'src/app.ts:6: const targetTwo = 6;',
        'src/app.ts:7- const e = 7;',
        'src/other.ts:1: export const targetOther = true;',
      ].join('\n'));

      const files = await grepFiles(root, { pattern: 'target', filesOnly: true, useRipgrep });
      assert.deepEqual(files, { text: 'src/app.ts\nsrc/other.ts', matches: 2 });
    }

    // JS-only lookahead regex automatically falls back to Node when ripgrep rejects it.
    const lookahead = await grepFiles(root, { pattern: 'target(?=One)' });
    assert.deepEqual(lookahead, { text: 'src/app.ts:2: const targetOne = 2;', matches: 1 });
  } finally { await rm(root, { recursive: true, force: true }); }
});
