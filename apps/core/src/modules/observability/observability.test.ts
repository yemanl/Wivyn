import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantMessage, Message, SystemMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import type { ConversationId, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { z } from 'zod';
import {
  ContextInspectionSchema,
  ObservabilitySummarySchema,
  observability,
} from '@wivyn/protocol';
import {
  buildObservabilitySummary,
  estimateTextTokens,
  inspectEntries,
  selectActiveEntries,
  type ConversationCacheSummaryData,
} from './inspect.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const NATIVE_CONV_ID = 1 as ConversationId;
const OBSERVED_AT = '2026-11-24T23:30:00.000Z';

function makeEntry(
  id: number,
  kind: string,
  model?: readonly Message[],
  extra?: { head?: number },
): EntryRecord {
  return {
    id: id as EntryId,
    conversationId: NATIVE_CONV_ID,
    kind,
    ...(model ? { model } : {}),
    ...(extra?.head !== undefined ? { head: extra.head as EntryId } : {}),
  };
}

function userMsg(content: UserMessage['content'], timestamp = 1): UserMessage {
  return { role: 'user', content, timestamp };
}

function systemMsg(
  content: string,
  sections?: Record<string, string | null>,
  timestamp = 1,
): SystemMessage {
  return { role: 'system', content, ...(sections ? { sections } : {}), timestamp };
}

function assistantMsg(params: {
  model?: string;
  provider?: string;
  text?: string;
  thinking?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, string> }>;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  timestamp?: number;
}): AssistantMessage {
  const content: AssistantMessage['content'] = [];
  if (params.thinking) content.push({ type: 'thinking', thinking: params.thinking });
  if (params.text) content.push({ type: 'text', text: params.text });
  for (const call of params.toolCalls ?? []) {
    content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments });
  }
  const input = params.input ?? 0;
  const output = params.output ?? 0;
  const cacheRead = params.cacheRead ?? 0;
  const cacheWrite = params.cacheWrite ?? 0;
  const totalTokens = params.totalTokens ?? input + output + cacheRead + cacheWrite;
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: params.provider ?? 'anthropic',
    model: params.model ?? 'claude-sonnet-4-5',
    usage: {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: params.timestamp ?? 1,
  };
}

function toolResultMsg(toolCallId: string, toolName: string, text: string): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text }],
    isError: false,
    timestamp: 1,
  };
}

test('estimateTextTokens handles ASCII, CJK, mixed text, surrogate pairs, and empty strings', () => {
  assert.equal(estimateTextTokens(''), 0);
  assert.equal(estimateTextTokens('a'.repeat(400)), 100);
  assert.equal(estimateTextTokens('hello world!'), 3);
  // 150 CJK chars / 1.5 = 100 tokens; 6 CJK chars / 1.5 = 4 tokens
  assert.equal(estimateTextTokens('汉'.repeat(150)), 100);
  assert.equal(estimateTextTokens('你好世界测试'), 4);
  // Mixed: 15 CJK (10 tokens) + 40 ASCII (10 tokens) = 20 tokens
  assert.equal(estimateTextTokens('中'.repeat(15) + 'a'.repeat(40)), 20);
  // Astral CJK Extension B (3 chars -> 3 / 1.5 = 2 tokens)
  assert.equal(estimateTextTokens('𠮷𠮷𠮷'), 2);
});

