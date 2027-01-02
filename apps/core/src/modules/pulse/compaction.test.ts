import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Conversation, Harness, HookApi } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, streamed, settled } from '../../testing/core.js';
import { estimateOccupancyTextTokens } from '../../runtime/tokens.js';
import {
  cleanTranscript,
  COMPACTION_TIMEOUT_MS,
  computeCompactionBudgetTokens,
  mindCompaction,
  splitCompactionTranscript,
} from './compaction.js';
import { promptConstants } from './prompts.js';

for (const mode of ['success', 'failure', 'timeout', 'length'] as const)
  test(`compaction ${mode} returns a sanitized summary and never delegates to the built-in summarizer`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-compact-safe-'));
    let now = 1000;
    let harness!: Harness, resolve!: (id: string) => Promise<Conversation>;
    const sources: string[] = [];
    let builtin = 0;
    const gatewayServer = await gateway((body, response) => {
      const text = JSON.stringify(body.messages);
      if (text.includes('context summarization assistant')) builtin++;
      if (text.includes('Summarize a conversation so work can continue')) {
        sources.push(text);
        if (mode === 'length') {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.end(
            chunk({ role: 'assistant', content: 'Partial checkpoint' }) +
              chunk({}, 'length') +
              'data: [DONE]\n\n',
          );
          return;
        }
        if (mode === 'failure') {
          response.writeHead(500);
          response.end('{}');
          return;
        }
        if (mode === 'timeout') {
          now += COMPACTION_TIMEOUT_MS;
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(streamed('OWN_CLEAN_SUMMARY'));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Noted.'));
    });
    const core = await openCore(root, {
      now: () => now,
      extra: [
        defineModule(ctx => ({
          name: 'fixture-compaction',
          contributes: {
            'conversations.input': async ({ message }) =>
              message.startsWith('FIRST')
                ? [{ type: 'text', text: '<inner><m id="synthetic">PRIVATE_INJECTED_BODY</m></inner>' }]
                : [],
          },
          start() {
            harness = ctx.harness();
            resolve = id => ctx.use('conversations').resolve(id);
          },
        })),
      ],
    });
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      await core.models.save({
        gateway: {
          name: 'Fixture',
          baseUrl: `http://127.0.0.1:${gatewayServer.port}/v1`,
          apiKey: 'synthetic',
          models: [{ id: 'small', contextWindow: 8192, maxTokens: 1024, reasoning: false, images: false }],
        },
        defaultModel: 'small',
        compaction: { enabled: false, thresholdPercent: 85 },
      });
      const id = await core.root();
      for (const tag of ['FIRST', 'SECOND', 'THIRD']) {
        await core.conversations.submit({
          schemaVersion: 1,
          conversationId: id,
          requestId: randomUUID(),
          message: `${tag} ${'context '.repeat(480)}`,
        });
        await settled(core, id);
      }
      const native = await resolve(id);
      const task = await native.compact(undefined, context);
      const { outcome } = (await harness.waitForTask(task, context)).state as {
        outcome: { status: string; result?: { submissionId?: string } };
      };
      assert.equal(outcome.status, 'completed');
      if (outcome.result?.submissionId)
        await (await harness.submission(outcome.result.submissionId as never, context))!.wait(context);
      assert.equal(sources.length, mode === 'failure' ? 2 : 1);
      assert.equal(builtin, 0);
      assert.doesNotMatch(sources[0]!, /PRIVATE_INJECTED_BODY|<inner>/);
      const view = await native.context(context);
      const summary = view.messages.map(m => JSON.stringify(m)).find(m => m.includes('<summary>'))!;
      assert.ok(summary);
      assert.doesNotMatch(summary, /PRIVATE_INJECTED_BODY|<inner>/);
      if (mode === 'success') assert.match(summary, /OWN_CLEAN_SUMMARY/);
      else assert.match(summary, /Checkpoint produced without a model/);
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM events WHERE kind='compaction_degraded'").get()!.n,
        mode === 'success' ? 0 : 1,
      );
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: id,
        requestId: randomUUID(),
        message: 'Continue after the checkpoint.',
      });
      assert.equal((await settled(core, id)).turns.at(-1)!.status, 'answered');
    } finally {
      await core.close();
      db.close();
      await gatewayServer.close();
      await rm(root, { recursive: true, force: true });
    }
  });

