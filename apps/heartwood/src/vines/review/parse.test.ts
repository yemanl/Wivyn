import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detailOf, diffOf, draftOf, parseStatus, pushFailureOf } from './parse.js';

test('status reads the branch and every kind of change, paths with spaces and renames included', () => {
  const raw = [
    '# branch.oid 1234567890abcdef', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 aaa bbb src/a file.ts',
    '1 .D N... 100644 100644 000000 aaa aaa gone.ts',
    '1 AM N... 000000 100644 100644 000 ccc new.ts',
    '2 R. N... 100644 100644 100644 aaa aaa R100 to.ts', 'from.ts',
    'u UU N... 100644 100644 100644 100644 a b c both.ts',
    '? notes/draft one.md', '',
  ].join('\0');
  assert.deepEqual(parseStatus(raw), {
    branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, born: true,
    files: [
      { path: 'src/a file.ts', from: null, staged: 'modified', unstaged: null },
      { path: 'gone.ts', from: null, staged: null, unstaged: 'deleted' },
      { path: 'new.ts', from: null, staged: 'added', unstaged: 'modified' },
      { path: 'to.ts', from: 'from.ts', staged: 'renamed', unstaged: null },
      { path: 'both.ts', from: null, staged: null, unstaged: 'conflicted' },
      { path: 'notes/draft one.md', from: null, staged: null, unstaged: 'untracked' },
    ],
  });
  assert.deepEqual(parseStatus('# branch.oid (initial)\0# branch.head (detached)\0'), { branch: null, upstream: null, ahead: 0, behind: 0, born: false, files: [] });
});

test('a unified diff becomes the trace line format, hunks apart', () => {
  const unified = ['diff --git a/w.ts b/w.ts', 'index 1..2 100644', '--- a/w.ts', '+++ b/w.ts',
    '@@ -1,3 +1,3 @@', ' keep', '-old', '+new', ' end', '@@ -10,2 +10,3 @@ fn', ' ten', '+added', ' twelve', '\\ No newline at end of file', ''].join('\n');
  assert.deepEqual(diffOf(unified), { diff: [' 1 keep', '-2 old', '+2 new', ' 3 end', '...', ' 10 ten', '+11 added', ' 12 twelve'].join('\n'), binary: false, truncated: false });
  assert.equal(diffOf('@@ -0,0 +1,2 @@\n+a\n+b\n').diff, '+1 a\n+2 b', 'a new file starts at its first line');
  assert.equal(diffOf('@@ -5 +5 @@\n-x\n+y\n').diff, '...\n-5 x\n+5 y');
  assert.deepEqual(diffOf('diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n'), { diff: '', binary: true, truncated: false });
});

test('push failures are told apart by what Git says, and Git\'s words lose their hints', () => {
  assert.equal(pushFailureOf(' ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs'), 'rejected');
  assert.equal(pushFailureOf('fatal: could not read Username for \'https://github.com\': terminal prompts disabled'), 'auth');
  assert.equal(pushFailureOf('git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), 'auth');
  assert.equal(pushFailureOf('fatal: unable to access \'https://x/\': Could not resolve host: x'), 'network');
  assert.equal(pushFailureOf('remote: error: GH013: Repository rule violations found\n ! [remote rejected] main -> main'), 'failed');
  assert.equal(detailOf('error: failed to push some refs\nhint: Updates were rejected\n\nhint: pull first\n'), 'error: failed to push some refs');
});

test('a drafted message loses its code fence and blank ends', () => {
  assert.equal(draftOf('```\nfix: count words\n\nBlank lines no longer count.\n```'), 'fix: count words\n\nBlank lines no longer count.');
  assert.equal(draftOf('\n  feat: add review  \n'), 'feat: add review');
});
