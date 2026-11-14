import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, streamed, until, type TestCore } from '../../testing/core.js';
import { cleanTitle } from './index.js';

test('cleanTitle keeps one short plain line and rejects nothing left', () => {
  assert.equal(cleanTitle('"整理本周阅读笔记。"'), '整理本周阅读笔记');
  assert.equal(cleanTitle('Title: **Compare vector indexes**\nextra line'), 'Compare vector indexes');
  assert.equal(cleanTitle('# 标题：比较两种索引？'), '比较两种索引');
  assert.equal(cleanTitle('  \n  '), undefined);
  assert.equal([...cleanTitle('字'.repeat(80))!].length, 40);
});

async function titleOf(core: TestCore, conversationId: string) {
  return (await core.conversations.list({})).conversations.find(item => item.conversationId === conversationId)!.title;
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
  const core = await openCore(root, { env: model.env(), off: [] });
  const submit = (conversationId: string, message: string) => core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
  try {
    const { conversationId } = await core.conversations.create({ conversationId: randomUUID() });
    await submit(conversationId, 'Which local vector index should I use?');
    await until(async () => await titleOf(core, conversationId) !== 'Conversation');
    assert.equal(await titleOf(core, conversationId), '比较两种本地向量索引');
    assert.ok(core.events.some(event => event.module === 'conversations' && event.event === 'changed'));
    // Both of the first conversation's requests (its answer and its name) are in before counting the second's.
    await until(() => calls >= 2);
    assert.equal(calls, 2);

    // The owner's name wins: renamed before the first message, it is never replaced.
    const named = await core.conversations.create({ conversationId: randomUUID() });
    await core.conversations.update({ action: 'rename', conversationId: named.conversationId, title: 'Mine' });
    const before = calls;
    await submit(named.conversationId, 'Something else entirely.');
    await until(() => calls > before);
    await pause(200);
    assert.equal(await titleOf(core, named.conversationId), 'Mine');
    assert.equal(calls, before + 1, 'only the answer was requested, no naming call');
  } finally { await core.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('with the title module left out a conversation keeps the default title', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-untitled-'));
  const model = await gateway((_body, response) => { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.end(streamed('Named')); });
  const core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello' }));
    await until(async () => (await core.conversations.snapshot({ conversationId })).turns.every(turn => turn.status === 'answered'));
    assert.equal(await titleOf(core, conversationId), 'Conversation');
  } finally { await core.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('naming uses the title slot\'s model when one is set, and the default model otherwise', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-title-slot-'));
  const asked: { model: string; naming: boolean }[] = [];
  const model = await gateway((body, response) => {
    asked.push({ model: body.model, naming: JSON.stringify(body.messages[0]).includes('You name conversations') });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Named'));
  });
  const core = await openCore(root, { off: [] });
  const configuration = (slots?: { title: { provider: string; modelId: string } }) => ({
    providers: [{ id: 'local', name: 'Local', baseUrl: `http://127.0.0.1:${model.port}/v1`, enabled: true, apiKey: 'synthetic', models: [
      { id: 'big', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
      { id: 'small', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false },
    ] }],
    defaultModel: { provider: 'local', modelId: 'big' },
    compaction: { enabled: true, thresholdPercent: 85 as const },
    ...(slots ? { slots } : {}),
  });
  const named = async () => {
    const { conversationId } = await core.conversations.create({ conversationId: randomUUID() });
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello' }));
    await until(async () => await titleOf(core, conversationId) === 'Named');
    await until(() => asked.filter(item => !item.naming).length === asked.filter(item => item.naming).length);
    return asked.splice(0).sort((a, b) => Number(a.naming) - Number(b.naming)).map(item => item.model);
  };
  try {
    await core.models.save(configuration({ title: { provider: 'local', modelId: 'small' } }));
    assert.deepEqual((await core.models.settings({})).model?.slots, { title: { provider: 'local', modelId: 'small' } });
    assert.deepEqual(await named(), ['big', 'small'], 'the answer uses the default model, the name the slot\'s');

    await core.models.save(configuration());
    assert.deepEqual(await named(), ['big', 'big'], 'without a slot the name uses the default model');

    await core.models.save(configuration({ title: { provider: 'local', modelId: 'gone' } }));
    assert.deepEqual(await named(), ['big', 'big'], 'a slot naming a model that is not there falls back to the default');
  } finally { await core.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});
