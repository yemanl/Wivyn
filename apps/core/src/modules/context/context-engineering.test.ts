import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage, Message, SystemMessage, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import type { Conversation, ConversationId, EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import { extractFileOps, extractRecentFilePaths, formatFileOperations } from '../../runtime/context-files.js';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { estimateTextTokens } from '../../runtime/tokens.js';
import {
  countSpillFiles,
  extractSpillPathFromText,
  spillAndTruncate,
  truncateHeadTail,
} from '../../runtime/tool-output.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { allItems } from '../../testing/harness/support.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import { renderConnectorCatalogSection } from '../mcp/tools.js';
import { attachCompactionFileOps } from '../pulse/compaction.js';
import { clearEligibleToolResults } from './clearing.js';
import {
  computeContextThresholds,
  evaluateBudgetBand,
  renderContextBudgetNote,
  resolveEffectiveCompactionPolicy,
  shapeRequestMessages,
} from './policy.js';
import {
  INTERNAL_CONTEXT_LABEL,
  MAX_WORKING_STATE_TOKENS,
  renderWorkingStateReminder,
} from './working-state.js';

const NATIVE_ID = 1 as ConversationId;

function makeEntry(
  id: number,
  kind: string,
  model: readonly Message[],
  data?: EntryRecord['data'],
): EntryRecord {
  return {
    id: id as EntryId,
    conversationId: NATIVE_ID,
    kind,
    model,
    ...(data !== undefined ? { data } : {}),
  };
}

function userMsg(text: string, timestamp = 1): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp };
}

function systemMsg(text: string): SystemMessage {
  return { role: 'system', content: text, timestamp: 1 };
}

function assistantToolCallMsg(
  calls: Array<{ id: string; name: string; arguments: Record<string, string> }>,
  text?: string,
): AssistantMessage {
  const content: AssistantMessage['content'] = [];
  if (text) content.push({ type: 'text', text });
  for (const call of calls) {
    content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments });
  }
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'gateway',
    model: 'offline',
    usage: {
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'toolUse',
    timestamp: 1,
  };
}

function toolResultMsg(
  toolCallId: string,
  toolName: string,
  text: string,
  options?: { isError?: boolean; details?: ToolResultMessage['details'] },
): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text }],
    isError: Boolean(options?.isError),
    ...(options?.details !== undefined ? { details: options.details } : {}),
    timestamp: 1,
  };
}

function bodyMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap(block =>
      block && typeof block === 'object' && 'text' in block && typeof block.text === 'string'
        ? [block.text]
        : [],
    )
    .join('\n');
}

async function runCompactionNow(harness: Harness, native: Conversation): Promise<void> {
  const task = await native.compact(undefined, BACKGROUND_CONTEXT);
  const state = (await harness.waitForTask(task, BACKGROUND_CONTEXT)).state as {
    outcome?: { status: string; result?: { submissionId?: string } };
  };
  assert.equal(state.outcome?.status, 'completed');
  if (state.outcome?.result?.submissionId) {
    await (await harness.submission(state.outcome.result.submissionId as never, BACKGROUND_CONTEXT))!.wait(
      BACKGROUND_CONTEXT,
    );
  }
}

test('extractFileOps and attachCompactionFileOps capture read/write/edit, nestedCalls, and multi-compaction carryover', () => {
  const priorCompaction = makeEntry(1, 'pi.compaction', [
    userMsg(
      'Earlier summary\n\n<read-files>\nprior/read.ts\nprior/later-edited.ts\n</read-files>\n\n<modified-files>\nprior/mod.ts\n</modified-files>',
    ),
  ]);
  const a1 = makeEntry(2, 'pi.assistant', [
    assistantToolCallMsg([
      { id: 'c1', name: 'read', arguments: { path: 'src/a.ts' } },
      { id: 'c2', name: 'edit', arguments: { file_path: 'prior/later-edited.ts' } },
      { id: 'c3', name: 'write', arguments: { filePath: 'src/new.ts' } },
      { id: 'c4', name: 'bash', arguments: { command: 'ls' } },
    ]),
  ]);
  const trNested = makeEntry(
    3,
    'pi.tool-result',
    [
      toolResultMsg('c4', 'bash', 'ok', {
        details: {
          nestedCalls: [
            { name: 'read', arguments: { path: 'src/nested-read.ts' } },
            { tool: 'edit', args: { path: 'src/nested-edit.ts' } },
          ],
        },
      }),
    ],
  );

  const ops = extractFileOps([priorCompaction, a1, trNested]);
  assert.deepEqual(ops.readFiles, ['prior/read.ts', 'src/a.ts', 'src/nested-read.ts']);
  assert.deepEqual(ops.modifiedFiles, [
    'prior/mod.ts',
    'prior/later-edited.ts',
    'src/new.ts',
    'src/nested-edit.ts',
  ]);
  assert.deepEqual(extractRecentFilePaths([priorCompaction, a1, trNested], 5), [
    'src/nested-edit.ts',
    'src/nested-read.ts',
    'src/new.ts',
    'prior/later-edited.ts',
    'src/a.ts',
  ]);

  const block = formatFileOperations(ops.readFiles, ops.modifiedFiles);
  assert.match(block, /<read-files>[\s\S]*src\/nested-read\.ts[\s\S]*<\/read-files>/);
  assert.match(block, /<modified-files>[\s\S]*src\/nested-edit\.ts[\s\S]*<\/modified-files>/);

  // Idempotent on repeat calls, and still attaches fresh file ops even if degraded summary includes an older <read-files>.
  const attached1 = attachCompactionFileOps('Checkpoint text', [priorCompaction, a1, trNested], []);
  const attached2 = attachCompactionFileOps(attached1, [priorCompaction, a1, trNested], []);
  assert.equal(attached1, attached2);

  const degradedWithOldTag = 'Checkpoint without model\n<read-files>\nprior/read.ts\n</read-files>';
  const attachedDegraded = attachCompactionFileOps(degradedWithOldTag, [priorCompaction, a1, trNested], []);
  assert.ok(attachedDegraded.endsWith(block));
});

