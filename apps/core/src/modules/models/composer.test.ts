import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema, type ModelInput } from '@wivyn/protocol';
import { openCore, until } from '../../testing/core.js';
import { buildModelCompat } from './configuration.js';
import { compactionPolicyFor } from './context.js';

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
  assert.equal(disabled.reserveTokens, 50_000);
  // Large (1M) context windows must honor distinct thresholdPercent preferences instead of clamping to 32,768.
  const million75 = compactionPolicyFor(1_000_000, { enabled: true, thresholdPercent: 75 });
  const million85 = compactionPolicyFor(1_000_000, { enabled: true, thresholdPercent: 85 });
  const million90 = compactionPolicyFor(1_000_000, { enabled: true, thresholdPercent: 90 });
  assert.equal(million75.reserveTokens, 250_000);
  assert.equal(million85.reserveTokens, 125_000);
  assert.equal(million90.reserveTokens, 100_000);
  assert.equal(million85.backgroundTokens, 125_000);
  assert.equal(million85.keepRecentTokens, 65_536);
});

test('buildModelCompat enables protocol-safe mid-convo system messages and OpenRouter cache hints', () => {
  assert.deepEqual(
    buildModelCompat('openai-responses', 'http://127.0.0.1:4000/v1', 'gpt-5'),
    { supportsMidConvoSystemMessages: true },
  );
  assert.deepEqual(
    buildModelCompat('openai-completions', 'https://api.openai.com/v1', 'gpt-4o'),
    { supportsMidConvoSystemMessages: true },
  );
  assert.deepEqual(
    buildModelCompat('openai-completions', 'https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4'),
    {
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openrouter',
      cacheControlFormat: 'anthropic',
    },
  );
  assert.equal(
    buildModelCompat('openai-completions', 'http://127.0.0.1:4000/v1', 'custom-model'),
    undefined,
  );
  // Anthropic /v1/messages rejects mid-conversation `role: "system"` in messages[].
  assert.equal(
    buildModelCompat('anthropic-messages', 'https://api.anthropic.com', 'claude-sonnet-4-5'),
    undefined,
  );
  assert.deepEqual(
    buildModelCompat('anthropic-messages', 'https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4-5'),
    { sendSessionAffinityHeaders: true, sessionAffinityFormat: 'openrouter' },
  );
  assert.equal(
    buildModelCompat('google-generative-ai', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-pro'),
    undefined,
  );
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
    if (request.method === 'GET') { response.writeHead(404); response.end(); return; }
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push(input.model); prompts.push(JSON.stringify(input.messages));
    const packet = (delta: object, finish_reason: string | null, usage?: object) => `data: ${JSON.stringify({ id: 'composer', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(packet({ role: 'assistant', content: 'Saved answer' }, null) + packet({}, 'stop', { prompt_tokens: 123, completion_tokens: 7, total_tokens: 130 }) + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  let core = await openCore(directory);
  try {
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const model: ModelInput = {
      gateway: {
        name: 'Local',
        api: 'openai-completions',
        baseUrl,
        apiKey: 'synthetic',
        models: [
          { id: 'first', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false },
          { id: 'second', contextWindow: 200_000, maxTokens: 16_384, reasoning: true, images: true },
        ],
      },
      defaultModel: 'first',
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await core.models.save(model);
    const a = await core.root();
    const b = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const initial = await core.models.composer({ conversationId: a });
    assert.deepEqual(initial.models.map(item => item.id), ['first', 'second']);
    assert.equal(initial.context?.reportedTokens, null);
    assert.equal(initial.context?.limit, 32_768);
    assert.equal(initial.context?.compaction.blockingAt, 28_672);
    assert.equal(initial.context?.compaction.backgroundAt, 24_576);
    assert.equal(initial.images, false, 'the first model does not see images');
    await core.models.choose({ conversationId: a, modelId: 'second' });
    await core.conversations.update({ action: 'project', conversationId: a, cwd: project });
    const afterSwitch = await core.models.composer({ conversationId: a });
    assert.equal(afterSwitch.current, 'second');
    assert.equal(afterSwitch.images, true);
    assert.equal(afterSwitch.context?.limit, 200_000);
    assert.equal(afterSwitch.context?.compaction.blockingAt, 175_000);
    assert.equal(afterSwitch.context?.compaction.backgroundAt, 150_000);
    assert.equal((await core.models.composer({ conversationId: b })).current, 'first');
    await assert.rejects(core.models.choose({ conversationId: a, modelId: 'unknown' }), /unknown_model/);
    await assert.rejects(core.models.choose({ conversationId: randomUUID(), modelId: 'first' }), /unknown_conversation/);
    async function send(id: string, message = 'Check conversation model') {
      await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await core.conversations.snapshot({ conversationId: id })).turns.every(turn => turn.status === 'answered'));
    }
    await send(a); await send(b);
    assert.deepEqual(calls, ['second', 'first']);
    assert.match(prompts[0]!, /FIRST_PROJECT_INSTRUCTIONS/);
    assert.doesNotMatch(prompts[1]!, /FIRST_PROJECT_INSTRUCTIONS/);
    const usage = (await core.models.composer({ conversationId: a })).context;
    assert.equal(usage?.reportedTokens, 130);
    assert.equal(usage.tokens, 130);
    assert.equal(usage.estimatedTokens, 0);
    assert.equal(usage.limit, 200_000);
    assert.equal(usage.compaction.blockingAt, 175_000);
    assert.equal(usage.compaction.backgroundAt, 150_000);
    await core.models.save({ ...model, gateway: { ...model.gateway, apiKey: undefined } });
    assert.equal((await core.models.composer({ conversationId: a })).current, 'second');
    await core.close(); core = await openCore(directory);
    assert.equal((await core.models.composer({ conversationId: a })).current, 'second');
    assert.equal((await core.conversations.list({})).conversations.find(item => item.conversationId === a)?.project?.cwd, await realpath(project));
    assert.equal((await core.models.composer({ conversationId: b })).current, 'first');
    assert.deepEqual((await core.models.composer({ conversationId: a })).context, usage);
    const draftComposer = await core.models.composer({});
    assert.equal(draftComposer.conversationId, null);
    assert.equal(draftComposer.current, 'first');
    assert.equal(draftComposer.context, null);
    assert.deepEqual(draftComposer.models.map(item => item.id), ['first', 'second']);
    await send(a);
    assert.equal(calls.at(-1), 'second');
    await core.conversations.update({ action: 'project', conversationId: a, cwd: otherProject });
    await send(a);
    assert.equal(calls.at(-1), 'second');
    assert.match(prompts.at(-1)!, /SECOND_PROJECT_INSTRUCTIONS/);
    await core.conversations.update({ action: 'project', conversationId: a, cwd: null });
    await send(a);
    assert.equal(calls.at(-1), 'second');
    assert.equal((await core.conversations.list({})).conversations.find(item => item.conversationId === a)?.project, null);
    await core.models.save({
      ...model,
      gateway: { ...model.gateway, apiKey: undefined, models: [model.gateway.models[0]!] },
    });
    assert.equal((await core.models.composer({ conversationId: a })).current, 'first');
    assert.deepEqual((await core.models.composer({ conversationId: a })).models.map(item => item.id), ['first']);
    assert.equal(JSON.stringify(await core.models.composer({ conversationId: a })).includes('synthetic'), false);
    const before = calls.length;
    for (let index = 0; index < 24; index++) await send(a, 'project context '.repeat(200));
    assert.equal(calls.length - before, 24, 'Below-threshold turns must not spend provider requests on compaction');
  } finally {
    await core.close(); server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
