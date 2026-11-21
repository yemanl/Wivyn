import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTextBuffer, threeWayMerge } from './merge.js';

test('threeWayMerge cleanly merges non-overlapping edits at different regions of the same file', () => {
  const base = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', ''].join('\n');
  const current = ['line 1 (edited by A)', 'line 2', 'line 3', 'line 4', 'line 5', ''].join('\n');
  const incoming = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5 (edited by B)', ''].join('\n');

  const res = threeWayMerge(base, current, incoming, 'Worker A', 'Worker B');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(
      res.merged,
      ['line 1 (edited by A)', 'line 2', 'line 3', 'line 4', 'line 5 (edited by B)', ''].join('\n'),
    );
  }
});

test('threeWayMerge deduplicates identical overlapping edits cleanly', () => {
  const base = 'alpha\nbeta\ngamma\n';
  const both = 'alpha\nBETA\ngamma\n';
  const res = threeWayMerge(base, both, both, 'A', 'B');
  assert.deepEqual(res, { ok: true, merged: both });
});

test('threeWayMerge reports structured conflict markers when two subagents diverge on the same line', () => {
  const base = 'header\ntarget = 1\nfooter\n';
  const current = 'header\ntarget = 2\nfooter\n';
  const incoming = 'header\ntarget = 3\nfooter\n';

  const res = threeWayMerge(base, current, incoming, 'Worker A', 'Worker B');
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.ok(res.conflictPreview.includes('<<<<<<< Worker A'));
    assert.ok(res.conflictPreview.includes('target = 2'));
    assert.ok(res.conflictPreview.includes('======='));
    assert.ok(res.conflictPreview.includes('target = 3'));
    assert.ok(res.conflictPreview.includes('>>>>>>> Worker B'));
  }
});

test('isTextBuffer distinguishes UTF-8 text from binary buffers containing NUL bytes', () => {
  assert.equal(isTextBuffer(Buffer.from('hello world\n', 'utf8')), true);
  assert.equal(isTextBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), false);
});
