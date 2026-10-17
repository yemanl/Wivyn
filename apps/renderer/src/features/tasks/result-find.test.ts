import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findResult, RESULT_QUERY_LIMIT } from './result-find.js';

const result = { answer: 'İ😀Echo ECHO echo 中文😀echo [a.*] <img> aaa\n A\tB\n', instructions: 'excluded', taskId: 'excluded', sources: [{ label: 'excluded' }] };
test('result matching is answer-only, literal, non-overlapping and offset-safe', () => {
  for (const [query, total] of [['eChO', 4], ['中文', 1], ['😀echo', 2], ['[a.*]', 1], ['<img>', 1], ['aa', 1], ['\n a\tb\n', 1], [' ', 7], ['excluded', 0], ['i', 1], ['i̇', 0], ['', 0], ['absent', 0]] as const) {
    const matches = findResult(result, query);
    assert.equal(matches.length, total, query);
    for (const match of matches) assert.equal(result.answer.slice(match.start, match.end).replace(/[A-Z]/g, c => c.toLowerCase()), query.replace(/[A-Z]/g, c => c.toLowerCase()));
  }
  assert.deepEqual(findResult(result, 'echo'), [{ start: 3, end: 7 }, { start: 8, end: 12 }, { start: 13, end: 17 }, { start: 22, end: 26 }]);
  assert.equal(findResult({ answer: 'İΣς' }, 'i').length, 0);
  assert.equal(findResult({ answer: 'İΣς' }, 'σ').length, 0);
});
test('query bound counts UTF-16 units and preserves whitespace/newlines without trimming', () => {
  assert.equal(RESULT_QUERY_LIMIT, 200);
  assert.deepEqual(findResult({ answer: 'x'.repeat(201) }, 'x'.repeat(200)), [{ start: 0, end: 200 }]);
  assert.deepEqual(findResult({ answer: 'x'.repeat(201) }, 'x'.repeat(201)), []);
  assert.equal(findResult({ answer: '😀'.repeat(101) }, '😀'.repeat(100)).length, 1);
  assert.equal(findResult({ answer: '😀'.repeat(101) }, '😀'.repeat(101)).length, 0);
  assert.deepEqual(findResult({ answer: ' \n\t' }, ' \n'), [{ start: 0, end: 2 }]);
});