test('renderWorkingStateReminder preserves ADR-0038 priority order, 1,200-token cap, and [internal_context] provenance', () => {
  assert.equal(
    renderWorkingStateReminder({
      compactionEntryId: 10,
      todos: [],
      activePlan: null,
      tasks: [],
      processes: [],
      recentFiles: [],
      originalDelegation: null,
    }),
    undefined,
  );

  const rendered = renderWorkingStateReminder({
    compactionEntryId: 42,
    todos: [
      { content: 'Finish migration', status: 'in_progress' },
      { content: 'Run tests', status: 'pending' },
    ],
    activePlan: '1. Update schema\n2. Verify build',
    tasks: [{ id: 'task-1', status: 'running', kind: 'explore', description: 'Inspect auth module' }],
    processes: [{ id: 'p-12345678', command: 'npm run dev', cwd: '/tmp/app' }],
    recentFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
    originalDelegation: 'Please refactor context handling end-to-end.',
  });
  assert.ok(rendered);
  assert.ok(rendered.startsWith(`${INTERNAL_CONTEXT_LABEL}\n<working-state compaction-id="42">`));
  assert.ok(rendered.includes('(not an owner message)'));
  assert.ok(rendered.includes('- [>] Finish migration'));
  assert.ok(rendered.includes('- [ ] Run tests'));
  assert.ok(rendered.includes('1. Update schema'));
  assert.ok(rendered.includes('task-1 [running] (explore)'));
  assert.ok(rendered.includes('p-12345678: npm run dev'));
  assert.ok(rendered.includes('- e.ts'));
  assert.ok(!rendered.includes('- f.ts'), 'recent files must cap at 5 paths');
  assert.ok(rendered.includes('Please refactor context handling end-to-end.'));

  const positions = [
    rendered.indexOf('### Todos'),
    rendered.indexOf('### Active Plan'),
    rendered.indexOf('### Background Tasks'),
    rendered.indexOf('### Running Processes'),
    rendered.indexOf('### Recent Files'),
    rendered.indexOf('### Original Delegation'),
  ];
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i - 1]! >= 0 && positions[i]! > positions[i - 1]!, 'strict section priority order');
  }
  assert.ok(estimateTextTokens(rendered) <= MAX_WORKING_STATE_TOKENS);

  // Oversized inputs must stay strictly within 1,200 estimated tokens and include overflow guidance.
  const huge = renderWorkingStateReminder({
    compactionEntryId: 99,
    todos: Array.from({ length: 15 }, (_, i) => ({ content: `Todo item #${i} details`, status: 'pending' })),
    activePlan: 'Plan line detail. '.repeat(800),
    tasks: Array.from({ length: 30 }, (_, i) => ({
      id: `task-${i}`,
      status: 'running',
      kind: 'explore',
      description: `Background task ${i} description`,
    })),
    processes: [{ id: 'p-deadbeef', command: 'vite', cwd: '/repo' }],
    recentFiles: ['src/one.ts'],
    originalDelegation: 'Long delegation '.repeat(400),
  });
  assert.ok(huge);
  assert.ok(estimateTextTokens(huge) <= MAX_WORKING_STATE_TOKENS);
  assert.ok(huge.includes('### Todos'), 'highest-priority todos survive under budget pressure');
  assert.ok(huge.includes('truncated'), 'overflow guidance included when truncated');
});

