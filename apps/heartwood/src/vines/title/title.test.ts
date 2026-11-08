import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { gateway, openHeartwood, streamed, until, type TestHeartwood } from '../../fixtures/heartwood.js';
import { cleanTitle } from './index.js';

test('cleanTitle keeps one short plain line and rejects nothing left', () => {
  assert.equal(cleanTitle('"整理本周阅读笔记。"'), '整理本周阅读笔记');
  assert.equal(cleanTitle('Title: **Compare vector indexes**\nextra line'), 'Compare vector indexes');
  assert.equal(cleanTitle('# 标题：比较两种索引？'), '比较两种索引');
  assert.equal(cleanTitle('  \n  '), undefined);
  assert.equal([...cleanTitle('字'.repeat(80))!].length, 40);
});

async function titleOf(heartwood: TestHeartwood, conversationId: string) {
  return (await heartwood.conversations.list({})).conversations.find(item => item.conversationId === conversationId)!.title;
}

test('a new conversation is named once from its first message; a renamed one and later messages are left alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-title-'));
  let calls = 0;
  // Every model request, the naming call included, gets the same reply.
  const model = await gateway((_body, response) => {
    calls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('“比较两种本地向量索引。”'));
  });
  const heartwood = await openHeartwood(root, { env: model.env(), off: [] });
  const submit = (conversationId: string, message: string) => heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
  try {
    const { conversationId } = await heartwood.conversations.create({ conversationId: randomUUID() });
    await submit(conversationId, 'Which local vector index should I use?');
    await until(async () => await titleOf(heartwood, conversationId) !== 'Conversation');
    assert.equal(await titleOf(heartwood, conversationId), '比较两种本地向量索引');
    assert.ok(heartwood.events.some(event => event.vine === 'conversations' && event.event === 'changed'));
    // Both of the first conversation's requests (its answer and its name) are in before counting the second's.
    await until(() => calls >= 2);
    assert.equal(calls, 2);

    // The owner's name wins: renamed before the first message, it is never replaced.
    const named = await heartwood.conversations.create({ conversationId: randomUUID() });
    await heartwood.conversations.update({ action: 'rename', conversationId: named.conversationId, title: 'Mine' });
    const before = calls;
    await submit(named.conversationId, 'Something else entirely.');
    await until(() => calls > before);
    await pause(200);
    assert.equal(await titleOf(heartwood, named.conversationId), 'Mine');
    assert.equal(calls, before + 1, 'only the answer was requested, no naming call');
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('with the title Vine switched off a conversation keeps the default title', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-untitled-'));
  const model = await gateway((_body, response) => { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.end(streamed('Named')); });
  const heartwood = await openHeartwood(root, { env: model.env() });
  try {
    assert.equal((await heartwood.trellis.vines({})).find(vine => vine.name === 'title')?.status, 'off');
    const conversationId = await heartwood.root();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello' }));
    await until(async () => (await heartwood.conversations.snapshot({ conversationId })).turns.every(turn => turn.status === 'answered'));
    assert.equal(await titleOf(heartwood, conversationId), 'Conversation');
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});
