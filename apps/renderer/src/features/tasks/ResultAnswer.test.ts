import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskResult } from '@wivyn/contracts';
import { ResultAnswer } from './ResultAnswer.js';
const result: TaskResult = { resultId: 'a', taskId: 'task', conversationId: 'chat', requestId: 'request', answer: '<img src=x onerror="window.UNTRUSTED=true"> 中文😀\n ', committedAt: null, sourcesKnown: false, sources: [], routineId: null, occurrenceId: null };
test('shared answer starts closed, renders inert exact text in a labelled keyboard viewport and keys replacement identity', () => {
  const html = renderToStaticMarkup(createElement(ResultAnswer, { result }));
  assert.match(html, /Find in result/); assert.match(html, /aria-expanded="false"/);
  assert.match(html, /role="region" aria-label="Scrollable committed answer" tabindex="0"/);
  assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img|<mark|<textarea/);
  const a = ResultAnswer({ result });
  const poll = ResultAnswer({ result: { ...result } });
  const b = ResultAnswer({ result: { ...result, resultId: 'b' } });
  assert.equal(a.key, poll.key); assert.equal(a.type, poll.type);
  assert.notEqual(a.key, b.key);
});

test('multiple shared answer instances have unique control IDs', () => {
  const html = renderToStaticMarkup(createElement('div', null,
    createElement(ResultAnswer, { result }),
    createElement(ResultAnswer, { result: { ...result, resultId: 'b' } })));
  const controlled = [...html.matchAll(/aria-controls="([^"]+)"/g)].map(match => match[1]);
  assert.equal(controlled.length, 2);
  assert.equal(new Set(controlled).size, 2);
});
