import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { openAgent } from './agent.js';
import { cleanTitle, DEFAULT_TITLE } from './conversation-title.js';
import { providerFromEnvironment } from './provider.js';

test('cleanTitle keeps one short plain line and rejects nothing-left or the default', () => {
  assert.equal(cleanTitle('"整理本周阅读笔记。"'), '整理本周阅读笔记');
  assert.equal(cleanTitle('Title: **Compare vector indexes**\nextra line'), 'Compare vector indexes');
  assert.equal(cleanTitle('# 标题：比较两种索引？'), '比较两种索引');
  assert.equal(cleanTitle('  \n  '), undefined);
  assert.equal(cleanTitle(`"${DEFAULT_TITLE}"`), undefined);
  assert.equal([...cleanTitle('字'.repeat(80))!].length, 40);
});

/** Answers every model request, the naming call included, with `reply`; counts the requests. */
async function gateway(reply: string) {
  let calls = 0;
  const server = createServer(async (request, response) => {
    calls++;
    for await (const _chunk of request) {}
    const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(chunk({ role: 'assistant', content: reply }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const config = () => providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  return { config, calls: () => calls, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

async function titleOf(agent: Awaited<ReturnType<typeof openAgent>>, conversationId: string) {
  return (await agent.listConversations()).conversations.find(item => item.conversationId === conversationId)!.title;
}

test('a new conversation is named once from its first message; a renamed one and later messages are left alone', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-title-'));
  const model = await gateway('“比较两种本地向量索引。”');
  const agent = await openAgent({ dataDirectory: directory, provider: model.config(), autoTitle: true });
  const submit = (conversationId: string, message: string) => agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
  try {
    const { conversationId } = await agent.createConversation();
    await submit(conversationId, 'Which local vector index should I use?');
    for (let i = 0; i < 200 && await titleOf(agent, conversationId) === DEFAULT_TITLE; i++) await pause(25);
    assert.equal(await titleOf(agent, conversationId), '比较两种本地向量索引');
    // Both of the first conversation's requests (its answer and its name) are in before counting the second's.
    for (let i = 0; i < 200 && model.calls() < 2; i++) await pause(25);
    assert.equal(model.calls(), 2);

    // The owner's name wins: renamed before the first message, it is never replaced.
    const named = await agent.createConversation();
    await agent.updateConversation({ action: 'rename', conversationId: named.conversationId, title: 'Mine' });
    const before = model.calls();
    await submit(named.conversationId, 'Something else entirely.');
    for (let i = 0; i < 40 && model.calls() === before; i++) await pause(25);
    await pause(200);
    assert.equal(await titleOf(agent, named.conversationId), 'Mine');
    assert.equal(model.calls(), before + 1, 'only the answer was requested, no naming call');
  } finally { await agent.close(); await model.close(); await rm(directory, { recursive: true, force: true }); }
});