test('context breakdown categorizes active entries after compaction and separates builtin vs MCP tools', () => {
  const entries: EntryRecord[] = [
    // Pre-compaction history (should be excluded from active breakdown)
    makeEntry(1, 'pi.user', [userMsg('old compacted message '.repeat(200))]),
    makeEntry(2, 'pi.tool-result', [toolResultMsg('old-1', 'bash', 'old giant output '.repeat(500))]),
    // Compaction entry keeping entries >= 4
    makeEntry(3, 'pi.compaction', [userMsg('Summary of earlier conversation.')], { head: 4 }),
    // Active entries
    makeEntry(4, 'pi.system', [systemMsg('Base system prompt.', { soul: 'Be direct and helpful.' })]),
    makeEntry(5, 'pi.user', [userMsg('请帮我排查这个缓存问题')]),
    makeEntry(6, 'pi.assistant', [
      assistantMsg({
        thinking: 'Checking prompt cache usage and tool results carefully.',
        text: '好的，我先看一下配置和日志。',
        toolCalls: [{ id: 'c1', name: 'read', arguments: { path: 'apps/core/src/index.ts' } }],
        input: 500,
        output: 120,
        cacheRead: 2_000,
        cacheWrite: 300,
      }),
    ]),
    makeEntry(7, 'pi.tool-result', [toolResultMsg('c1', 'read', 'export const ok = true;\n'.repeat(20))]),
  ];

  const tools = [
    { name: 'read', description: 'Read a file', parameters: { type: 'object' } },
    { name: 'bash', description: 'Run a shell command', parameters: { type: 'object' } },
    { name: 'tool_search', description: 'Search built-in deferred tools', parameters: { type: 'object' } },
    { name: 'connector_status', description: 'Inspect connector health', parameters: { type: 'object' } },
    { name: 'connector_discover', description: 'Discover connector tools', parameters: { type: 'object' } },
    { name: 'connector_call', description: 'Invoke connector tool', parameters: { type: 'object' } },
  ];

  const active = selectActiveEntries(entries);
  assert.deepEqual(
    active.map(e => Number(e.id)),
    [3, 4, 5, 6, 7],
  );

  const { inspection } = inspectEntries({
    conversationId: CONV_ID,
    entries,
    tools,
    connectorToolsCount: 42,
    contextWindow: 200_000,
    observedAt: OBSERVED_AT,
  });

  const parsed = ContextInspectionSchema.parse(inspection);
  assert.equal(parsed.activeEntryCount, 5);
  assert.equal(parsed.totalEntryCount, 7);
  assert.equal(parsed.compactionCount, 1);
  assert.equal(parsed.breakdown.builtinToolsCount, 6);
  assert.equal(parsed.breakdown.mcpToolsCount, 42);
  assert.ok(parsed.breakdown.toolSchemasTokens > 0);
  assert.ok(parsed.breakdown.systemAndTools > parsed.breakdown.toolSchemasTokens);
  assert.ok(parsed.breakdown.userMessages > 0);
  assert.ok(parsed.breakdown.assistantText > 0);
  assert.ok(parsed.breakdown.assistantReasoning > 0);
  assert.ok(parsed.breakdown.toolCalls > 0);
  assert.ok(parsed.breakdown.toolResults > 0);

  const categorySum =
    parsed.breakdown.systemAndTools +
    parsed.breakdown.userMessages +
    parsed.breakdown.assistantText +
    parsed.breakdown.assistantReasoning +
    parsed.breakdown.toolCalls +
    parsed.breakdown.toolResults;
  assert.equal(parsed.breakdown.totalEstimatedTokens, categorySum);
  // Pre-compaction bash output must not appear in active topToolOutputs
  assert.equal(parsed.topToolOutputs.length, 1);
  assert.equal(parsed.topToolOutputs[0]?.toolName, 'read');
});

test('topToolOutputs returns top 5 largest active tool results sorted descending with <=120 char preview', () => {
  const sizes = [80, 900, 320, 1_500, 40, 2_400, 600];
  const entries: EntryRecord[] = sizes.map((len, index) =>
    makeEntry(index + 1, 'pi.tool-result', [
      toolResultMsg(`call-${index}`, `tool_${index}`, `line1\n  line2  ${'x'.repeat(len)}`),
    ]),
  );

  const { inspection } = inspectEntries({
    conversationId: CONV_ID,
    entries,
    contextWindow: null,
    observedAt: OBSERVED_AT,
  });

  const parsed = ContextInspectionSchema.parse(inspection);
  assert.equal(parsed.topToolOutputs.length, 5);
  assert.deepEqual(
    parsed.topToolOutputs.map(item => item.toolName),
    ['tool_5', 'tool_3', 'tool_1', 'tool_6', 'tool_2'],
  );
  for (let i = 1; i < parsed.topToolOutputs.length; i++) {
    assert.ok(parsed.topToolOutputs[i - 1]!.estimatedTokens >= parsed.topToolOutputs[i]!.estimatedTokens);
  }
  for (const item of parsed.topToolOutputs) {
    assert.ok(item.preview.length <= 120);
    assert.ok(!item.preview.includes('\n'));
    assert.ok(item.preview.endsWith('...'));
  }
});

