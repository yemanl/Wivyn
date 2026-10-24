import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLink } from './open-link.js';

test('Main opens web addresses and existing files only, and never runs what it opens', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-link-'));
  await mkdir(join(home, 'src'));
  await writeFile(join(home, 'src', 'a b.ts'), 'x');
  await writeFile(join(home, 'run.sh'), 'echo');
  await chmod(join(home, 'run.sh'), 0o755);
  const opened: string[] = [];
  const opener = { web: async (url: string) => { opened.push(url); }, file: async (path: string, executable: boolean) => { opened.push(`${path}${executable ? ' (x)' : ''}`); } };

  for (const target of ['https://example.com/a', 'src/a%20b.ts:12', '~/src/a b.ts#L3', `file://${home}/run.sh`]) {
    assert.deepEqual(await openLink(target, opener, home, home), { ok: true }, target);
  }
  assert.deepEqual(opened, ['https://example.com/a', `${home}/src/a b.ts`, `${home}/src/a b.ts`, `${home}/run.sh (x)`]);

  for (const target of ['javascript:alert(1)', 'data:text/html,x', 'vscode://file/a', '#top', '//example.com']) {
    assert.deepEqual(await openLink(target, opener, home, home), { ok: false, code: 'invalid_link' }, target);
  }
  for (const target of ['src', 'missing.ts', '/dev/null']) {
    assert.deepEqual(await openLink(target, opener, home, home), { ok: false, code: 'file_unavailable' }, target);
  }
  assert.equal(opened.length, 4);
  const project = join(home, 'project');
  await mkdir(project);
  await writeFile(join(project, 'local.ts'), 'project');
  assert.deepEqual(await openLink('local.ts', opener, project, home), { ok: true });
  assert.equal(opened.at(-1), join(project, 'local.ts'));
  assert.deepEqual(await openLink('~/src/a b.ts', opener, project, home), { ok: true });
  assert.equal(opened.at(-1), join(home, 'src/a b.ts'));
});
