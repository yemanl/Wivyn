import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TranscriptItem } from '@wivyn/protocol';
import { BUILT_IN_MODULE_NAMES, builtInModules } from '../modules/index.js';
import { environmentSource } from '../modules/models/configuration.js';
import type { ModuleContext } from '../runtime/module.js';
import {
  collectTaskMetrics,
  isMeteredRequest,
  parseEvalModelEnv,
  usageOf,
  validateOffModules,
} from './eval.js';

test('BUILT_IN_MODULE_NAMES matches builtInModules() in exact install order and validateOffModules enforces valid names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-eval-modules-'));
  try {
    const fakeCtx = {
      home: root,
      directory: join(root, 'mod'),
      harness: () => {
        throw new Error('unused');
      },
      use: () => {
        throw new Error('unused');
      },
      has: () => false,
      emit: () => {},
      tool: () => undefined,
      tools: () => [],
      contributions: () => [],
    } as unknown as ModuleContext;
    const names = await Promise.all(
      builtInModules({ env: {} }).map(async factory => {
        const mod = await factory(fakeCtx);
        await mod.stop?.();
        return mod.name;
      }),
    );
    assert.deepEqual(names, [...BUILT_IN_MODULE_NAMES]);

    assert.deepEqual(validateOffModules(undefined), ['title']);
    assert.deepEqual(validateOffModules('memory,task'), ['title', 'memory', 'task']);
    assert.throws(
      () => validateOffModules('unknown-one,unknown-two'),
      /Unknown module\(s\).*unknown-one, unknown-two/,
    );
    assert.throws(
      () => validateOffModules('conversations'),
      /Cannot disable required eval module\(s\).*conversations/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('environmentSource and parseEvalModelEnv support WIVYN_MODEL_API across all four protocols', () => {
  for (const api of [
    'openai-completions',
    'openai-responses',
    'anthropic-messages',
    'google-generative-ai',
  ] as const) {
    const env = {
      WIVYN_MODEL_ENABLED: '1',
      WIVYN_MODEL_BASE_URL: 'https://example.com/api',
      WIVYN_MODEL_ID: 'model-x',
      WIVYN_MODEL_API: api,
      WIVYN_MODEL_API_KEY: 'test-key',
    };
    const src = environmentSource(env);
    assert.notEqual(src, 'not_configured');
    assert.notEqual(src, 'misconfigured');
    if (typeof src !== 'string') {
      assert.equal(src.gateway.api, api);
    }
    const parsed = parseEvalModelEnv(env);
    assert.equal(parsed.api, api);
  }

  assert.equal(
    environmentSource({
      WIVYN_MODEL_ENABLED: '1',
      WIVYN_MODEL_BASE_URL: 'https://example.com/api',
      WIVYN_MODEL_ID: 'model-x',
      WIVYN_MODEL_API: 'unknown-api',
      WIVYN_MODEL_API_KEY: 'test-key',
    }),
    'misconfigured',
  );
  assert.throws(
    () =>
      parseEvalModelEnv(
        { WIVYN_MODEL_BASE_URL: 'https://example.com', WIVYN_MODEL_ID: 'm', WIVYN_MODEL_API_KEY: 'k' },
        'bad-api',
      ),
    /Invalid model protocol/,
  );
  assert.throws(
    () =>
      parseEvalModelEnv({
        WIVYN_MODEL_ENABLED: '0',
        WIVYN_MODEL_BASE_URL: 'https://example.com',
        WIVYN_MODEL_ID: 'm',
        WIVYN_MODEL_API_KEY: 'k',
      }),
    /WIVYN_MODEL_ENABLED is 0/,
  );
});

test('isMeteredRequest and usageOf handle all four provider protocols', () => {
  assert.equal(isMeteredRequest('POST', '/v1/chat/completions', 'openai-completions'), true);
  assert.equal(isMeteredRequest('POST', '/v1/responses', 'openai-responses'), true);
  assert.equal(isMeteredRequest('POST', '/v1/messages', 'anthropic-messages'), true);
  assert.equal(
    isMeteredRequest(
      'POST',
      '/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
      'google-generative-ai',
    ),
    true,
  );
  assert.equal(isMeteredRequest('GET', '/v1/models', 'openai-completions'), false);

  assert.deepEqual(
    usageOf(
      'data: {"choices":[]}\n\ndata: {"usage":{"prompt_tokens":120,"completion_tokens":34}}\n\ndata: [DONE]\n\n',
      'openai-completions',
    ),
    { inputTokens: 120, outputTokens: 34 },
  );
  assert.deepEqual(
    usageOf(
      'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":250,"output_tokens":40}}}\n\n',
      'openai-responses',
    ),
    { inputTokens: 250, outputTokens: 40 },
  );
  assert.deepEqual(
    usageOf(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":50,"cache_read_input_tokens":400,"output_tokens":1}}}\n\n' +
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":30}}\n\n',
      'anthropic-messages',
    ),
    { inputTokens: 550, outputTokens: 30 },
  );
  assert.deepEqual(
    usageOf(
      'data: {"usageMetadata":{"promptTokenCount":300,"candidatesTokenCount":20,"thoughtsTokenCount":10}}\n\n',
      'google-generative-ai',
    ),
    { inputTokens: 300, outputTokens: 30 },
  );
});

test('collectTaskMetrics counts child subagent tool calls via SpawnAgentDetailsSchema', async () => {
  const childId = '11111111-1111-4111-8111-111111111111';
  const agentId = '22222222-2222-4222-8222-222222222222';
  const rootItems: TranscriptItem[] = [
    {
      seq: 1,
      requestId: 'req-1',
      live: false,
      type: 'tool',
      callId: 'c1',
      name: 'read',
      arguments: {},
      status: 'done',
      output: '',
      truncated: false,
      details: null,
      contentType: 'file',
    },
    {
      seq: 2,
      requestId: 'req-1',
      live: false,
      type: 'tool',
      callId: 'c2',
      name: 'spawn_agent',
      arguments: { task_name: 'inspector', message: 'Inspect' },
      status: 'done',
      output: JSON.stringify({ task_name: 'inspector', agent_path: '/root/inspector' }),
      truncated: false,
      details: {
        agent_id: agentId,
        task_name: 'inspector',
        agent_path: '/root/inspector',
        conversationId: childId,
        mode: 'shared',
        fork_turns: 'all',
      },
      contentType: 'json',
    },
  ];
  const childItems: TranscriptItem[] = [
    {
      seq: 1,
      requestId: 'req-c1',
      live: false,
      type: 'tool',
      callId: 'sc1',
      name: 'find',
      arguments: {},
      status: 'done',
      output: '',
      truncated: false,
      details: null,
      contentType: 'search',
    },
    {
      seq: 2,
      requestId: 'req-c1',
      live: false,
      type: 'tool',
      callId: 'sc2',
      name: 'read',
      arguments: {},
      status: 'done',
      output: '',
      truncated: false,
      details: null,
      contentType: 'file',
    },
  ];
  const metrics = await collectTaskMetrics(rootItems, async id => {
    assert.equal(id, childId);
    return childItems;
  });
  assert.deepEqual(metrics, { taskCalls: 1, subagentToolCalls: 2 });
});