test('prompt cache hit rate math and 40-turn window', () => {
  const entries: EntryRecord[] = [];
  for (let i = 1; i <= 45; i++) {
    entries.push(
      makeEntry(i, 'pi.assistant', [
        assistantMsg({
          model: 'claude-sonnet-4-5',
          input: 100,
          output: 50,
          cacheRead: i === 1 ? 0 : 800,
          cacheWrite: i === 1 ? 900 : 100,
        }),
      ]),
    );
  }

  const { inspection } = inspectEntries({
    conversationId: CONV_ID,
    entries,
    contextWindow: 100_000,
    observedAt: OBSERVED_AT,
  });

  const parsed = ContextInspectionSchema.parse(inspection);
  assert.equal(parsed.totalTurns, 45);
  assert.equal(parsed.turns.length, 40);
  assert.equal(parsed.turns[0]?.turnIndex, 6);
  assert.equal(parsed.turns[39]?.turnIndex, 45);
  // Turn 6..45: cacheRead=800, input=100, cacheWrite=100 => 800 / 1000 = 0.8
  assert.equal(parsed.turns[0]?.hitRate, 0.8);
  assert.equal(parsed.totalInputTokens, 4_500);
  assert.equal(parsed.totalOutputTokens, 2_250);
  assert.equal(parsed.totalCacheReadTokens, 44 * 800);
  assert.equal(parsed.totalCacheWriteTokens, 900 + 44 * 100);

  const expectedOverall = (44 * 800) / (4_500 + 44 * 800 + 900 + 44 * 100);
  assert.ok(Math.abs(parsed.overallCacheHitRate - expectedOverall) < 1e-12);
  assert.equal(parsed.latestContextTokens, 1_050);
  assert.equal(parsed.occupancyRatio, 1_050 / 100_000);
  assert.ok(parsed.diagnostics.some(d => d.level === 'info' && d.code === 'healthy_prompt_cache'));
});