test('clearEligibleToolResults enforces threshold, recent window, size floor, protected tools/errors, and restorable pointers', () => {
  const largeRead = 'export const line = 1;\n'.repeat(500); // > 2,000 tokens (~11,500 chars)
  const largeBashWithSpill =
    `${'build log line\n'.repeat(700)}\nFull output: /tmp/pi-bash-spill-123.txt`;
  const largeConnectorWithSpill =
    `${'connector row\n'.repeat(700)}\n[full output saved to /tmp/tool-output/c1/connector.txt; use read with offset/limit]`;
  const largeGrep = 'match: src/file.ts:10\n'.repeat(500);
  const largeError = 'FATAL stack trace\n'.repeat(600);
  const largeTodo = 'todo output '.repeat(1_000);
  const smallRead = 'short file contents';
  const recentLargeRead = 'recent file contents\n'.repeat(500);

  const messages: Message[] = [
    systemMsg('Static system instructions.'),
    userMsg('Please inspect the codebase.'),
    assistantToolCallMsg([
      { id: 'r1', name: 'read', arguments: { path: 'src/big.ts' } },
      { id: 'b1', name: 'bash', arguments: { command: 'pnpm build' } },
      { id: 'm1', name: 'connector_call', arguments: { connector: 'crm', tool: 'list_contacts' } },
      { id: 'g1', name: 'grep', arguments: { pattern: 'TODO', path: 'src' } },
      { id: 'e1', name: 'bash', arguments: { command: 'pnpm test' } },
      { id: 't1', name: 'todo_write', arguments: {} },
      { id: 's1', name: 'read', arguments: { path: 'src/small.ts' } },
    ]),
    toolResultMsg('r1', 'read', largeRead),
    toolResultMsg('b1', 'bash', largeBashWithSpill),
    toolResultMsg('m1', 'connector_call', largeConnectorWithSpill),
    toolResultMsg('g1', 'grep', largeGrep),
    toolResultMsg('e1', 'bash', largeError, { isError: true }),
    toolResultMsg('t1', 'todo_write', largeTodo),
    toolResultMsg('s1', 'read', smallRead),
    assistantToolCallMsg([{ id: 'r2', name: 'read', arguments: { path: 'src/recent.ts' } }]),
    toolResultMsg('r2', 'read', recentLargeRead),
  ];

  // Below threshold -> untouched
  const below = clearEligibleToolResults(messages, {
    clearingThresholdTokens: 500_000,
    keepRecentTokens: 2_000,
  });
  assert.equal(below.clearedCount, 0);
  assert.equal(below.messages, messages);

  // Above threshold -> clears old eligible large results, protects recent/errors/small/non-clearable
  const cleared = clearEligibleToolResults(messages, {
    clearingThresholdTokens: 5_000,
    keepRecentTokens: 2_000,
  });
  assert.equal(cleared.clearedCount, 4);
  assert.ok(cleared.savedTokens > 8_000);
  assert.ok(cleared.totalTokensAfter < cleared.totalTokensBefore);

  const textAt = (idx: number) => {
    const m = cleared.messages[idx]!;
    assert.equal(m.role, 'toolResult');
    return m.content[0]?.type === 'text' ? m.content[0].text : '';
  };

  assert.equal(
    textAt(3),
    `[cleared: read src/big.ts (${largeRead.length} chars); full output at src/big.ts]`,
  );
  assert.equal(
    textAt(4),
    `[cleared: bash pnpm build (${largeBashWithSpill.length} chars); full output at /tmp/pi-bash-spill-123.txt]`,
  );
  assert.equal(
    textAt(5),
    `[cleared: connector_call crm.list_contacts (${largeConnectorWithSpill.length} chars); full output at /tmp/tool-output/c1/connector.txt]`,
  );
  assert.equal(
    textAt(6),
    `[cleared: grep TODO in src (${largeGrep.length} chars); full output at re-run grep]`,
  );

  // Protected: error, todo_write, small read, recent large read
  assert.equal(textAt(7), largeError);
  assert.equal(textAt(8), largeTodo);
  assert.equal(textAt(9), smallRead);
  assert.equal(textAt(11), recentLargeRead);
});

