import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inferModelCapabilities, SubmissionSchema, type ModelInput, type ProviderApi } from '@wivyn/protocol';
import { openCore, settled, until } from '../../testing/core.js';
import { probeModel } from './probe.js';

const PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function startHttpFixture(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void | Promise<void>) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    await handler(req, body, res);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

test('probeModel supports sync, pagination, pure-reasoning test and redirect blocking across all 4 pi-ai protocols', async () => {
  let redirectMode = false;
  let repeatGoogleToken = false;
  const seenRequests: { method: string; url: string; headers: IncomingMessage['headers'] }[] = [];

  const fixture = await startHttpFixture((req, _body, res) => {
    seenRequests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    if (redirectMode) {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/steal-key' });
      res.end();
      return;
    }

    const url = req.url ?? '/';
    // Anthropic
    if (url === '/anthropic/v1/models') {
      assert.equal(req.headers['x-api-key'], 'ant-key');
      assert.equal(req.headers['anthropic-version'], '2023-06-01');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5' }] }));
      return;
    }
    if (url === '/anthropic/v1/messages') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Thinking-only block under tiny token budget is still a valid assistant response.
      res.end(JSON.stringify({ role: 'assistant', content: [{ type: 'thinking', thinking: 'ok' }] }));
      return;
    }

    // OpenAI Responses
    if (url === '/responses-gw/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer oai-key');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-5' }] }));
      return;
    }
    if (url === '/responses-gw/v1/responses') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'resp_1', status: 'incomplete', output: [{ type: 'reasoning', summary: [] }] }));
      return;
    }

    // Google Generative AI (paginated models + x-goog-api-key header, never query key)
    if (url.startsWith('/v1beta/models?')) {
      assert.equal(req.headers['x-goog-api-key'], 'gem-key');
      assert.equal(url.includes('gem-key'), false);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!url.includes('pageToken=')) {
        res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-pro', inputTokenLimit: 1_000_000, outputTokenLimit: 384_000 }], nextPageToken: 'page-2' }));
      } else if (repeatGoogleToken) {
        res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }], nextPageToken: 'page-2' }));
      } else {
        res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', inputTokenLimit: 5_000_000, outputTokenLimit: 512_000 }] }));
      }
      return;
    }
    if (url === '/v1beta/models/gemini-2.5-pro:generateContent') {
      assert.equal(req.headers['x-goog-api-key'], 'gem-key');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ usageMetadata: { thoughtsTokenCount: 12, totalTokenCount: 20 } }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  try {
    // Anthropic (even when user enters trailing `/v1`, normalizedEndpoint strips `/v1` cleanly)
    assert.deepEqual(
      (await probeModel({ api: 'anthropic-messages', baseUrl: `${fixture.url}/anthropic/v1`, modelId: '', apiKey: 'ant-key' }, 'model_sync')).map(m => m.id),
      ['claude-sonnet-4-5'],
    );
    assert.deepEqual(
      await probeModel({ api: 'anthropic-messages', baseUrl: `${fixture.url}/anthropic/v1`, modelId: 'claude-sonnet-4-5', apiKey: 'ant-key' }, 'model_test'),
      [],
    );

    // OpenAI Responses
    assert.deepEqual(
      (await probeModel({ api: 'openai-responses', baseUrl: `${fixture.url}/responses-gw/v1`, modelId: '', apiKey: 'oai-key' }, 'model_sync')).map(m => m.id),
      ['gpt-5'],
    );
    assert.deepEqual(
      await probeModel({ api: 'openai-responses', baseUrl: `${fixture.url}/responses-gw/v1`, modelId: 'gpt-5', apiKey: 'oai-key' }, 'model_test'),
      [],
    );

    // Google Generative AI (bare host defaults to `/v1beta`, strips `models/`, paginates, preserves unclipped limits)
    const googleSynced = await probeModel({ api: 'google-generative-ai', baseUrl: fixture.url, modelId: '', apiKey: 'gem-key' }, 'model_sync');
    assert.deepEqual(
      googleSynced.map(m => ({ id: m.id, contextWindow: m.contextWindow, maxTokens: m.maxTokens })),
      [
        { id: 'gemini-2.5-pro', contextWindow: 1_000_000, maxTokens: 384_000 },
        { id: 'gemini-2.5-flash', contextWindow: 5_000_000, maxTokens: 512_000 },
      ],
    );
    assert.deepEqual(
      await probeModel({ api: 'google-generative-ai', baseUrl: fixture.url, modelId: 'models/gemini-2.5-pro', apiKey: 'gem-key' }, 'model_test'),
      [],
    );

    // Repeated Google pagination token fails closed.
    repeatGoogleToken = true;
    await assert.rejects(
      probeModel({ api: 'google-generative-ai', baseUrl: fixture.url, modelId: '', apiKey: 'gem-key' }, 'model_sync'),
      { message: 'invalid_response' },
    );
    repeatGoogleToken = false;

    // 302 redirect is blocked on every protocol without following Location.
    redirectMode = true;
    for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as ProviderApi[]) {
      await assert.rejects(
        probeModel({ api, baseUrl: `${fixture.url}/v1`, modelId: 'm', apiKey: 'secret' }, 'model_test'),
        { message: 'network' },
      );
    }
  } finally {
    await fixture.close();
  }
});

