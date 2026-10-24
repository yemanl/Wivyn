import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TranscriptItemSchema } from './transcript.js';

test('changed-file DTO rejects extra data, invalid paths and oversized diff payloads', () => {
  const item = { seq: 4, requestId: '0e186b8c-b4e1-46f7-a64d-b47b6f06c311', live: false, type: 'changes', files: [{ path: '/project/a.ts', diff: '-1 old\n+1 new' }], incomplete: false };
  assert.deepEqual(TranscriptItemSchema.parse(item), item);
  for (const invalid of [
    { ...item, secret: 'private' }, { ...item, incomplete: 'false' },
    { ...item, files: [{ ...item.files[0], before: 'private unchanged file content' }] },
    { ...item, files: [{ path: '', diff: '' }] },
    { ...item, files: [{ path: '/a', diff: 'x'.repeat(65_537) }] },
    { ...item, files: Array(201).fill(item.files[0]) },
    { ...item, files: Array(2).fill({ path: '/a', diff: 'x'.repeat(40_000) }) },
  ]) assert.equal(TranscriptItemSchema.safeParse(invalid).success, false);
});
