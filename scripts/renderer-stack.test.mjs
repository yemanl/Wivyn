// Guards the renderer stack rule: one library per job, exact pins, one resolved version each.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = async path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const stack = JSON.parse(await read('apps/renderer/stack.json'));
const manifest = JSON.parse(await read('apps/renderer/package.json'));
const allowed = new Set(stack.jobs.flatMap(job => job.packages));
const declared = { ...manifest.dependencies, ...manifest.devDependencies };

test('every @wivyn/renderer dependency belongs to a job in the stack', () => {
  for (const name of Object.keys(declared)) assert.ok(allowed.has(name), `${name} is not in apps/renderer/stack.json`);
});

test('every @wivyn/renderer dependency is pinned to an exact version', () => {
  for (const [name, version] of Object.entries(declared)) {
    assert.match(version, /^(workspace:\*|\d+\.\d+\.\d+)$/, `${name}@${version} is not an exact pin`);
  }
});

test('the production dependency graph has one version of every package', () => {
  const [root] = JSON.parse(execFileSync('pnpm', ['--filter', '@wivyn/renderer', 'list', '--prod', '--depth', 'Infinity', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const versions = new Map();
  const walk = dependencies => {
    for (const [name, entry] of Object.entries(dependencies ?? {})) {
      versions.set(name, new Set([...(versions.get(name) ?? []), entry.version]));
      walk(entry.dependencies);
    }
  };
  walk(root.dependencies);
  for (const [name, found] of versions) assert.equal(found.size, 1, `${name} resolves to ${[...found].join(', ')}`);
});
