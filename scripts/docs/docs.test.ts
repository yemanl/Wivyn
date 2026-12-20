import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audit, checkExamples } from './links.js';
import { decisionIndex } from './reference.js';

test('document links distinguish headings, code samples, escapes and paths outside the checkout', () => {
  const pages = new Map([
    ['docs/page.md', '# Example\n\n[ok](other.md#the-title)\n[ok](#example)\n```md\n[ignored](no.md)\n```\n'],
    ['docs/other.md', '# The title\n'],
  ]);
  assert.deepEqual(audit(pages, () => false).errors, []);
  pages.set(
    'docs/page.md',
    '[stale](other.md#old)\n[escape](../../other.md)\n![missing](picture.png)\n[bad](%zz)\n',
  );
  assert.equal(audit(pages, () => false).errors.length, 4);
});

test('examples reject obsolete multi-provider input and missing web endpoints', () => {
  const text =
    '### config.json\n```json\n{"providers":[]}\n```\n### web.json\n```json\n{"provider":"searxng"}\n```\n';
  const failures = checkExamples(text);
  assert.ok(failures.some(e => e.includes('config.json') && e.includes('gateway')));
  assert.ok(failures.some(e => e.includes('web.json') && e.includes('baseUrl')));
});

test('decisions cannot silently share a number or retire a rule without a successor link', () => {
  const first = '# ADR-0001: Selection\n\n> **Accepted** Original choice.\n';
  const docs = new Map([['docs/DECISIONS/0001-first.md', first]]);
  docs.set('docs/DECISIONS/0001-second.md', first);
  assert.throws(() => decisionIndex(docs), /Duplicate ADR/);
  docs.delete('docs/DECISIONS/0001-second.md');
  docs.set('docs/DECISIONS/0001-first.md', first.replace('Accepted', 'Superseded'));
  assert.throws(() => decisionIndex(docs), /replacement/);
});
