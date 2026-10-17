import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTranscript, messageKey } from './transcript-find.ts';

const snapshot = {
  conversationId: 'conversation-a',
  requests: [
    { requestId: 'one', message: 'Echo ECHO echo 中文😀echo [a.*] <img> aaa', outcome: { status: 'answered', answer: 'echo 中文 😀ECHO [a.*] <img> aa' } },
    { requestId: 'two', message: 'tail', outcome: { status: 'pending' } },
    { requestId: 'three', message: 'head', outcome: { status: 'failed', answer: 'echo' } },
  ],
};
const find = query => findTranscript(snapshot, 'conversation-a', query);

test('literal English folding, Chinese, emoji offsets and non-overlapping occurrences retain source text', () => {
  for (const [query, count] of [['eChO', 6], ['中文', 2], ['😀echo', 2], ['[a.*]', 2], ['<img>', 2], ['aa', 2], ['tailhead', 0], ['', 0], ['absent', 0]]) {
    const result = find(query);
    assert.equal(result.ordered.length, count, query);
    for (const request of snapshot.requests) {
      for (const [role, text] of [['user', request.message], ['assistant', request.outcome.status === 'answered' ? request.outcome.answer : '']]) {
        for (const match of result.messages.get(messageKey(request.requestId, role)) ?? []) {
          assert.equal(text.slice(match.start, match.end).replace(/[A-Z]/g, c => c.toLowerCase()), query.toLowerCase());
        }
      }
    }
  }
  assert.deepEqual(find('echo').ordered.map(m => m.id), [
    'conversation-a:one:user:0', 'conversation-a:one:user:5', 'conversation-a:one:user:10', 'conversation-a:one:user:19',
    'conversation-a:one:assistant:0', 'conversation-a:one:assistant:10',
  ]);
});

test('polls retain stable identities, wrong/missing snapshots fail closed, only answered text enters results', () => {
  assert.deepEqual(findTranscript(structuredClone(snapshot), 'conversation-a', 'echo'), find('echo'));
  assert.equal(findTranscript(snapshot, 'conversation-b', 'echo').ordered.length, 0);
  assert.equal(findTranscript(undefined, 'conversation-a', 'echo').ordered.length, 0);
  assert.equal(find('pending').ordered.length, 0);
  assert.equal(find('failed').ordered.length, 0);
  const committed = structuredClone(snapshot);
  committed.requests[1].outcome = { status: 'answered', answer: 'echo' };
  assert.deepEqual(findTranscript(committed, 'conversation-a', 'echo').ordered.slice(0, 6), find('echo').ordered);
  assert.equal(findTranscript(committed, 'conversation-a', 'echo').ordered.length, 7);
});

test('query bound, whitespace, no cross-message matches and offset-safe English-only folding', () => {
  const data = { conversationId: 'a', requests: [{ requestId: 'r', message: 'x'.repeat(201) + '\n A\tB İ😀END', outcome: { status: 'answered', answer: 'begin' } }] };
  assert.equal(findTranscript(data, 'a', 'x'.repeat(200)).ordered.length, 1);
  assert.equal(findTranscript(data, 'a', 'x'.repeat(201)).ordered.length, 0);
  assert.equal(findTranscript(data, 'a', '\n a\tb').ordered.length, 1);
  assert.equal(findTranscript(data, 'a', 'endbegin').ordered.length, 0);
  const [match] = findTranscript(data, 'a', '😀end').ordered;
  assert.equal(data.requests[0].message.slice(match.start, match.end), '😀END');
  assert.equal(findTranscript(data, 'a', 'i').ordered.length, 1); // Only the answer's "i", not İ.
});
