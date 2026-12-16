import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { openCore } from '../../testing/core.js';
import { getGitStatus, parsePorcelainV2 } from './git.js';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    },
  });
  return stdout;
}

test('getGitStatus returns isRepo: false outside a git repository', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-nogit-'));
  try {
    const status = await getGitStatus(dir);
    assert.equal(status.isRepo, false);
    assert.equal(status.root, null);
    assert.equal(status.branch, null);
    assert.equal(status.detached, false);
    assert.equal(status.ahead, 0);
    assert.equal(status.behind, 0);
    assert.equal(status.dirtyCount, 0);
    assert.deepEqual(status.files, []);
    assert.equal(status.truncated, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('getGitStatus inspects a real git repo with staged, unstaged, renamed, untracked, and detached HEAD', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-git-'));
  try {
    const canonicalDir = await realpath(dir);
    await git(dir, 'init', '-b', 'main');
    await writeFile(join(dir, 'a.txt'), 'hello\n', 'utf8');
    await writeFile(join(dir, 'b.txt'), 'world\n', 'utf8');
    await writeFile(join(dir, 'remove-me.txt'), 'bye\n', 'utf8');
    await git(dir, 'add', '.');
    await git(dir, 'commit', '-m', 'initial');

    // Clean state
    const clean = await getGitStatus(dir);
    assert.equal(clean.isRepo, true);
    assert.equal(clean.root, canonicalDir);
    assert.equal(clean.branch, 'main');
    assert.equal(clean.detached, false);
    assert.equal(clean.dirtyCount, 0);
    assert.deepEqual(clean.files, []);

    // Dirty state: modify unstaged, stage new file, rename, delete, untracked (with space in name)
    await writeFile(join(dir, 'a.txt'), 'hello edited\n', 'utf8');
    await writeFile(join(dir, 'staged new.txt'), 'new\n', 'utf8');
    await git(dir, 'add', 'staged new.txt');
    await git(dir, 'mv', 'b.txt', 'b-renamed.txt');
    await git(dir, 'rm', 'remove-me.txt');
    await writeFile(join(dir, 'untracked file.txt'), 'untracked\n', 'utf8');

    const sub = join(dir, 'nested');
    await mkdir(sub, { recursive: true });
    const dirty = await getGitStatus(sub);
    assert.equal(dirty.isRepo, true);
    assert.equal(dirty.root, canonicalDir);
    assert.equal(dirty.branch, 'main');
    assert.equal(dirty.dirtyCount, 5);
    assert.equal(dirty.truncated, false);

    const byPath = new Map(dirty.files.map(f => [f.path, f]));
    assert.deepEqual(byPath.get('a.txt'), { path: 'a.txt', status: 'modified', staged: false, unstaged: true });
    assert.deepEqual(byPath.get('staged new.txt'), { path: 'staged new.txt', status: 'added', staged: true, unstaged: false });
    assert.deepEqual(byPath.get('b-renamed.txt'), { path: 'b-renamed.txt', status: 'renamed', staged: true, unstaged: false });
    assert.deepEqual(byPath.get('remove-me.txt'), { path: 'remove-me.txt', status: 'deleted', staged: true, unstaged: false });
    assert.deepEqual(byPath.get('untracked file.txt'), { path: 'untracked file.txt', status: 'untracked', staged: false, unstaged: true });

    // Detached HEAD
    const sha = (await git(dir, 'rev-parse', 'HEAD')).trim();
    await git(dir, 'checkout', '--detach', 'HEAD');
    const detached = await getGitStatus(dir);
    assert.equal(detached.isRepo, true);
    assert.equal(detached.detached, true);
    assert.equal(detached.branch, sha.slice(0, 7));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parsePorcelainV2 parses ahead/behind, conflicts, and truncates above 200 files', () => {
  const manyUntracked = Array.from({ length: 205 }, (_, i) => `? file-${i}.txt`).join('\0');
  const raw = [
    '# branch.oid 0123456789abcdef0123456789abcdef01234567',
    '# branch.head feature/diff',
    '# branch.upstream origin/feature/diff',
    '# branch.ab +3 -2',
    'u UU N... 100644 100644 100644 100644 111111 222222 333333 conflict.ts',
    manyUntracked,
    '',
  ].join('\0');

  const parsed = parsePorcelainV2(raw, '/tmp/repo');
  assert.equal(parsed.isRepo, true);
  assert.equal(parsed.branch, 'feature/diff');
  assert.equal(parsed.detached, false);
  assert.equal(parsed.ahead, 3);
  assert.equal(parsed.behind, 2);
  assert.equal(parsed.dirtyCount, 206);
  assert.equal(parsed.files.length, 200);
  assert.equal(parsed.truncated, true);
  assert.deepEqual(parsed.files[0], {
    path: 'conflict.ts',
    status: 'conflicted',
    staged: true,
    unstaged: true,
  });
});

test('tools.gitStatus RPC resolves cwd and conversation project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-git-rpc-'));
  const repo = join(root, 'repo');
  await mkdir(repo, { recursive: true });
  await git(repo, 'init', '-b', 'main');
  await writeFile(join(repo, 'index.ts'), 'export const x = 1;\n', 'utf8');

  const core = await openCore(root);
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: repo });

    const viaConv = await core.tools.gitStatus({ conversationId: convId });
    assert.equal(viaConv.isRepo, true);
    assert.equal(viaConv.branch, 'main');
    assert.equal(viaConv.dirtyCount, 1);
    assert.equal(viaConv.files[0]?.path, 'index.ts');

    const viaCwd = await core.tools.gitStatus({ cwd: repo });
    assert.equal(viaCwd.isRepo, true);
    assert.equal(viaCwd.branch, 'main');
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
