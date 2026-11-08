import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { errorCode, type ReviewStatus } from '@wivyn/accord';
import { gateway, openHeartwood, streamed } from '../../fixtures/heartwood.js';

const exec = promisify(execFile);
const gitIn = async (cwd: string, ...args: string[]) => (await exec('git', ['-C', cwd, ...args])).stdout;
const fails = (code: string) => (error: unknown) => errorCode(error) === code;
const files = (status: ReviewStatus) => status.kind === 'repository' ? status.files.map(file => [file.path, file.staged, file.unstaged]) : [];

/** A repository with one commit by a local identity, so no global Git configuration is needed. */
async function repository(prefix: string) {
  const project = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  await exec('git', ['init', '-q', '-b', 'main', project]);
  await gitIn(project, 'config', 'user.name', 'Wivyn Test');
  await gitIn(project, 'config', 'user.email', 'test@wivyn.invalid');
  await writeFile(join(project, 'a.txt'), 'one\n');
  await writeFile(join(project, 'b.txt'), 'bee\n');
  await gitIn(project, 'add', '.');
  await gitIn(project, 'commit', '-q', '-m', 'chore: start');
  return project;
}

test('only the staged files are committed, as git log and git status show, and every path is checked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-'));
  const project = await repository('wivyn-review-project-');
  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-review-plain-')));
  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('```\nfix: count a and add c\n```'));
  });
  const heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const conversationId = await heartwood.root();
    assert.deepEqual(await heartwood.review.status({ conversationId }), { kind: 'no_project' });
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: elsewhere });
    assert.deepEqual(await heartwood.review.status({ conversationId }), { kind: 'not_git', cwd: elsewhere });
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });

    await writeFile(join(project, 'a.txt'), 'one\ntwo\n');
    await writeFile(join(project, 'b.txt'), 'bee, changed\n');
    await writeFile(join(project, 'c.txt'), 'sea\n');
    await writeFile(join(project, 'd.txt'), 'draft\n');
    const before = await heartwood.review.status({ conversationId });
    assert.equal(before.kind === 'repository' && before.branch, 'main');
    assert.deepEqual(files(before), [['a.txt', null, 'modified'], ['b.txt', null, 'modified'], ['c.txt', null, 'untracked'], ['d.txt', null, 'untracked']]);

    await assert.rejects(heartwood.review.stage({ conversationId, paths: ['../outside.txt'] }), fails('unknown_path'));
    await assert.rejects(heartwood.review.stage({ conversationId, paths: ['e.txt'] }), fails('unknown_path'), 'a path status does not list');
    await assert.rejects(heartwood.review.unstage({ conversationId, paths: ['a.txt'] }), fails('unknown_path'), 'nothing of it is staged');
    await assert.rejects(heartwood.review.draft({ conversationId }), fails('nothing_staged'));

    const staged = await heartwood.review.stage({ conversationId, paths: ['a.txt', 'c.txt'] });
    assert.deepEqual(files(staged), [['a.txt', 'modified', null], ['b.txt', null, 'modified'], ['c.txt', 'added', null], ['d.txt', null, 'untracked']]);
    assert.deepEqual(await heartwood.review.diff({ conversationId, path: 'a.txt', staged: true }), { path: 'a.txt', staged: true, diff: ' 1 one\n+2 two', binary: false, truncated: false });
    assert.equal((await heartwood.review.diff({ conversationId, path: 'd.txt', staged: false })).diff, '+1 draft', 'an untracked file reads as all new');

    const { message } = await heartwood.review.draft({ conversationId });
    assert.equal(message, 'fix: count a and add c');
    const committed = await heartwood.review.commit({ conversationId, message: `${message}\n\nThe body stays.` });
    assert.ok(committed.ok);
    assert.equal(committed.summary, message);
    assert.equal(await gitIn(project, 'log', '-1', '--format=%h %B'), `${committed.commit} ${message}\n\nThe body stays.\n\n`);
    assert.deepEqual((await gitIn(project, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n'), ['a.txt', 'c.txt']);
    assert.equal(await gitIn(project, 'status', '--porcelain'), ' M b.txt\n?? d.txt\n');
    assert.deepEqual(await heartwood.review.commit({ conversationId, message: 'again' }), { ok: false, reason: 'nothing_staged', detail: '' });

    await heartwood.review.stage({ conversationId, paths: ['b.txt'] });
    assert.deepEqual(files(await heartwood.review.unstage({ conversationId, paths: ['b.txt'] })), [['b.txt', null, 'modified'], ['d.txt', null, 'untracked']]);
    assert.deepEqual(files(await heartwood.review.discard({ conversationId, paths: ['b.txt', 'd.txt'] })), []);
    assert.equal(await readFile(join(project, 'b.txt'), 'utf8'), 'bee\n', 'a tracked file goes back to the index');
    await assert.rejects(stat(join(project, 'd.txt')), { code: 'ENOENT' }, 'an untracked one is deleted');
    assert.equal(await gitIn(project, 'status', '--porcelain'), '');
  } finally {
    await heartwood.close();
    await server.close();
    await Promise.all([root, project, elsewhere].map(path => rm(path, { recursive: true, force: true })));
  }
});

test('push sets an upstream the first time, and a rejected push says why in Git\'s words', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-review-'));
  const project = await repository('wivyn-review-push-');
  const remote = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-review-remote-')));
  const other = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-review-other-')));
  const heartwood = await openHeartwood(root);
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    assert.deepEqual(await heartwood.review.push({ conversationId }), { ok: false, reason: 'no_remote', detail: '' });

    await exec('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    await gitIn(project, 'remote', 'add', 'origin', remote);
    assert.deepEqual(await heartwood.review.push({ conversationId }), { ok: true, remote: 'origin', branch: 'main' });
    const pushed = await heartwood.review.status({ conversationId });
    assert.ok(pushed.kind === 'repository' && pushed.upstream === 'origin/main' && pushed.ahead === 0);

    // Someone else pushes first; this branch's next commit no longer fast-forwards.
    await exec('git', ['clone', '-q', remote, other]);
    await gitIn(other, 'config', 'user.name', 'Other');
    await gitIn(other, 'config', 'user.email', 'other@wivyn.invalid');
    await writeFile(join(other, 'theirs.txt'), 'theirs\n');
    await gitIn(other, 'add', '.');
    await gitIn(other, 'commit', '-q', '-m', 'theirs');
    await gitIn(other, 'push', '-q');
    await writeFile(join(project, 'mine.txt'), 'mine\n');
    await heartwood.review.stage({ conversationId, paths: ['mine.txt'] });
    assert.ok((await heartwood.review.commit({ conversationId, message: 'mine' })).ok);
    const rejected = await heartwood.review.push({ conversationId });
    assert.equal(rejected.ok, false);
    assert.equal(!rejected.ok && rejected.reason, 'rejected');
    assert.match(!rejected.ok ? rejected.detail : '', /rejected/);
    assert.doesNotMatch(!rejected.ok ? rejected.detail : '', /^hint:/m);
  } finally {
    await heartwood.close();
    await Promise.all([root, project, remote, other].map(path => rm(path, { recursive: true, force: true })));
  }
});
