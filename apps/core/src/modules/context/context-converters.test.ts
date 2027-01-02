import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeProviderPayload } from '../../runtime/internal-context.js';
import { buildGoogleRequestBody } from '../models/google-adapter.js';
import type { Message, Model, ToolResultMessage, TranscriptContext } from '@earendil-works/pi-ai';
import { convertMessages as convertGoogleMessages } from '@earendil-works/pi-ai/api/google-shared';
import { convertMessages as convertOpenAICompletionsMessages } from '@earendil-works/pi-ai/api/openai-completions';
import { shapeRequestMessages } from './policy.js';

import { userMsg, systemMsg, assistantToolCallMsg, toolResultMsg } from './test-support.js';

test('M9 R2 H3: actual Pi Google and OpenAI Completions converters produce zero adjacent user turns across text, image, parallel tool, and post-compaction requests', () => {
  const googleModel: Model<'google-generative-ai'> = {
    id: 'gemini-3-pro-preview',
    name: 'Gemini 3 Pro',
    api: 'google-generative-ai',
    provider: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
  const openaiModel: Model<'openai-completions'> = {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    reasoning: false,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };
  const openaiCompat = {
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: false,
    reasoningEffortMap: {},
    supportsUsageInStreaming: true,
    maxTokensField: 'max_completion_tokens' as const,
    requiresToolResultName: false,
    requiresAssistantAfterToolResult: false,
    requiresThinkingAsText: false,
    requiresNonNullAssistantContent: false,
    requiresReasoningContentOnAssistantMessages: false,
    thinkingFormat: 'openai' as const,
    openRouterRouting: {},
    vercelGatewayRouting: {},
    supportsStrictMode: false,
    supportsMidConvoToolAdditions: false,
    supportsPromptCacheKey: false,
  } as unknown as Parameters<typeof convertOpenAICompletionsMessages>[2];
  const wsInput = {
    compactionEntryId: 99,
    todos: [{ content: 'Finish provider serialization check', status: 'in_progress' as const }],
    tasks: [],
    processes: [],
    recentFiles: ['src/app.ts'],
    originalDelegation: null,
  };

  const assertNoAdjacentUsers = (roles: readonly string[], label: string) => {
    for (let i = 1; i < roles.length; i++) {
      assert.ok(
        !(roles[i - 1] === 'user' && roles[i] === 'user'),
        `${label}: found adjacent user -> user in roles [${roles.join(' -> ')}]`,
      );
    }
  };

  const asTranscript = (messages: readonly Message[]): TranscriptContext =>
    ({ messages: [...messages] }) as unknown as TranscriptContext;

  // (a) Google ordinary text tool result
  const googleTextShaped = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Inspect file'),
      assistantToolCallMsg([{ id: 'g1', name: 'read', arguments: { path: 'a.ts' } }]),
      toolResultMsg('g1', 'read', 'FILE_CONTENT_G1'),
    ],
    thresholds: null,
    workingState: wsInput,
    nowMs: 1_000,
  });
  const googleTextWire = convertGoogleMessages(googleModel, asTranscript(googleTextShaped.messages));
  const googleTextRoles = googleTextWire.map(c => c.role ?? '');
  assert.deepEqual(googleTextRoles, ['user', 'model', 'user']);
  assertNoAdjacentUsers(googleTextRoles, 'Google text tool result');
  assert.ok(JSON.stringify(googleTextWire).includes('FILE_CONTENT_G1'));
  assert.ok(JSON.stringify(googleTextWire).includes('working-state compaction-id=\\"99\\"'));

  // (b) OpenAI Completions image tool result (both text+image and image-only)
  const imageToolResult: ToolResultMessage = {
    role: 'toolResult',
    toolCallId: 'o_img1',
    toolName: 'connector_call',
    content: [
      { type: 'text', text: 'SCREENSHOT_CAPTION' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
    isError: false,
    timestamp: 100,
  };
  const openaiImageShaped = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Take screenshot'),
      assistantToolCallMsg([
        { id: 'o_img1', name: 'connector_call', arguments: { connector: 'ui', tool: 'shot' } },
      ]),
      imageToolResult,
    ],
    thresholds: null,
    workingState: wsInput,
    nowMs: 1_000,
  });
  const openaiImageWire = convertOpenAICompletionsMessages(
    openaiModel,
    asTranscript(openaiImageShaped.messages),
    openaiCompat,
  );
  const openaiImageRoles = openaiImageWire.map(m => m.role);
  assert.deepEqual(openaiImageRoles, ['system', 'user', 'assistant', 'tool', 'user']);
  assertNoAdjacentUsers(openaiImageRoles, 'OpenAI Completions image tool result');
  assert.ok(JSON.stringify(openaiImageWire).includes('SCREENSHOT_CAPTION'));
  assert.ok(JSON.stringify(openaiImageWire).includes('data:image/png;base64,iVBORw0KGgo='));
  assert.ok(JSON.stringify(openaiImageWire).includes('working-state compaction-id=\\"99\\"'));

  for (const steer of [false, true]) {
    const shaped = shapeRequestMessages({
      messages: [
        systemMsg('Sys'),
        userMsg('Take screenshot'),
        assistantToolCallMsg([{ id: 'o_img1', name: 'connector_call', arguments: {} }]),
        imageToolResult,
        ...(steer ? [userMsg('STEER_TEXT')] : []),
      ],
      thresholds: null,
      workingState: wsInput,
      nowMs: 1_000,
    });
    const transcript = asTranscript(shaped.messages);
    const gemini = { ...googleModel, id: 'gemini-2.5-pro' };
    const raw = convertGoogleMessages(gemini, transcript);
    const body = buildGoogleRequestBody(gemini, transcript);
    const wire = JSON.parse(JSON.stringify(body.contents)) as typeof raw;
    assert.deepEqual(
      wire.map(m => m.role),
      ['user', 'model', 'user'],
    );
    const parts = wire[2]!.parts!;
    assert.deepEqual(parts, JSON.parse(JSON.stringify(raw.slice(2).flatMap(m => m.parts))));
    assert.equal(parts.filter(p => p.functionResponse).length, 1);
    assert.equal(parts.filter(p => p.inlineData?.data === 'iVBORw0KGgo=').length, 1);
    assert.equal(parts.filter(p => p.text === 'STEER_TEXT').length, Number(steer));
    assert.match(JSON.stringify(parts), /SCREENSHOT_CAPTION/);
    assert.match(JSON.stringify(parts), /working-state/);

    if (steer) {
      const messages = convertOpenAICompletionsMessages(openaiModel, transcript, openaiCompat);
      const payload = composeProviderPayload('openai-completions', { messages }, shaped.messages);
      const sent = JSON.parse(JSON.stringify(payload)).messages as typeof messages;
      assert.deepEqual(
        sent.map(m => m.role),
        ['system', 'user', 'assistant', 'tool', 'user'],
      );
      assert.deepEqual(sent[3], JSON.parse(JSON.stringify(messages[3])));
      assert.match(JSON.stringify(sent[3]), /SCREENSHOT_CAPTION/);
      const tail = sent[4]!;
      assert.ok(tail.role === 'user' && Array.isArray(tail.content));
      assert.equal(
        tail.content.filter(p => p.type === 'image_url' && p.image_url.url.endsWith('iVBORw0KGgo=')).length,
        1,
      );
      assert.equal(tail.content.filter(p => p.type === 'text' && p.text === 'STEER_TEXT').length, 1);
      assert.match(JSON.stringify(tail), /working-state/);
    }
  }

  // (c) Parallel tool calls (Google + OpenAI with image)
  const parallelShaped = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Run two tools'),
      assistantToolCallMsg([
        { id: 'p1', name: 'read', arguments: { path: 'a.ts' } },
        { id: 'p2', name: 'connector_call', arguments: { connector: 'ui', tool: 'shot' } },
      ]),
      toolResultMsg('p1', 'read', 'PARALLEL_A'),
      {
        ...imageToolResult,
        toolCallId: 'p2',
      },
    ],
    thresholds: null,
    workingState: wsInput,
    nowMs: 1_000,
  });
  const googleParallelWire = convertGoogleMessages(googleModel, asTranscript(parallelShaped.messages));
  assertNoAdjacentUsers(
    googleParallelWire.map(c => c.role ?? ''),
    'Google parallel tool calls',
  );
  assert.equal(
    googleParallelWire.at(-1)?.parts?.filter(p => 'functionResponse' in p).length,
    2,
    'both Google functionResponses preserved in one user turn',
  );
  const openaiParallelWire = convertOpenAICompletionsMessages(
    openaiModel,
    asTranscript(parallelShaped.messages),
    openaiCompat,
  );
  assertNoAdjacentUsers(
    openaiParallelWire.map(m => m.role),
    'OpenAI parallel tool calls with image',
  );

  // (d) Post-compaction requests (compaction summary + kept user, and compaction + toolResult)
  const postCompactUserShaped = shapeRequestMessages({
    messages: [systemMsg('Sys'), userMsg('Compaction summary'), userMsg('Kept owner prompt')],
    thresholds: null,
    workingState: wsInput,
    hasCompactionHead: true,
    nowMs: 1_000,
  });
  assertNoAdjacentUsers(
    convertGoogleMessages(googleModel, asTranscript(postCompactUserShaped.messages)).map(c => c.role ?? ''),
    'Google post-compaction user',
  );
  assertNoAdjacentUsers(
    convertOpenAICompletionsMessages(
      openaiModel,
      asTranscript(postCompactUserShaped.messages),
      openaiCompat,
    ).map(m => m.role),
    'OpenAI post-compaction user',
  );

  // (e) Post-compaction prefix stability across consecutive turns/tool rounds (Anthropic messages[last] cache breakpoint):
  // anchoring pinned working-state at the compaction head keeps messages[0..k] byte-identical on turn k+1.
  const turn1Shaped = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Compaction summary'),
      assistantToolCallMsg([], 'Kept assistant reply'),
      userMsg('Turn 1 prompt'),
    ],
    thresholds: null,
    workingState: wsInput,
    hasCompactionHead: true,
    nowMs: 1_000,
  });
  assert.ok(turn1Shaped.workingStateText);
  const turn2Shaped = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Compaction summary'),
      assistantToolCallMsg([], 'Kept assistant reply'),
      userMsg('Turn 1 prompt'),
      assistantToolCallMsg([{ id: 't1', name: 'read', arguments: { path: 'src/app.ts' } }]),
      toolResultMsg('t1', 'read', 'FILE_DATA'),
    ],
    thresholds: null,
    pinnedWorkingState: { compactionEntryId: wsInput.compactionEntryId, text: turn1Shaped.workingStateText },
    hasCompactionHead: true,
    nowMs: 2_000,
  });
  assert.deepEqual(
    turn2Shaped.messages.slice(0, turn1Shaped.messages.length),
    turn1Shaped.messages,
    'post-compaction prefix must remain byte-for-byte identical across tool rounds',
  );
  assert.ok(
    !JSON.stringify(turn1Shaped.messages.at(-1)).includes('working-state'),
    'turn 1 trailing message remains clean so Anthropic cache_control matches on turn 2',
  );
});