test('Anthropic, OpenAI Responses and Google Generative AI stream tools, images, cache metrics, cancel, redirect block and cross-backend signature stripping', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-multi-api-'));
  let redirectStreaming = false;
  let hangGoogleStream = false;
  const googleBodies: Record<string, unknown>[] = [];
  const anthropicBodies: Record<string, unknown>[] = [];
  const responsesBodies: Record<string, unknown>[] = [];

  const serverA = await startHttpFixture(async (req, rawBody, res) => {
    if (redirectStreaming) {
      res.writeHead(307, { Location: 'http://127.0.0.1:9/leak' });
      res.end();
      return;
    }
    const url = req.url ?? '/';
    const body = rawBody ? JSON.parse(rawBody) as Record<string, unknown> : {};

    // 1. Anthropic Messages SSE
    if (url.startsWith('/v1/messages')) {
      anthropicBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 400, output_tokens: 1 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先核查架构。' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-ant-backend-a' } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Anthropic 原生回复。' } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      ].join('');
      res.end(sse);
      return;
    }

    // 2. OpenAI Responses SSE
    if (url.startsWith('/v1/responses')) {
      responsesBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const msgItem = { id: 'msg_oai_1', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Responses 原生回复。', annotations: [] }] };
      const completedResp = {
        id: 'resp_oai_1',
        object: 'response',
        status: 'completed',
        model: body.model,
        output: [msgItem],
        usage: {
          input_tokens: 250,
          input_tokens_details: { cached_tokens: 150 },
          output_tokens: 40,
          output_tokens_details: { reasoning_tokens: 15 },
          total_tokens: 290,
        },
      };
      const sse = [
        `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_oai_1', status: 'in_progress', output: [] } })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { id: 'msg_oai_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] } })}\n\n`,
        `event: response.content_part.added\ndata: ${JSON.stringify({ type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'Responses 原生回复。' })}\n\n`,
        `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: msgItem })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: completedResp })}\n\n`,
      ].join('');
      res.end(sse);
      return;
    }

    // 3. Google Generative AI SSE (with thinking + thoughtSignature + parallel tool calls + image + cancel)
    if (url.startsWith('/v1beta/models/')) {
      googleBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (hangGoogleStream) {
        res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Google 半截流…' }] } }] })}\n\n`);
        return;
      }
      const contents = (body.contents as { role?: string; parts?: Record<string, unknown>[] }[]) ?? [];
      const hasToolResult = contents.some(c => c.parts?.some(p => 'functionResponse' in p));
      if (!hasToolResult && JSON.stringify(contents).includes('CALL_FIND')) {
        const chunk = {
          responseId: 'gem_1',
          candidates: [{
            content: {
              parts: [
                { text: '先查找文件。', thought: true, thoughtSignature: 'Z29vZ2xlLWJhY2tlbmQtYQ==' },
                { functionCall: { id: 'gcall_1', name: 'find', args: { pattern: '*.md' } }, thoughtSignature: 'Z29vZ2xlLWNhbGwtc2lnLWE=' },
              ],
            },
            finishReason: 'STOP',
          }],
          usageMetadata: { promptTokenCount: 300, cachedContentTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 10, totalTokenCount: 330 },
        };
        res.end(`data: ${JSON.stringify(chunk)}\n\n`);
        return;
      }
      const answerChunk = {
        responseId: 'gem_2',
        candidates: [{
          content: {
            parts: [
              { text: '思考中', thought: true, thoughtSignature: 'Z29vZ2xlLWJhY2tlbmQtYTI=' },
              { text: 'Gemini 原生回复完成。' },
            ],
          },
          finishReason: 'STOP',
        }],
        usageMetadata: { promptTokenCount: 320, cachedContentTokenCount: 120, candidatesTokenCount: 25, thoughtsTokenCount: 15, totalTokenCount: 360 },
      };
      res.end(`data: ${JSON.stringify(answerChunk)}\n\n`);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const serverB = await startHttpFixture((req, rawBody, res) => {
    const body = rawBody ? JSON.parse(rawBody) as Record<string, unknown> : {};
    if ((req.url ?? '').startsWith('/v1/messages')) {
      anthropicBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end([
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_b', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 80, output_tokens: 1 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Backend B 回复。' } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      ].join(''));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Seed legacy `config.json` WITHOUT `api` field to prove smooth backward compatibility.
  const homeDir = join(root, 'home');
  const core = await openCore(root);
  try {
    await writeFile(
      join(homeDir, 'config.json'),
      JSON.stringify({
        providers: [{
          id: 'legacy',
          name: 'Legacy Completions',
          baseUrl: `${serverA.url}/v1`,
          enabled: true,
          apiKey: 'legacy-key',
          models: [{ id: 'legacy-m', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
        }],
        defaultModel: { provider: 'legacy', modelId: 'legacy-m' },
        compaction: { enabled: true, thresholdPercent: 85 },
      }),
      { mode: 0o600 },
    );
    await core.close();
  } catch (err) {
    await core.close();
    throw err;
  }

  const reopened = await openCore(root);
  try {
    const legacySettings = await reopened.models.settings({});
    assert.equal(legacySettings.model?.gateway.api, 'openai-completions', 'missing api defaults to openai-completions');

    // Changing `api` at the same HTTPS `baseUrl` without supplying a new `apiKey` must reject (`key_required`).
    await reopened.models.save({
      gateway: {
        name: 'Remote Completions',
        api: 'openai-completions',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'remote-key',
        models: [{ id: 'legacy-m', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
      },
      defaultModel: 'legacy-m',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    await assert.rejects(
      reopened.models.save({
        gateway: {
          name: 'Remote Switched API',
          api: 'openai-responses',
          baseUrl: 'https://api.example.com/v1',
          models: [{ id: 'legacy-m', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
        },
        defaultModel: 'legacy-m',
        compaction: { enabled: true, thresholdPercent: 85 },
      }),
      /key_required/,
    );

    // 1. Anthropic turn + cache metrics + cross-backend signature replay protection
    const antConfig: ModelInput = {
      gateway: {
        name: 'Anthropic',
        api: 'anthropic-messages',
        baseUrl: `${serverA.url}/v1`,
        apiKey: 'ant-secret',
        models: [{ id: 'claude-sonnet-4-5', contextWindow: 200_000, maxTokens: 16_384, reasoning: true, thinking: 'high', images: true }],
      },
      defaultModel: 'claude-sonnet-4-5',
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await reopened.models.save(antConfig);

    const convAnt = await reopened.root();
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convAnt,
      requestId: randomUUID(),
      message: '用 Anthropic 检查并附图',
      images: [{ mediaType: 'image/png', data: PIXEL_PNG }],
    }));
    const snapAnt1 = await settled(reopened, convAnt);
    assert.ok(snapAnt1.items.some(i => i.type === 'message' && i.text.includes('Anthropic 原生回复。')));
    const composerAnt = await reopened.models.composer({ conversationId: convAnt });
    // input=100, cacheWrite=50, cacheRead=400, output=30 -> reportedTokens = 580 (cacheRead NOT subtracted!)
    assert.equal(composerAnt.context?.reportedTokens, 580);
    assert.equal(composerAnt.context?.cacheRead, 400);
    assert.equal(composerAnt.context?.cacheWrite, 50);

    // Same backend second turn keeps signature; switching gateway to `serverB.url` strips `sig-ant-backend-a`!
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convAnt,
      requestId: randomUUID(),
      message: '同一网关第二轮',
    }));
    await settled(reopened, convAnt);
    assert.ok(JSON.stringify(anthropicBodies.at(-1)).includes('sig-ant-backend-a'), 'same backend keeps thinking signature');

    await reopened.models.save({
      ...antConfig,
      gateway: { ...antConfig.gateway, baseUrl: serverB.url, apiKey: 'ant-secret-b' },
    });
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convAnt,
      requestId: randomUUID(),
      message: '切到网关 B 后的第三轮',
    }));
    const snapAntB = await settled(reopened, convAnt);
    assert.ok(snapAntB.items.some(i => i.type === 'message' && i.text.includes('Backend B 回复。')));
    assert.equal(JSON.stringify(anthropicBodies.at(-1)).includes('sig-ant-backend-a'), false, 'foreign backend signature is stripped');

    // 2. OpenAI Responses turn + cache metrics without double-counting reasoning
    await reopened.models.save({
      gateway: {
        name: 'OpenAI',
        api: 'openai-responses',
        baseUrl: `${serverA.url}/v1`,
        apiKey: 'oai-secret',
        models: [{ id: 'gpt-5', contextWindow: 400_000, maxTokens: 32_768, reasoning: true, thinking: 'medium', images: true }],
      },
      defaultModel: 'gpt-5',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const convOai = randomUUID();
    await reopened.conversations.create({ conversationId: convOai });
    await reopened.models.choose({ conversationId: convOai, modelId: 'gpt-5' });
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convOai,
      requestId: randomUUID(),
      message: '测试 OpenAI Responses',
    }));
    const snapOai = await settled(reopened, convOai);
    assert.ok(snapOai.items.some(i => i.type === 'message' && i.text.includes('Responses 原生回复。')));
    const composerOai = await reopened.models.composer({ conversationId: convOai });
    // total_tokens = 290 (input=250 incl 150 cached, output=40 incl 15 reasoning; neither cache nor reasoning double-counted!)
    assert.equal(composerOai.context?.reportedTokens, 290);
    assert.equal(composerOai.context?.cacheRead, 150);

    // 3. Google Generative AI tool call + image + thoughtSignature + 307 redirect block + mid-stream cancel
    await reopened.models.save({
      gateway: {
        name: 'Google',
        api: 'google-generative-ai',
        baseUrl: `${serverA.url}/v1beta`,
        apiKey: 'gem-secret',
        models: [{ id: 'gemini-2.5-pro', contextWindow: 1_000_000, maxTokens: 32_768, reasoning: true, thinking: 'medium', images: true }],
      },
      defaultModel: 'gemini-2.5-pro',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const convGem = randomUUID();
    await writeFile(join(root, 'dummy'), '');
    await reopened.conversations.create({ conversationId: convGem, cwd: root });
    await reopened.models.choose({ conversationId: convGem, modelId: 'gemini-2.5-pro' });
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convGem,
      requestId: randomUUID(),
      message: 'CALL_FIND',
      images: [{ mediaType: 'image/png', data: PIXEL_PNG }],
    }));
    const snapGem = await settled(reopened, convGem);
    assert.ok(snapGem.items.some(i => i.type === 'tool' && i.name === 'find' && i.status === 'done'));
    assert.ok(snapGem.items.some(i => i.type === 'message' && i.text.includes('Gemini 原生回复完成。')));
    assert.ok(JSON.stringify(googleBodies[0]).includes('inlineData'), 'Google receives image as inlineData');
    assert.ok(JSON.stringify(googleBodies[1]).includes('Z29vZ2xlLWNhbGwtc2lnLWE='), 'Google replays tool thoughtSignature on same backend');
    const composerGem = await reopened.models.composer({ conversationId: convGem });
    assert.equal(composerGem.context?.reportedTokens, 360);
    assert.equal(composerGem.context?.cacheRead, 120);

    // Google streaming 307 redirect is strictly blocked (`provider_failed`), never followed!
    redirectStreaming = true;
    const redirReq = randomUUID();
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convGem,
      requestId: redirReq,
      message: '触发 307 重定向拦截',
    }));
    const snapRedir = await settled(reopened, convGem);
    assert.equal(snapRedir.turns.find(t => t.requestId === redirReq)?.status, 'failed');
    redirectStreaming = false;

    // Google mid-stream cancellation ends cleanly in `cancelled` state.
    hangGoogleStream = true;
    const cancelReq = randomUUID();
    await reopened.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convGem,
      requestId: cancelReq,
      message: '测试流中途取消',
    }));
    await until(async () => JSON.stringify(await reopened.conversations.snapshot({ conversationId: convGem })).includes('Google 半截流…'));
    const cancelOutcome = await reopened.conversations.cancel({ conversationId: convGem, requestId: cancelReq });
    assert.deepEqual(cancelOutcome.outcome, { status: 'cancelled' });
    hangGoogleStream = false;
  } finally {
    await reopened.close();
    await serverA.close();
    await serverB.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Google discovery preserves saved capabilities omitted from model metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-google-sparse-'));
  let responseBody: Record<string, unknown> = {
    models: [
      {
        name: 'models/gemini-2.5-pro',
        outputTokenLimit: 512_000,
      },
      {
        name: 'models/gemini-2.5-flash',
      },
    ],
  };

  const fixture = await startHttpFixture((req, _body, res) => {
    if ((req.url ?? '').startsWith('/v1beta/models?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responseBody));
      return;
    }
    res.writeHead(404).end();
  });

  const core = await openCore(root);
  try {
    const baseUrl = `${fixture.url}/v1beta`;
    await core.models.save({
      gateway: {
        name: 'Google',
        api: 'google-generative-ai',
        baseUrl,
        apiKey: 'gem-key',
        models: [
          {
            id: 'gemini-2.5-pro',
            contextWindow: 2_000_000,
            maxTokens: 64_000,
            reasoning: true,
            thinking: 'high',
            thinkingLevels: ['low', 'high', 'max'],
            images: true,
          },
        ],
      },
      defaultModel: 'gemini-2.5-pro',
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    const synced = await core.models.sync({
      api: 'google-generative-ai',
      baseUrl: fixture.url,
      modelId: '',
    });
    const byId = new Map(synced.map(m => [m.id, m]));

    const pro = byId.get('gemini-2.5-pro');
    assert.ok(pro);
    assert.equal(pro.contextWindow, 2_000_000);
    assert.equal(pro.maxTokens, 512_000);
    assert.equal(pro.reasoning, true);
    assert.equal(pro.thinking, 'high');
    assert.deepEqual(pro.thinkingLevels, ['low', 'high', 'max']);
    assert.equal(pro.images, true);

    const flash = byId.get('gemini-2.5-flash');
    assert.ok(flash);
    const inferredFlash = inferModelCapabilities('gemini-2.5-flash');
    assert.equal(flash.contextWindow, inferredFlash.contextWindow);
    assert.equal(flash.maxTokens, inferredFlash.maxTokens);
    assert.equal(flash.reasoning, inferredFlash.reasoning);
    assert.equal(flash.images, inferredFlash.images);

    // Explicit thinking: false disables reasoning while preserving other saved fields.
    responseBody = {
      models: [
        {
          name: 'models/gemini-2.5-pro',
          thinking: false,
        },
      ],
    };
    const [disabled] = await core.models.sync({
      api: 'google-generative-ai',
      baseUrl,
      modelId: '',
    });
    assert.ok(disabled);
    assert.equal(disabled.id, 'gemini-2.5-pro');
    assert.equal(disabled.contextWindow, 2_000_000);
    assert.equal(disabled.maxTokens, 64_000);
    assert.equal(disabled.reasoning, false);
    assert.equal(disabled.thinking, undefined);
    assert.equal(disabled.thinkingLevels, undefined);
    assert.equal(disabled.images, true);
  } finally {
    await core.close();
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});
