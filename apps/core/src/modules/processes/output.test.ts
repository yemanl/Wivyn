import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secondsOf } from './leftovers.js';
import { OutputBuffer, plainText } from './output.js';

test('output arrives as plain text, even when a chunk cuts an escape, a character or a line end in two', () => {
  const text = plainText();
  const bytes = Buffer.from('\u001b[32m✓ ready\u001b[0m in 120ms\r\nVITE\r');
  const lineEnd = bytes.indexOf('\r') + 1;
  const cut = [bytes.subarray(0, 3), bytes.subarray(3, 7), bytes.subarray(7, lineEnd), bytes.subarray(lineEnd)];
  assert.equal(cut.map(chunk => text.write(chunk)).join('') + text.end(), '✓ ready in 120ms\nVITE\n');
});

test('the buffer keeps the latest output and tells a reader that fell behind how much it missed', () => {
  const buffer = new OutputBuffer(10);
  buffer.append('abcdef');
  assert.deepEqual(buffer.read(), { text: 'abcdef', skipped: 0, next: 6 });
  buffer.append('ghijkl');
  assert.deepEqual(buffer.read(6), { text: 'ghijkl', skipped: 0, next: 12 });
  assert.deepEqual(buffer.read(0), { text: 'cdefghijkl', skipped: 2, next: 12 }, 'the first two characters were dropped');
  assert.deepEqual(buffer.read(4, 3), { text: 'jkl', skipped: 5, next: 12 }, 'a read returns the latest of what is after it');
  assert.deepEqual(buffer.read(99), { text: '', skipped: 0, next: 12 });
});

test('ps elapsed times read as seconds', () => {
  assert.equal(secondsOf('00:07'), 7);
  assert.equal(secondsOf('12:03:04'), 43_384);
  assert.equal(secondsOf('2-00:00:01'), 172_801);
  assert.equal(secondsOf('soon'), null);
});