test('detects cold_start, model_switch, compaction, and prefix_drift cache breaks', () => {
  const entries: EntryRecord[] = [
    // Turn 1: cold start
    makeEntry(1, 'pi.assistant', [
      assistantMsg({ model: 'claude-sonnet-4-5', input: 200, output: 100, cacheRead: 0, cacheWrite: 5_000 }),
    ]),
    // Turn 2: warm hit
    makeEntry(2, 'pi.assistant', [
      assistantMsg({ model: 'claude-sonnet-4-5', input: 150, output: 80, cacheRead: 5_000, cacheWrite: 200 }),
    ]),
    // Turn 3: model switch -> cache break
    makeEntry(3, 'pi.assistant', [
      assistantMsg({ model: 'gpt-5', provider: 'openai', input: 5_400, output: 90, cacheRead: 0, cacheWrite: 0 }),
    ]),
    // Turn 4: warm hit on new model
    makeEntry(4, 'pi.assistant', [
      assistantMsg({ model: 'gpt-5', provider: 'openai', input: 300, output: 100, cacheRead: 5_200, cacheWrite: 200 }),
    ]),
    // Compaction between Turn 4 and Turn 5
    makeEntry(5, 'pi.compaction', [userMsg('Compacted summary.')], { head: 5 }),
    // Turn 5: compaction cache break
    makeEntry(6, 'pi.assistant', [
      assistantMsg({ model: 'gpt-5', provider: 'openai', input: 250, output: 70, cacheRead: 0, cacheWrite: 1_800 }),
    ]),
    // Turn 6: warm hit after compaction
    makeEntry(7, 'pi.assistant', [
      assistantMsg({ model: 'gpt-5', provider: 'openai', input: 100, output: 60, cacheRead: 1_800, cacheWrite: 150 }),
    ]),
    // Turn 7: unexpected prefix drift (same model, no compaction, cache collapses)
    makeEntry(8, 'pi.assistant', [
      assistantMsg({ model: 'gpt-5', provider: 'openai', input: 200, output: 50, cacheRead: 100, cacheWrite: 2_100 }),
    ]),
  ];

  const { inspection, cacheBreakCount } = inspectEntries({
    conversationId: CONV_ID,
    entries,
    contextWindow: 128_000,
    observedAt: OBSERVED_AT,
  });

  const parsed = ContextInspectionSchema.parse(inspection);
  assert.equal(parsed.compactionCount, 1);
  assert.equal(cacheBreakCount, 3);

  assert.equal(parsed.turns[0]?.cacheBroke, false);
  assert.equal(parsed.turns[0]?.breakReason, 'cold_start');

  assert.equal(parsed.turns[1]?.cacheBroke, false);
  assert.equal(parsed.turns[1]?.breakReason, null);

  assert.equal(parsed.turns[2]?.cacheBroke, true);
  assert.equal(parsed.turns[2]?.breakReason, 'model_switch');

  assert.equal(parsed.turns[3]?.cacheBroke, false);
  assert.equal(parsed.turns[3]?.breakReason, null);

  assert.equal(parsed.turns[4]?.cacheBroke, true);
  assert.equal(parsed.turns[4]?.breakReason, 'compaction');

  assert.equal(parsed.turns[5]?.cacheBroke, false);
  assert.equal(parsed.turns[5]?.breakReason, null);

  assert.equal(parsed.turns[6]?.cacheBroke, true);
  assert.equal(parsed.turns[6]?.breakReason, 'prefix_drift');
});

test('emits actionable diagnostic warnings for high occupancy, low cache hit, model switch, and large tool results', () => {
  const entries: EntryRecord[] = [
    makeEntry(1, 'pi.user', [userMsg('Inspect the huge build log')]),
    makeEntry(2, 'pi.assistant', [
      assistantMsg({
        model: 'claude-sonnet-4-5',
        input: 40_000,
        output: 500,
        cacheRead: 0,
        cacheWrite: 10_000,
        totalTokens: 50_500,
      }),
    ]),
    makeEntry(3, 'pi.tool-result', [toolResultMsg('t1', 'bash', 'ERROR log line '.repeat(400))]),
    makeEntry(4, 'pi.assistant', [
      assistantMsg({
        model: 'gpt-5',
        provider: 'openai',
        input: 65_000,
        output: 600,
        cacheRead: 2_000,
        cacheWrite: 0,
        totalTokens: 67_600,
      }),
    ]),
    makeEntry(5, 'pi.assistant', [
      assistantMsg({
        model: 'gpt-5',
        provider: 'openai',
        input: 75_000,
        output: 1_000,
        cacheRead: 5_000,
        cacheWrite: 0,
        totalTokens: 81_000,
      }),
    ]),
  ];

  const { inspection } = inspectEntries({
    conversationId: CONV_ID,
    entries,
    contextWindow: 100_000,
    observedAt: OBSERVED_AT,
  });

  const parsed = ContextInspectionSchema.parse(inspection);
  assert.equal(parsed.occupancyRatio, 0.81);
  assert.ok(parsed.overallCacheHitRate < 0.4);

  const warnCodes = new Set(parsed.diagnostics.filter(d => d.level === 'warn').map(d => d.code));
  assert.ok(warnCodes.has('high_context_occupancy'), 'expected high_context_occupancy warning');
  assert.ok(warnCodes.has('low_cache_hit_rate'), 'expected low_cache_hit_rate warning');
  assert.ok(warnCodes.has('model_switch_cache_break'), 'expected model_switch_cache_break warning');
  assert.ok(warnCodes.has('large_tool_results'), 'expected large_tool_results warning');
});