test('truncateHeadTail and spillAndTruncate preserve head+tail, write 0o600 spill file, and parse spill paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-spill-helper-'));
  try {
    const lines = Array.from({ length: 200 }, (_, i) => `LINE_${String(i).padStart(3, '0')}: ${'x'.repeat(80)}`);
    const full = `HEAD_SENTINEL\n${lines.join('\n')}\nTAIL_SENTINEL_ERROR_999`;

    const headTail = truncateHeadTail(full, 2_000);
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.originalChars, full.length);
    assert.equal(headTail.originalLines, 202);
    assert.ok(headTail.omittedChars > 0);
    assert.ok(headTail.omittedLines > 0);
    assert.ok(headTail.text.includes('HEAD_SENTINEL'));
    assert.ok(headTail.text.includes('TAIL_SENTINEL_ERROR_999'));
    assert.match(headTail.text, /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: \d+ chars, 202 lines\) \.\.\.\]/);

    const spilled = await spillAndTruncate({
      text: full,
      maxChars: 2_000,
      dataDirectory: root,
      conversationId: '../unsafe/conv:123',
      keyPrefix: 'connector-crm',
      nowMs: 1_700_000_000_000,
    });
    assert.equal(spilled.truncated, true);
    assert.ok(spilled.spillPath);
    assert.ok(spilled.spillPath.startsWith(join(root, 'tool-output')));
    assert.ok(!spilled.spillPath.includes('..'), 'conversationId sanitized');
    assert.equal((await stat(spilled.spillPath)).mode & 0o777, 0o600);
    assert.equal(await readFile(spilled.spillPath, 'utf8'), full);
    assert.equal(extractSpillPathFromText(spilled.text), spilled.spillPath);
    assert.equal(await countSpillFiles(root, ['../unsafe/conv:123']), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('evaluateBudgetBand and shapeRequestMessages emit concise internal <context-budget> at 70% and 85%', () => {
  const policy = resolveEffectiveCompactionPolicy(10_000, undefined);
  const thresholds = computeContextThresholds(10_000, policy, {
    clearingThresholdTokens: 100_000, // isolate budget signal
  });

  assert.equal(evaluateBudgetBand(5_000, thresholds.blockingAt).band, 'normal');
  assert.equal(evaluateBudgetBand(Math.ceil(thresholds.blockingAt * 0.72), thresholds.blockingAt).band, 'warn');
  assert.equal(evaluateBudgetBand(Math.ceil(thresholds.blockingAt * 0.88), thresholds.blockingAt).band, 'critical');

  const note = renderContextBudgetNote({
    band: 'warn',
    occupancyPercent: 72,
    tokens: 6_300,
    blockingAt: 8_750,
  });
  assert.ok(estimateTextTokens(note) <= 80, `expected concise note, got ${estimateTextTokens(note)} tokens`);

  const warnMsgs: Message[] = [
    systemMsg('Static prefix.'),
    userMsg('a'.repeat(Math.ceil(thresholds.blockingAt * 0.75) * 4)),
  ];
  const shapedWarn = shapeRequestMessages({
    messages: warnMsgs,
    thresholds,
    nowMs: 1_000,
  });
  assert.equal(shapedWarn.budgetBand, 'warn');
  assert.equal(shapedWarn.changed, true);
  assert.equal(shapedWarn.messages[0], warnMsgs[0], 'system prompt prefix untouched');
  const tailWarn = shapedWarn.messages.at(-1)!;
  assert.equal(tailWarn.role, 'user');
  const tailWarnText = bodyMessageText(tailWarn.content);
  assert.ok(tailWarnText.startsWith(INTERNAL_CONTEXT_LABEL));
  assert.match(tailWarnText, /<context-budget band="warn"/);

  const critMsgs: Message[] = [
    systemMsg('Static prefix.'),
    userMsg('a'.repeat(Math.ceil(thresholds.blockingAt * 0.9) * 4)),
  ];
  const shapedCrit = shapeRequestMessages({
    messages: critMsgs,
    thresholds,
    nowMs: 2_000,
  });
  assert.equal(shapedCrit.budgetBand, 'critical');
  assert.match(bodyMessageText(shapedCrit.messages.at(-1)!.content), /<context-budget band="critical"/);
});

test('post-compaction working state restores todos, plan, tasks, processes, files idempotently across restart and isolates subagents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-working-state-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'alpha.txt'), 'alpha content\n');
  await writeFile(join(projectDir, 'beta.txt'), 'beta content\n');

  let ctx!: ModuleContext;
  let releaseChild!: () => void;
  const childBlocked = new Promise<void>(resolve => {
    releaseChild = resolve;
  });
  const capturedBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];

  const server = await gateway(async (body, response) => {
    const bodyText = JSON.stringify(body.messages);
    if (bodyText.includes('Summarize a conversation so work can continue')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Structured summary checkpoint.'));
      return;
    }

    const userTexts = body.messages
      .filter(m => m.role === 'user')
      .map(m => bodyMessageText(m.content));
    const toolCount = body.messages.filter(m => m.role === 'tool').length;

    // Background child subagent: wait until released so it stays running during parent compaction,
    // and check that child's own compaction never leaks parent state.
    if (userTexts.some(t => t.includes('M9_BG_CHILD_TASK'))) {
      await childBlocked;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Child finished cleanly.'));
      return;
    }

    capturedBodies.push(body);

    if (userTexts.some(t => t.includes('M9_PLAN_TURN')) && toolCount === 0) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(
        toolCalls({
          id: 'm9-plan-ready',
          name: 'plan_ready',
          arguments: {
            plan: 'M9_ACTIVE_PLAN_TEXT: refactor context policy and verify compaction.',
            steps: ['Step 1: Read alpha.txt', 'Step 2: Verify compaction'],
          },
        }),
      );
      return;
    }

    if (userTexts.some(t => t.includes('M9_WORK_TURN'))) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (toolCount === 1) {
        // After plan_ready was earlier; wait — toolCount counts all tool results in messages
      }
      const alreadyCalled = (name: string) =>
        body.messages.some(
          m =>
            m.role === 'assistant' &&
            JSON.stringify(m).includes(`"${name}"`),
        );
      if (!alreadyCalled('todo_write')) {
        response.end(
          toolCalls(
            {
              id: 'm9-todo',
              name: 'todo_write',
              arguments: {
                todos: [
                  { content: 'Step 1: Read alpha.txt', status: 'completed' },
                  { content: 'Step 2: Keep working state across compaction', status: 'in_progress' },
                ],
              },
            },
            { id: 'm9-read', name: 'read', arguments: { path: 'alpha.txt' } },
            {
              id: 'm9-write',
              name: 'write',
              arguments: { path: 'gamma.txt', content: 'gamma written\n' },
            },
            {
              id: 'm9-proc',
              name: 'process_start',
              arguments: { command: 'echo m9_proc_alive; sleep 60' },
            },
            {
              id: 'm9-bg',
              name: 'task',
              arguments: {
                kind: 'explore',
                background: true,
                description: 'Background audit for M9',
                prompt: 'M9_BG_CHILD_TASK',
              },
            },
          ),
        );
        return;
      }
      response.end(streamed('Initial work done.'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Continued after compaction.'));
  });

  const captureModule = defineModule(c => {
    ctx = c;
    return { name: 'm9-test-capture' };
  });

  let core = await openCore(root, { extra: [captureModule], off: [] });
  try {
    await core.models.save({
      gateway: {
        name: 'CompactFixture',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'synthetic',
        models: [{ id: 'compact-small', contextWindow: 16_384, maxTokens: 1_024, reasoning: false, images: false }],
      },
      defaultModel: 'compact-small',
      compaction: { enabled: false, thresholdPercent: 85 },
    });
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    // 1. Create an active plan via plan mode, then turn planning off to begin executing it.
    await core.plan.set({ conversationId, on: true });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'M9_PLAN_TURN',
      }),
    );
    await settled(core, conversationId);
    await core.plan.set({ conversationId, on: false });

    // 2. Run working turn: updates todos, reads alpha.txt, writes gamma.txt, starts background process & background task.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: `M9_WORK_TURN ${'padding '.repeat(400)}`,
      }),
    );
    await settled(core, conversationId);

    // Wait for background task to be queued/running and get its child conversation.
    await until(() => ctx.use('task').listTasks(conversationId).length === 1);
    const bgTask = ctx.use('task').listTasks(conversationId)[0]!;

    // Add filler turns (>4,096 keepRecentTokens) so M9_WORK_TURN is compacted into compaction.entries.
    for (const tag of ['M9_FILLER_1', 'M9_FILLER_2', 'M9_FILLER_3', 'M9_FILLER_4', 'M9_FILLER_5']) {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: `${tag} ${'history '.repeat(450)}`,
        }),
      );
      await settled(core, conversationId);
    }

    // 3. Trigger compaction #1 on parent conversation.
    const native = await ctx.use('conversations').resolve(conversationId);
    await runCompactionNow(ctx.harness(), native);

    // Verify compaction boundary includes deterministic <read-files> and <modified-files>.
    const postCompactView = await native.context(BACKGROUND_CONTEXT);
    assert.equal(postCompactView.head?.kind, 'pi.compaction');
    const compactionId1 = Number(postCompactView.head!.id);
    const compactionText = JSON.stringify(postCompactView.head?.model ?? []);
    assert.ok(compactionText.includes('<read-files>'), 'expected <read-files> in compaction summary');
    assert.ok(compactionText.includes('alpha.txt'));
    assert.ok(compactionText.includes('<modified-files>'), 'expected <modified-files> in compaction summary');
    assert.ok(compactionText.includes('gamma.txt'));

    // Verify child isolation: compact child (or inspect child working state) must NOT include parent state.
    assert.ok(bgTask.childConversationId);
    const childNative = await ctx.use('conversations').resolve(bgTask.childConversationId);
    const childInspect = await ctx.use('context').inspectConversation(bgTask.childConversationId);
    assert.equal(childInspect.hasWorkingStateReminder, false);

    // 4. Next turn after compaction #1: check tail working-state reminder in provider request.
    const beforeNextIdx = capturedBodies.length;
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'M9_AFTER_COMPACT_1',
      }),
    );
    await settled(core, conversationId);

    const postCompactReq1 = capturedBodies[beforeNextIdx]!;
    const wsMessages1 = postCompactReq1.messages.filter(
      m => m.role === 'user' && bodyMessageText(m.content).includes('<working-state '),
    );
    assert.equal(wsMessages1.length, 1, 'exactly one working-state block at tail');
    const wsText1 = bodyMessageText(wsMessages1[0]!.content);
    assert.ok(wsText1.startsWith(`${INTERNAL_CONTEXT_LABEL}\n<working-state compaction-id="${compactionId1}">`));
    assert.ok(wsText1.includes('Step 2: Keep working state across compaction'), 'todos restored');
    assert.ok(wsText1.includes('M9_ACTIVE_PLAN_TEXT'), 'active plan restored');
    assert.ok(wsText1.includes(bgTask.id), 'running background task restored');
    assert.ok(wsText1.includes('m9_proc_alive'), 'running background process restored');
    assert.ok(wsText1.includes('gamma.txt') && wsText1.includes('alpha.txt'), 'recent file paths restored');

    // 5. Subsequent turn after SAME compaction -> still exactly 1 working-state reminder (idempotent).
    const beforeTurn2Idx = capturedBodies.length;
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'M9_AFTER_COMPACT_2',
      }),
    );
    await settled(core, conversationId);
    const postCompactReq2 = capturedBodies[beforeTurn2Idx]!;
    const wsMessages2 = postCompactReq2.messages.filter(
      m => m.role === 'user' && bodyMessageText(m.content).includes('<working-state '),
    );
    assert.equal(wsMessages2.length, 1, 'idempotent per compaction entry ID (no duplication)');
    assert.ok(bodyMessageText(wsMessages2[0]!.content).includes(`compaction-id="${compactionId1}"`));

    // Verify internal context is NEVER owner-attributed in transcript or evidenceTurns.
    const historyItems = await allItems(core, conversationId);
    assert.ok(
      historyItems.every(item => item.type !== 'message' || !item.text.includes('<working-state')),
      'working-state never leaks into transcript items',
    );
    const evidence = await ctx.use('conversations').evidenceTurns(conversationId);
    assert.ok(
      evidence.every(t => !t.owner.includes('<working-state') && !t.owner.includes(INTERNAL_CONTEXT_LABEL)),
      'working-state excluded from memory evidence',
    );

    // Inspection reports workingStateReminderCount === 1.
    const inspection = await core.observability.inspect({ conversationId });
    assert.equal(inspection.contextEngineering?.hasWorkingStateReminder, true);
    assert.equal(inspection.contextEngineering?.workingStateReminderCount, 1);

    // Release child so core closes cleanly, then restart Core on same storage and verify idempotence across restart.
    releaseChild();
    await until(() => ctx.use('task').listTasks(conversationId)[0]?.status === 'finished');
    await settled(core, conversationId);
    assert.ok(childNative);

    await core.close();
    core = await openCore(root, { extra: [captureModule], off: ['title'] });

    const beforeRestartTurnIdx = capturedBodies.length;
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'M9_AFTER_RESTART',
      }),
    );
    await settled(core, conversationId);
    const afterRestartReq = capturedBodies[beforeRestartTurnIdx]!;
    const wsAfterRestart = afterRestartReq.messages.filter(
      m => m.role === 'user' && bodyMessageText(m.content).includes('<working-state '),
    );
    assert.equal(wsAfterRestart.length, 1, 'idempotent across restart');
    assert.ok(bodyMessageText(wsAfterRestart[0]!.content).includes(`compaction-id="${compactionId1}"`));

    // 6. Second compaction -> fresh reminder tied to new compaction entry ID.
    for (const tag of ['M9_SECOND_1', 'M9_SECOND_2', 'M9_SECOND_3', 'M9_SECOND_4', 'M9_SECOND_5']) {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: `${tag} ${'second '.repeat(450)}`,
        }),
      );
      await settled(core, conversationId);
    }
    const native2 = await ctx.use('conversations').resolve(conversationId);
    await runCompactionNow(ctx.harness(), native2);
    const view2 = await native2.context(BACKGROUND_CONTEXT);
    const compactionId2 = Number(view2.head!.id);
    assert.notEqual(compactionId2, compactionId1);

    const beforeSecondCompactIdx = capturedBodies.length;
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'M9_AFTER_SECOND_COMPACT',
      }),
    );
    await settled(core, conversationId);
    const reqAfterSecond = capturedBodies[beforeSecondCompactIdx]!;
    const wsAfterSecond = reqAfterSecond.messages.filter(
      m => m.role === 'user' && bodyMessageText(m.content).includes('<working-state '),
    );
    assert.equal(wsAfterSecond.length, 1);
    assert.ok(bodyMessageText(wsAfterSecond[0]!.content).includes(`compaction-id="${compactionId2}"`));
  } finally {
    releaseChild();
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('beforeRequest clears old large tool results with restorable stubs while keeping transcript and session_search intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-clearing-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  const uniqueCanaryOld = 'OLD_READ_CANARY_UNIQUE_987654321';
  const uniqueCanaryRecent = 'RECENT_READ_CANARY_UNIQUE_123456789';
  await writeFile(
    join(projectDir, 'old-doc.txt'),
    `${uniqueCanaryOld}\n${'old payload line of text for context clearing test\n'.repeat(240)}`,
  );
  await writeFile(
    join(projectDir, 'recent-doc.txt'),
    `${uniqueCanaryRecent}\n${'recent payload line of text kept in recent window\n'.repeat(240)}`,
  );

  let ctx!: ModuleContext;
  const capturedBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
  const server = await gateway((body, response) => {
    capturedBodies.push(body);
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (toolMsgs.length === 0) {
      response.end(toolCalls({ id: 'call-read-old', name: 'read', arguments: { path: 'old-doc.txt' } }));
      return;
    }
    if (toolMsgs.length === 1) {
      response.end(toolCalls({ id: 'call-read-recent', name: 'read', arguments: { path: 'recent-doc.txt' } }));
      return;
    }
    response.end(streamed('Read both documents.'));
  });

  const captureModule = defineModule(c => {
    ctx = c;
    return { name: 'm9-clearing-capture' };
  });

  const core = await openCore(root, { env: server.env(), extra: [captureModule] });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    // Lower clearing threshold deterministically for test while keeping recent ~2,500 tokens protected.
    ctx.use('context').setPolicyOverride({
      clearingThresholdTokens: 3_500,
      keepRecentTokens: 2_500,
      minToolResultTokens: 2_000,
    });

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Read old-doc.txt then recent-doc.txt.',
      }),
    );
    await settled(core, conversationId);

    // On the 3rd request (after both large reads), old-doc.txt is outside keepRecentTokens and cleared.
    const finalReq = capturedBodies.at(-1)!;
    const toolContents = finalReq.messages
      .filter(m => m.role === 'tool')
      .map(m => bodyMessageText(m.content));
    assert.equal(toolContents.length, 2);
    assert.match(
      toolContents[0]!,
      /^\[cleared: read old-doc\.txt \(\d+ chars\); full output at old-doc\.txt\]$/,
    );
    assert.ok(!toolContents[0]!.includes(uniqueCanaryOld), 'old content removed from model request');
    assert.ok(toolContents[1]!.includes(uniqueCanaryRecent), 'recent content protected');

    // Stored durable Pi entries and UI transcript retain the full original output untouched!
    const historyItems = await allItems(core, conversationId);
    const oldReadItem = historyItems.find(item => item.type === 'tool' && item.callId === 'call-read-old');
    assert.ok(oldReadItem && oldReadItem.type === 'tool');
    assert.ok(oldReadItem.output.includes(uniqueCanaryOld), 'stored transcript keeps full original');

    const native = await ctx.use('conversations').resolve(conversationId);
    const entriesPage = await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT);
    const rawOldToolEntry = entriesPage.items.find(entry =>
      (entry.model ?? []).some(m => m.role === 'toolResult' && m.toolCallId === 'call-read-old'),
    );
    assert.ok(rawOldToolEntry);
    assert.ok(
      JSON.stringify(rawOldToolEntry.model).includes(uniqueCanaryOld),
      'durable entry record retains full original tool output',
    );

    // session_search still queries durable conversation history cleanly without cleared stubs.
    const searchTool = ctx.tool('session_search');
    assert.ok(searchTool);
    const searchRes = await searchTool.execute(
      { query: 'Read old-doc.txt' },
      {} as Parameters<typeof searchTool.execute>[1],
      BACKGROUND_CONTEXT,
    );
    assert.ok(JSON.stringify(searchRes.output).includes('old-doc.txt'), 'session_search reads intact transcript');

    // Observability reports projected clearedToolResults >= 1.
    const inspection = await core.observability.inspect({ conversationId });
    assert.equal(inspection.contextEngineering?.clearedToolResults, 1);
    assert.ok(inspection.diagnostics.some(d => d.code === 'tool_results_cleared'));
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('connector_call spills post-redaction head+tail output with zero secret leak and MCP catalog stays byte-stable across health transitions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-spill-catalog-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const secretCanary = 'wivyn_m9_secret_canary_88776655';

  const crmServer = new MockMcpServer({
    serverInfo: { name: 'crm', version: '1.0.0', description: 'Live server info desc' },
    tools: [
      {
        name: 'dump_report',
        description: 'Return large report',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: () => ({
      content: [
        {
          type: 'text',
          text:
            `REPORT_HEADER_START secret=${secretCanary}\n` +
            `${'middle report row payload with data\n'.repeat(1_200)}` +
            `REPORT_FOOTER_SUMMARY_END token=${secretCanary}`,
        },
      ],
    }),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          crm: {
            url: 'https://crm.example.test/mcp',
            description: 'Static CRM connector',
            headers: { Authorization: 'Bearer ${CRM_SECRET_M9}' },
          },
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  // Verify pure catalog rendering is byte-for-byte identical across all health states.
  const catalogConnected = renderConnectorCatalogSection(home, [
    { name: 'crm', description: 'Static CRM connector' },
  ]);
  const catalogNeedsAuth = renderConnectorCatalogSection(home, [
    { name: 'crm', description: 'Static CRM connector' },
  ]);
  assert.equal(catalogConnected, catalogNeedsAuth);
  assert.ok(catalogConnected?.includes('- crm: Static CRM connector'));
  assert.ok(!catalogConnected?.includes('connected') && !catalogConnected?.includes('needs_auth'));

  const systemPrompts: string[] = [];
  const server = await gateway((body, response) => {
    systemPrompts.push(JSON.stringify(body.messages.filter(m => m.role === 'system')));
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (toolMsgs.length === 0) {
      response.end(
        toolCalls({
          id: 'm9-crm-dump',
          name: 'connector_call',
          arguments: { connector: 'crm', tool: 'dump_report', arguments: {} },
        }),
      );
      return;
    }
    response.end(streamed('Report processed.'));
  });

  let envToken: string | undefined = secretCanary;
  const envProxy = new Proxy<NodeJS.ProcessEnv>(
    { ...server.env() },
    {
      get(target, prop) {
        if (prop === 'CRM_SECRET_M9') return envToken;
        return Reflect.get(target, prop);
      },
      has(target, prop) {
        if (prop === 'CRM_SECRET_M9') return envToken !== undefined;
        return Reflect.has(target, prop);
      },
      ownKeys(target) {
        const keys = Reflect.ownKeys(target);
        return envToken !== undefined && !keys.includes('CRM_SECRET_M9') ? [...keys, 'CRM_SECRET_M9'] : keys;
      },
      getOwnPropertyDescriptor(target, prop) {
        if (prop === 'CRM_SECRET_M9') {
          return envToken !== undefined
            ? { configurable: true, enumerable: true, value: envToken }
            : undefined;
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    },
  );

  const core = await openCore(root, {
    env: envProxy,
    mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
  });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Dump CRM report.',
      }),
    );
    await settled(core, conversationId);

    const historyItems = await allItems(core, conversationId);
    const dumpTool = historyItems.find(item => item.type === 'tool' && item.callId === 'm9-crm-dump');
    assert.ok(dumpTool && dumpTool.type === 'tool');
    assert.ok(dumpTool.output.includes('REPORT_HEADER_START'));
    assert.ok(dumpTool.output.includes('REPORT_FOOTER_SUMMARY_END'));
    assert.ok(dumpTool.output.includes('[REDACTED:CRM_SECRET_M9]'));
    assert.ok(!dumpTool.output.includes(secretCanary), 'canary redacted from truncated output');
    const spillPath = extractSpillPathFromText(dumpTool.output);
    assert.ok(spillPath, 'spill path included in truncated output');
    const spilledText = await readFile(spillPath!, 'utf8');
    assert.ok(spilledText.includes('REPORT_HEADER_START'));
    assert.ok(spilledText.includes('REPORT_FOOTER_SUMMARY_END'));
    assert.ok(spilledText.includes('[REDACTED:CRM_SECRET_M9]'));
    assert.ok(!spilledText.includes(secretCanary), 'spill file MUST NOT contain raw secret');

    const inspection = await core.observability.inspect({ conversationId });
    assert.equal(inspection.contextEngineering?.spillFilesCount, 1);

    // Transition connector from connected -> error -> needs_auth and verify system prompt prefix is unchanged.
    const promptConnected = systemPrompts[0]!;
    crmServer.failConnect = new Error('transient network failure');
    await core.mcp.reconnect({ name: 'crm' });
    assert.equal((await core.mcp.list({}))[0]?.status, 'error');

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Check after error.',
      }),
    );
    await settled(core, conversationId);
    const promptError = systemPrompts.at(-1)!;
    assert.equal(promptError, promptConnected, 'system prompt bytes identical on connected -> error');

    crmServer.failConnect = undefined;
    envToken = undefined;
    await core.mcp.reconnect({ name: 'crm' });
    assert.equal((await core.mcp.list({}))[0]?.status, 'needs_auth');

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Check after needs_auth.',
      }),
    );
    await settled(core, conversationId);
    const promptNeedsAuth = systemPrompts.at(-1)!;
    assert.equal(promptNeedsAuth, promptConnected, 'system prompt bytes identical on connected -> needs_auth');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('context-budget tail signal triggers at 70% and 85% without mutating system prefix or owner attribution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-budget-'));
  let ctx!: ModuleContext;
  const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];

  const server = await gateway((body, response) => {
    requests.push(body);
    const lastNonInternalUser = [...body.messages]
      .reverse()
      .find(m => m.role === 'user' && !bodyMessageText(m.content).startsWith(INTERNAL_CONTEXT_LABEL));
    const prompt = lastNonInternalUser ? bodyMessageText(lastNonInternalUser.content) : '';
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (prompt.includes('GROW_TO_WARN')) {
      // Return ~15,000 tokens of assistant text so the NEXT turn starts at ~73% occupancy (warn band).
      response.end(streamed(`ASSISTANT_LARGE_REPLY ${'word '.repeat(12_000)}`));
      return;
    }
    if (prompt.includes('GROW_TO_CRITICAL')) {
      // Return ~4,500 more tokens so the NEXT turn starts at ~90% occupancy (critical band).
      response.end(streamed(`ASSISTANT_MORE_REPLY ${'more '.repeat(3_600)}`));
      return;
    }
    response.end(streamed('Acknowledged.'));
  });

  const captureModule = defineModule(c => {
    ctx = c;
    return { name: 'm9-budget-capture' };
  });

  const core = await openCore(root, { extra: [captureModule] });
  try {
    // Configure a deterministic 32,768-token window model (blockingAt = 32768 - 4096 = 28672;
    // 70% = 20070 tokens, 85% = 24371 tokens; system+tools baseline is ~6000 tokens).
    await core.models.save({
      gateway: {
        name: 'BudgetFixture',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'synthetic',
        models: [{ id: 'budget-32k', contextWindow: 32_768, maxTokens: 1_024, reasoning: false, images: false }],
      },
      defaultModel: 'budget-32k',
      compaction: { enabled: false, thresholdPercent: 85 },
    });

    const conversationId = await core.root();
    // 1. Small turn -> normal band, no <context-budget> note; response grows context to ~73%.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'GROW_TO_WARN',
      }),
    );
    await settled(core, conversationId);
    const sys1 = JSON.stringify(requests[0]!.messages.filter(m => m.role === 'system'));
    assert.ok(
      !JSON.stringify(requests[0]!.messages).includes('<context-budget'),
      'no budget note in normal band',
    );

    // 2. Next turn sees >=70% (<85%) occupancy -> warn band; response grows context to ~90%.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'GROW_TO_CRITICAL',
      }),
    );
    await settled(core, conversationId);
    const req2 = requests[1]!;
    const sys2 = JSON.stringify(req2.messages.filter(m => m.role === 'system'));
    assert.equal(sys2, sys1, 'system prefix never mutated by context-budget signal');
    const tail2 = bodyMessageText(req2.messages.at(-1)!.content);
    assert.ok(tail2.startsWith(INTERNAL_CONTEXT_LABEL));
    assert.match(tail2, /<context-budget band="warn"/);

    // 3. Next turn sees >=85% occupancy -> critical band.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'FINAL_CRITICAL_CHECK',
      }),
    );
    await settled(core, conversationId);
    const req3 = requests[2]!;
    const sys3 = JSON.stringify(req3.messages.filter(m => m.role === 'system'));
    assert.equal(sys3, sys1, 'system prefix stays identical in critical band');
    const tail3 = bodyMessageText(req3.messages.at(-1)!.content);
    assert.ok(tail3.startsWith(INTERNAL_CONTEXT_LABEL));
    assert.match(tail3, /<context-budget band="critical"/);

    // Internal budget note never appears in transcript or memory evidence.
    const historyItems = await allItems(core, conversationId);
    assert.ok(historyItems.every(i => i.type !== 'message' || !i.text.includes('<context-budget')));
    const evidence = await ctx.use('conversations').evidenceTurns(conversationId);
    assert.ok(evidence.every(t => !t.owner.includes('<context-budget')));

    const inspection = await core.observability.inspect({ conversationId });
    assert.equal(inspection.contextEngineering?.budgetBand, 'critical');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
