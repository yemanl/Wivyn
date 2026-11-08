import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReviewFile, ReviewStatus } from '@wivyn/accord';
import { discardQuestion, errorText, groupsOf, pushable, splitPath } from './review';

const file = (path: string, staged: ReviewFile['staged'], unstaged: ReviewFile['unstaged']): ReviewFile => ({ path, from: null, staged, unstaged });
const repository = (patch: Partial<Extract<ReviewStatus, { kind: 'repository' }>> = {}): Extract<ReviewStatus, { kind: 'repository' }> => ({
  kind: 'repository', root: '/work/notes', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, files: [], truncated: false, ...patch,
});

test('a file half staged shows in both groups', () => {
  const both = file('a.ts', 'modified', 'modified');
  const { staged, changes } = groupsOf(repository({ files: [both, file('b.ts', null, 'untracked'), file('c.ts', 'added', null)] }));
  assert.deepEqual(staged.map(item => item.path), ['a.ts', 'c.ts']);
  assert.deepEqual(changes.map(item => item.path), ['a.ts', 'b.ts']);
});

test('there is something to push only ahead of the upstream or without one, on a branch', () => {
  assert.equal(pushable(repository()), false);
  assert.equal(pushable(repository({ ahead: 2 })), true);
  assert.equal(pushable(repository({ upstream: null })), true, 'a branch never pushed');
  assert.equal(pushable(repository({ branch: null, upstream: null })), false, 'detached');
});

test('rows name the file first, and discarding says what goes', () => {
  assert.deepEqual(splitPath('src/legacy/count.ts'), { name: 'count.ts', folder: 'src/legacy' });
  assert.deepEqual(splitPath('README.md'), { name: 'README.md', folder: '' });
  assert.equal(discardQuestion(file('n.md', null, 'untracked')), '删除这个新文件？');
  assert.equal(discardQuestion(file('a.ts', null, 'modified')), '丢弃这个文件未暂存的改动？');
  assert.equal(errorText(new Error('unknown_path')), '文件的状态刚变过，列表已经刷新。');
  assert.equal(errorText(new Error('whatever')), 'Git 没有完成这一步，可以再试一次。');
});