test('summary aggregation and protocol contract validate cleanly and emit Swift-compatible JSON schemas', () => {
  assert.equal(observability.name, 'observability');
  assert.deepEqual(Object.keys(observability.methods).sort(), ['inspect', 'summary']);
  assert.deepEqual(Object.keys(observability.events), []);

  const items: ConversationCacheSummaryData[] = [
    {
      conversationId: CONV_ID,
      title: 'Thread A',
      updatedAt: OBSERVED_AT,
      turnCount: 4,
      totalInputTokens: 1_000,
      totalOutputTokens: 400,
      totalCacheReadTokens: 8_000,
      totalCacheWriteTokens: 1_000,
      overallCacheHitRate: 0.8,
      latestContextTokens: 10_000,
      contextWindow: 200_000,
      occupancyRatio: 0.05,
      compactionCount: 1,
      cacheBreakCount: 1,
      warningCount: 0,
    },
    {
      conversationId: '22222222-2222-4222-8222-222222222222',
      title: 'Thread B',
      updatedAt: '2026-11-24T22:00:00.000Z',
      turnCount: 2,
      totalInputTokens: 2_000,
      totalOutputTokens: 300,
      totalCacheReadTokens: 2_000,
      totalCacheWriteTokens: 1_000,
      overallCacheHitRate: 0.4,
      latestContextTokens: 5_000,
      contextWindow: null,
      occupancyRatio: null,
      compactionCount: 0,
      cacheBreakCount: 0,
      warningCount: 1,
    },
  ];

  const summary = ObservabilitySummarySchema.parse(buildObservabilitySummary(OBSERVED_AT, items));
  assert.equal(summary.conversationCount, 2);
  assert.equal(summary.totalTurns, 6);
  assert.equal(summary.totalInputTokens, 3_000);
  assert.equal(summary.totalOutputTokens, 700);
  assert.equal(summary.totalCacheReadTokens, 10_000);
  assert.equal(summary.totalCacheWriteTokens, 2_000);
  assert.equal(summary.totalCompactions, 1);
  assert.equal(summary.totalCacheBreaks, 1);
  // 10000 / (3000 + 10000 + 2000) = 10000 / 15000 = 2/3
  assert.ok(Math.abs(summary.overallCacheHitRate - 10_000 / 15_000) < 1e-12);

  // Verify protocol schemas convert cleanly to JSON Schema (as required by packages/protocol/src/swift.ts)
  for (const method of Object.values(observability.methods)) {
    assert.ok(z.toJSONSchema(method.input, { unrepresentable: 'any', io: 'output' }));
    assert.ok(z.toJSONSchema(method.output, { unrepresentable: 'any', io: 'output' }));
  }
});

test('inspectEntries includes M9 contextEngineering metrics and diagnostics', () => {
  const { inspection } = inspectEntries({
    conversationId: CONV_ID,
    entries: [makeEntry(1, 'pi.user', [userMsg('Hi')])],
    contextWindow: 100_000,
    observedAt: OBSERVED_AT,
    contextEngineering: {
      clearedToolResults: 3,
      spillFilesCount: 2,
      workingStateReminderCount: 1,
      hasWorkingStateReminder: true,
      effectiveTokens: 72_000,
      occupancyPercent: 72,
      blockingThreshold: 100_000,
    },
  });
  const parsed = ContextInspectionSchema.parse(inspection);
  assert.deepEqual(parsed.contextEngineering, {
    clearedToolResults: 3,
    spillFilesCount: 2,
    workingStateReminderCount: 1,
    hasWorkingStateReminder: true,
    effectiveTokens: 72_000,
    occupancyPercent: 72,
    blockingThreshold: 100_000,
  });
  const codes = new Set(parsed.diagnostics.map(d => d.code));
  assert.ok(codes.has('tool_results_cleared'));
  assert.ok(codes.has('tool_output_spilled'));
});
