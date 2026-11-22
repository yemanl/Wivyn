import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { generateNumberedDiff, isBinaryBuffer } from './diff.js';

type Body = { messages: { role: string; content: unknown }[] };

test('generateNumberedDiff handles created, deleted, identical and empty files', () => {
  const created = generateNumberedDiff(null, 'alpha\nbeta\n');
  assert.equal(created.truncated, false);
  assert.equal(created.diff, '+1 alpha\n+2 beta');

  const deleted = generateNumberedDiff('alpha\nbeta\n', null);
  assert.equal(deleted.truncated, false);
  assert.equal(deleted.diff, '-1 alpha\n-2 beta');

  const same = generateNumberedDiff('a\nb\n', 'a\nb\n');
  assert.equal(same.truncated, false);
  assert.equal(same.diff, '');

  const bothEmpty = generateNumberedDiff('', '');
  assert.equal(bothEmpty.truncated, false);
  assert.equal(bothEmpty.diff, '');
});

test('generateNumberedDiff emits 3 context lines and gap markers between distant hunks', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const afterLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  afterLines[1] = 'line 2 edited';
  afterLines[17] = 'line 18 edited';
  const after = afterLines.join('\n') + '\n';

  const result = generateNumberedDiff(before, after);
  assert.equal(result.truncated, false);
  const lines = result.diff.split('\n');

  assert.equal(lines[0], ' 1 line 1');
  assert.equal(lines[1], '-2 line 2');
  assert.equal(lines[2], '+2 line 2 edited');
  assert.equal(lines[3], ' 3 line 3');
  assert.equal(lines[4], ' 4 line 4');
  assert.equal(lines[5], ' 5 line 5');
  assert.equal(lines[6], '   ...');
  assert.equal(lines[7], ' 15 line 15');
  assert.equal(lines[8], ' 16 line 16');
  assert.equal(lines[9], ' 17 line 17');
  assert.equal(lines[10], '-18 line 18');
  assert.equal(lines[11], '+18 line 18 edited');
  assert.equal(lines[12], ' 19 line 19');
  assert.equal(lines[13], ' 20 line 20');
  assert.equal(lines.length, 14);
});

test('generateNumberedDiff truncates at maxLines and maxBytes', () => {
  const big = Array.from({ length: 1000 }, (_, i) => `row-${i + 1}`).join('\n') + '\n';
  const byLines = generateNumberedDiff(null, big);
  assert.equal(byLines.truncated, true);
  assert.equal(byLines.diff.split('\n').length, 800);

  const byBytes = generateNumberedDiff(null, 'a'.repeat(500) + '\n' + 'b'.repeat(500) + '\n', { maxBytes: 600 });
  assert.equal(byBytes.truncated, true);
  assert.equal(byBytes.diff.split('\n').length, 1);
  assert.ok(Buffer.byteLength(byBytes.diff, 'utf8') <= 600);
});

test('isBinaryBuffer detects NUL bytes in prefix', () => {
  assert.equal(isBinaryBuffer(Buffer.from('hello world\n', 'utf8')), false);
  assert.equal(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), true);
});

test('changes.diff persists postState blobs across later overwrites and classifies binary files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-changes-diff-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'notes.txt'), 'one\ntwo\nthree\n', 'utf8');
  await writeFile(join(project, 'data.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

  const server = await gateway((body: Body, res) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (lastUser.includes('TURN_1')) {
      if (!toolMsgs.length) {
        res.end(toolCalls(
          { id: 'c1', name: 'edit', arguments: { path: 'notes.txt', edits: [{ oldText: 'two', newText: 'TWO' }] } },
          { id: 'c2', name: 'write', arguments: { path: 'created.txt', content: 'brand new\n' } },
        ));
      } else {
        res.end(streamed('Turn 1 done.'));
      }
      return;
    }

    if (lastUser.includes('TURN_2')) {
      if (!toolMsgs.length) {
        res.end(toolCalls(
          { id: 'c3', name: 'write', arguments: { path: 'notes.txt', content: 'completely overwritten later\n' } },
          { id: 'c4', name: 'write', arguments: { path: 'data.bin', content: 'text-now' } },
        ));
      } else {
        res.end(streamed('Turn 2 done.'));
      }
      return;
    }

    res.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

    const r1 = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r1, message: 'TURN_1' }));
    await settled(core, convId);

    const r2 = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2, message: 'TURN_2' }));
    await settled(core, convId);

    // Even after Turn 2 overwrote notes.txt on disk, Turn 1's diff still resolves from persisted postState blob!
    const diff1 = await core.changes.diff({ conversationId: convId, requestId: r1 });
    assert.equal(diff1.conversationId, convId);
    assert.equal(diff1.requestId, r1);
    assert.equal(diff1.hasUnknownEffects, false);
    assert.equal(diff1.files.length, 2);

    const notesDiff = diff1.files.find(f => f.displayPath === 'notes.txt');
    assert.ok(notesDiff);
    assert.equal(notesDiff.action, 'modified');
    assert.equal(notesDiff.status, 'ok');
    assert.equal(notesDiff.truncated, false);
    assert.equal(notesDiff.diff, ' 1 one\n-2 two\n+2 TWO\n 3 three');

    const createdDiff = diff1.files.find(f => f.displayPath === 'created.txt');
    assert.ok(createdDiff);
    assert.equal(createdDiff.action, 'created');
    assert.equal(createdDiff.status, 'ok');
    assert.equal(createdDiff.diff, '+1 brand new');

    // Turn 2 touched binary file `data.bin`: classified as binary with null diff.
    const diff2 = await core.changes.diff({ conversationId: convId, requestId: r2 });
    const binDiff = diff2.files.find(f => f.displayPath === 'data.bin');
    assert.ok(binDiff);
    assert.equal(binDiff.status, 'binary');
    assert.equal(binDiff.diff, null);

    // Unknown requestId returns empty diff cleanly.
    const empty = await core.changes.diff({ conversationId: convId, requestId: randomUUID() });
    assert.deepEqual(empty.files, []);
    assert.equal(empty.hasUnknownEffects, false);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
