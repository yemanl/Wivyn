import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { SubmissionSchema, type ModelInput } from '@wivyn/accord';
import { openAgent } from './agent.js';
import { compactionPolicyFor } from './composer.js';
import { providerFromEnvironment } from './provider.js';

async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 300; i++) { if (await check()) return; await pause(20); }
  assert.fail('Timed out waiting for persisted Harness output');
}

test('compactionPolicyFor scales thresholds with contextWindow and respects user preference', () => {
  const small = compactionPolicyFor(32_768);
  assert.equal(small.reserveTokens, 4_096);
  assert.equal(small.keepRecentTokens, 8_192);
  assert.equal(small.backgroundTokens, 4_096);
  const large = compactionPolicyFor(200_000);
  assert.equal(large.reserveTokens, 25_000);
  assert.equal(large.keepRecentTokens, 50_000);
  assert.equal(large.backgroundTokens, 25_000);
  const disabled = compactionPolicyFor(200_000, { enabled: false, thresholdPercent: 75 });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.reserveTokens, 32_768);
});

test('conversation models reach actual requests, stay isolated and survive settings refresh and reopen with per-model dynamic context windows', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-composer-'));
  const project = join(directory, 'project');
  const otherProject = join(directory, 'other-project');
  await mkdir(project); await mkdir(otherProject);
  await writeFile(join(project, 'AGENTS.md'), 'FIRST_PROJECT_INSTRUCTIONS');
  await writeFile(join(otherProject, 'AGENTS.md'), 'SECOND_PROJECT_INSTRUCTIONS');
  const calls: string[] = [];
  const prompts: string[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push(input.model); prompts.push(JSON.stringify(input.messages));
    const packet = (delta: object, finish_reason: string | null, usage?: object) => `data: ${JSON.stringify({ id: 'composer', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(packet({ role: 'assistant', content: 'Saved answer' }, null) + packet({}, 'stop', { prompt_tokens: 123, completion_tokens: 7, total_tokens: 130 }) + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const options = { home: join(directory, 'home'), dataDirectory: join(directory, 'data'), provider: providerFromEnvironment({}) };
  let agent = await openAgent(options);
  try {
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const model: ModelInput = {
      providers: [{
        id: 'local',
        name: 'Local',
        baseUrl,
        enabled: true,
        apiKey: 'synthetic',
        models: [
          { id: 'first', contextWindow: 32_768, maxTokens: 4_096, reasoning: false },
          { id: 'second', contextWindow: 200_000, maxTokens: 16_384, reasoning: true },
        ],
      }],
      defaultModel: { provider: 'local', modelId: 'first' },
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await agent.settings.model(model);
    await agent.automaticMemory.setEnabled(false);
    const a = (await agent.snapshot()).conversationId;
    const b = (await agent.createConversation()).conversationId;
    const initial = await agent.composer.get(a);
    assert.deepEqual(initial.models.map(item => item.id), ['first', 'second']);
    assert.equal(initial.context?.reportedTokens, null);
    assert.equal(initial.context?.limit, 32_768);
    assert.equal(initial.context?.compaction.blockingAt, 28_672);
    assert.equal(initial.context?.compaction.backgroundAt, 24_576);
    await agent.composer.model(a, 'second', 'local');
    await agent.updateConversation({ action: 'project', conversationId: a, cwd: project });
    const afterSwitch = await agent.composer.get(a);
    assert.equal(afterSwitch.current, 'second');
    assert.equal(afterSwitch.context?.limit, 200_000);
    assert.equal(afterSwitch.context?.compaction.blockingAt, 175_000);
    assert.equal(afterSwitch.context?.compaction.backgroundAt, 150_000);
    assert.equal((await agent.composer.get(b)).current, 'first');
    await assert.rejects(agent.composer.model(a, 'unknown'));
    await assert.rejects(agent.composer.model(randomUUID(), 'first'));
    async function send(id: string, message = 'Check conversation model') {
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await agent.snapshot(id)).turns.every(turn => turn.status === 'answered'));
    }
    await send(a); await send(b);
    assert.deepEqual(calls, ['second', 'first']);
    assert.match(prompts[0]!, /FIRST_PROJECT_INSTRUCTIONS/);
    assert.doesNotMatch(prompts[1]!, /FIRST_PROJECT_INSTRUCTIONS/);
    const usage = (await agent.composer.get(a)).context;
    assert.equal(usage?.reportedTokens, 130);
    assert.equal(usage.tokens, 130);
    assert.equal(usage.estimatedTokens, 0);
    assert.equal(usage.limit, 200_000);
    assert.equal(usage.compaction.blockingAt, 175_000);
    assert.equal(usage.compaction.backgroundAt, 150_000);
    await agent.settings.model({ ...model, providers: model.providers.map(p => ({ ...p, apiKey: undefined })) });
    assert.equal((await agent.composer.get(a)).current, 'second');
    await agent.close(); agent = await openAgent(options);
    assert.equal((await agent.composer.get(a)).current, 'second');
    assert.equal((await agent.listConversations()).conversations.find(item => item.conversationId === a)?.project?.cwd, await realpath(project));
    assert.equal((await agent.composer.get(b)).current, 'first');
    assert.deepEqual((await agent.composer.get(a)).context, usage);
    await send(a);
    assert.equal(calls.at(-1), 'second');
    await agent.updateConversation({ action: 'project', conversationId: a, cwd: otherProject });
    await send(a);
    assert.equal(calls.at(-1), 'second');
    assert.match(prompts.at(-1)!, /SECOND_PROJECT_INSTRUCTIONS/);
    await agent.updateConversation({ action: 'project', conversationId: a, cwd: null });
    await send(a);
    assert.equal(calls.at(-1), 'second');
    assert.equal((await agent.listConversations()).conversations.find(item => item.conversationId === a)?.project, null);
    await agent.settings.model({
      ...model,
      providers: [{ ...model.providers[0]!, apiKey: undefined, models: [model.providers[0]!.models[0]!] }],
    });
    assert.equal((await agent.composer.get(a)).current, 'first');
    assert.deepEqual((await agent.composer.get(a)).models.map(item => item.id), ['first']);
    assert.equal(JSON.stringify(await agent.composer.get(a)).includes('synthetic'), false);
    const before = calls.length;
    for (let index = 0; index < 24; index++) await send(a, 'project context '.repeat(200));
    assert.equal(calls.length - before, 24, 'Below-threshold turns must not spend provider requests on compaction');
  } finally {
    await agent.close(); server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