test('a persisted summary survives a restart before placement and bypasses a second model call', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-summary-replay-'));
  let ctx!: ModuleContext;
  let calls = 0;
  const model = await gateway((_body, response) => {
    calls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('PERSISTED_CHECKPOINT'));
  });
  const extra = [
    defineModule(context => {
      ctx = context;
      return { name: 'fixture-summary' };
    }),
  ];
  let core = await openCore(root, { env: model.env(), extra });
  let db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const compaction = {
    reason: 'manual' as const,
    entries: [],
    messages: [
      { role: 'user' as const, content: 'Visible owner text. <inner>PRIVATE</inner>', timestamp: 1000 },
    ],
    firstKept: 10 as never,
  };
  const memo = new Map<string, unknown>();
  const api = {
    taskId: 'synthetic-task',
    conversationId: 1,
    memo: async (name: string, valueOrContext: unknown, _context?: unknown) => {
      if (_context) memo.set(name, valueOrContext);
      return memo.get(name);
    },
  } as unknown as HookApi;
  try {
    const first = await mindCompaction(db, ctx).beforeCompact(compaction, api, context);
    assert.deepEqual(first, { kind: 'summary', summary: 'PERSISTED_CHECKPOINT' });
    assert.ok(memo.has('pulse.summary'));
    await core.close();
    db.close();
    core = await openCore(root, { env: model.env(), extra });
    db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    memo.clear();
    const repeated = await mindCompaction(db, ctx).beforeCompact(compaction, api, context);
    assert.deepEqual(repeated, first);
    assert.equal(calls, 1);
    assert.doesNotMatch(cleanTranscript(compaction.messages), /PRIVATE/);
    memo.clear();
    const controller = new AbortController();
    controller.abort();
    const aborted = await mindCompaction(db, ctx).beforeCompact(
      { ...compaction, firstKept: 11 as never },
      api,
      { ...context, abortSignal: controller.signal },
    );
    assert.ok(aborted && 'summary' in aborted);
    assert.match(aborted.summary, /Checkpoint produced without a model/);
    assert.equal(calls, 1);
  } finally {
    await core.close();
    db.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('large checkpoints split, retry once, sanitize every stage and merge the previous checkpoint', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE summaries(cache_key TEXT PRIMARY KEY,summary TEXT,degraded INTEGER,created_at INTEGER);CREATE TABLE events(id TEXT PRIMARY KEY,kind TEXT,detail TEXT,at INTEGER)',
  );
  const inputs: string[] = [];
  let attempts = 0;
  const ctx = {
    now: () => 1000,
    use: () => ({
      completionLimits: () => ({ contextWindow: 8192, maxTokens: 1024 }),
      complete: async (request: { input: string }) => {
        attempts++;
        if (attempts === 1) throw new Error('transient');
        assert.doesNotMatch(request.input, /PRIVATE|<inner>/);
        inputs.push(request.input);
        return 'Retain /synthetic/app.ts; unresolved E_SYNTH; next run checks. <inner>PRIVATE_OUTPUT</inner>';
      },
    }),
  } as unknown as ModuleContext;
  const api = {
    taskId: 'segment-task',
    conversationId: 1,
    memo: async () => undefined,
  } as unknown as HookApi;
  try {
    const result = await mindCompaction(db, ctx).beforeCompact(
      {
        reason: 'manual',
        entries: [],
        firstKept: 10 as never,
        messages: [
          {
            role: 'user',
            content:
              'Previous checkpoint: /synthetic/app.ts E_SYNTH next run checks. ' +
              'Work '.repeat(15000) +
              '<inner>PRIVATE_OWNER</inner>',
            timestamp: 1000,
          },
          {
            role: 'toolResult',
            toolCallId: 'tool',
            toolName: 'bash',
            content: [
              {
                type: 'text',
                text: 'Visible output. ' + 'tool '.repeat(10000) + '<inner>PRIVATE_TOOL</inner>',
              },
            ],
            isError: false,
            timestamp: 1000,
          },
        ],
      },
      api,
      context,
    );
    assert.ok(result && 'summary' in result);
    assert.doesNotMatch(result.summary, /PRIVATE|<inner>/);
    assert.ok(inputs.length > 2);
    assert.equal(attempts, inputs.length + 1);
    assert.match(inputs[0]!, /Previous checkpoint/);
    const maxInputTokens = computeCompactionBudgetTokens(
      { contextWindow: 8192, maxTokens: 1024 },
      promptConstants.compaction!,
    );
    assert.ok(inputs.every(input => estimateOccupancyTextTokens(input) <= maxInputTokens));
    assert.ok(inputs.some(input => input.includes('Tool output truncated')));
    assert.equal(db.prepare('SELECT degraded FROM summaries').get()!.degraded, 0);
  } finally {
    db.close();
  }
});

test('compaction budget uses token estimates (not raw UTF-8 bytes) and preserves surrogate pairs when splitting', () => {
  const budget = computeCompactionBudgetTokens(
    { contextWindow: 32_768, maxTokens: 4_096 },
    promptConstants.compaction!,
  );
  // Output reserve = 4,096; system prompt < 1,000 tokens; safety margin = 1,024 -> > 26,000 token budget.
  assert.ok(budget > 25_000, `expected >25k token budget, got ${budget}`);

  // 40 KB ASCII (~11.4k tokens) fits in 1 chunk under a 32k token window (previously split into multiple chunks).
  const asciiTranscript = 'The quick brown fox jumps over the lazy dog.\n'.repeat(900);
  assert.ok(Buffer.byteLength(asciiTranscript, 'utf8') > 38_000);
  const asciiChunks = splitCompactionTranscript(asciiTranscript, '', budget);
  assert.equal(asciiChunks.length, 1);

  // 15 KB CJK (~5k Chinese chars / ~3.4k tokens) fits in 1 chunk under a 32k token window.
  const cjkTranscript = '今天完成了核心模块的性能分析与缓存优化。'.repeat(250);
  assert.ok(Buffer.byteLength(cjkTranscript, 'utf8') > 13_000);
  const cjkChunks = splitCompactionTranscript(cjkTranscript, '', budget);
  assert.equal(cjkChunks.length, 1);

  // Splitting text with supplementary-plane emoji never produces lone UTF-16 surrogates.
  const emojiText = '🚀✨'.repeat(500);
  const emojiChunks = splitCompactionTranscript(emojiText, '', 256);
  assert.ok(emojiChunks.length > 1);
  assert.equal(emojiChunks.join(''), emojiText);
  const hasLoneSurrogate = (s: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
  for (const part of emojiChunks) {
    assert.equal(hasLoneSurrogate(part), false, 'chunk must not split surrogate pairs');
  }
});
