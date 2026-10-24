import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SubmissionSchema, type Submission } from '@wivyn/accord';
import { readPending, writePending } from './pending.js';

function submission(): Submission {
  return SubmissionSchema.parse({ schemaVersion: 1, conversationId: randomUUID(), requestId: randomUUID(), message: 'Synthetic pending message.' });
}

async function fixture(run: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-pending-'));
  try { await run(join(directory, 'desktop-pending.json')); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test('a missing journal returns no pending submissions without creating a file', async () => {
  await fixture(async path => {
    assert.deepEqual(await readPending(path), []);
    await assert.rejects(stat(path), { code: 'ENOENT' });
  });
});

test('v2 journals round-trip multiple original submissions and an empty journal', async () => {
  await fixture(async path => {
    const submissions = [submission(), submission()];
    await writePending(path, submissions);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { schemaVersion: 2, submissions });
    assert.deepEqual(await readPending(path), submissions);
    await writePending(path, []);
    assert.deepEqual(await readPending(path), []);
  });
});

for (const [name, bytes] of [
  ['a bare v1 submission', JSON.stringify(submission())],
  ['corrupt JSON', '{broken'],
  ['an invalid v2 schema', JSON.stringify({ schemaVersion: 2, submissions: [null] })],
] satisfies [string, string][]) {
  test(`${name} is rejected without changing the original journal bytes`, async () => {
    await fixture(async path => {
      await writeFile(path, bytes);
      await assert.rejects(readPending(path));
      assert.equal(await readFile(path, 'utf8'), bytes);
    });
  });
}

test('the journal accepts 64 conversations and rejects overflow or duplicates before replacing retained entries', async () => {
  await fixture(async path => {
    const submissions = Array.from({ length: 64 }, submission);
    await writePending(path, submissions);
    assert.deepEqual(await readPending(path), submissions);
    const bytes = await readFile(path);
    await assert.rejects(writePending(path, [...submissions, submission()]));
    await assert.rejects(writePending(path, [submissions[0]!, submissions[0]!]));
    assert.deepEqual(await readFile(path), bytes);
    for (const invalid of [[...submissions, submission()], [submissions[0]!, submissions[0]!]]) {
      const invalidBytes = JSON.stringify({ schemaVersion: 2, submissions: invalid });
      await writeFile(path, invalidBytes);
      await assert.rejects(readPending(path));
      assert.equal(await readFile(path, 'utf8'), invalidBytes);
    }
  });
});

test('the journal accepts exactly 1 MiB and rejects larger files without replacing them', async () => {
  await fixture(async path => {
    const journal = JSON.stringify({ schemaVersion: 2, submissions: [] });
    const bytes = journal.padEnd(1_048_576, ' ');
    await writeFile(path, bytes);
    assert.deepEqual(await readPending(path), []);
    await writeFile(path, bytes + ' ');
    await assert.rejects(readPending(path), /Invalid pending journal/);
    assert.equal(await readFile(path, 'utf8'), bytes + ' ');
  });
});

test('atomic replacement restores mode 0600 even when the temporary file already exists', async () => {
  await fixture(async path => {
    await writePending(path, [submission()]);
    const previous = await stat(path);
    await writeFile(path + '.tmp', 'stale temporary content');
    await chmod(path + '.tmp', 0o644);
    const submissions = [submission()];
    await writePending(path, submissions);
    const current = await stat(path);
    assert.notEqual(current.ino, previous.ino);
    assert.equal(current.mode & 0o777, 0o600);
    assert.deepEqual(await readPending(path), submissions);
    await assert.rejects(stat(path + '.tmp'), { code: 'ENOENT' });
  });
});
