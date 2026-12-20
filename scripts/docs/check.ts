import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { configurationReference, decisionIndex, protocolReference } from './reference.js';
import { audit } from './links.js';

process.chdir(resolve(import.meta.dirname, '../..'));
const read = (path: string) => readFileSync(path, 'utf8');
const files = new Map<string, string>();
const paths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.md'],
  { encoding: 'utf8' },
);
for (const path of paths.split('\0')) {
  if (path && existsSync(path)) files.set(path, read(path));
}

const generated = new Map([
  ['docs/reference/protocol.md', protocolReference()],
  ['docs/reference/configuration.md', configurationReference()],
  ['docs/DECISIONS/README.md', decisionIndex(files)],
]);
const write = process.argv.includes('--write');
const errors: string[] = [];
for (const [path, contents] of generated) {
  if (files.get(path) === contents) continue;
  if (!write) {
    errors.push('Stale ' + path + ' — run pnpm docs:generate');
    continue;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  files.set(path, contents);
  console.log('Updated ' + path);
}

for (const path of [
  'README.md',
  'AGENTS.md',
  'docs/README.md',
  'docs/PRODUCT.md',
  'docs/ARCHITECTURE.md',
  'docs/STATUS.md',
  'docs/guides/development.md',
  'docs/guides/verification.md',
  'docs/guides/configuration.md',
  'apps/core/README.md',
  'apps/macos/README.md',
  'packages/protocol/README.md',
  'evals/README.md',
]) {
  if (!files.has(path)) errors.push('Missing ' + path);
}

const result = audit(files, existsSync);
errors.push(...result.errors);
for (const warning of result.warnings) console.warn('Warning: ' + warning);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(
    'Checked ' + files.size + ' Markdown files, ' + result.links + ' local links and generated references.',
  );
}
