import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode } from '@wivyn/protocol';
import { projectBranch, projectDirectory } from './project.js';

test('projects accept existing canonical directories and read the current git branch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-project-'));
  try {
    const cwd = await realpath(root);
    assert.equal(await projectDirectory(root), cwd);
    const invalid = (error: unknown) => errorCode(error) === 'invalid_project';
    await assert.rejects(projectDirectory('relative'), invalid);
    await assert.rejects(projectDirectory(join(root, 'missing')), invalid);
    await writeFile(join(root, 'file'), 'x');
    await assert.rejects(projectDirectory(join(root, 'file')), invalid);
    assert.equal(await projectBranch(root), null);
    execFileSync('git', ['init', '--initial-branch=project-one', root]);
    assert.equal(await projectBranch(root), 'project-one');
    execFileSync('git', ['-C', root, 'symbolic-ref', 'HEAD', 'refs/heads/project-two']);
    const nested = join(root, 'nested');
    await mkdir(nested);
    assert.equal(await projectBranch(nested), 'project-two');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
