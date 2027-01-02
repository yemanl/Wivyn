import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message } from '@earendil-works/pi-ai';
import { SubmissionSchema } from '@wivyn/protocol';
import { extractFileOps, extractRecentFilePaths, formatFileOperations } from '../../runtime/context-files.js';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { estimateTextTokens } from '../../runtime/tokens.js';
import { cleanupSpillFiles, countSpillFiles, spillAndTruncate, truncateHeadTail } from '../../runtime/tool-output.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import {
  allItems,
  hasAdjacentUserMessages,
  internalContextTexts,
  type ModelRequest,
} from '../../testing/harness/support.js';
import { attachCompactionFileOps } from '../pulse/compaction.js';
import { clearEligibleToolResults } from './clearing.js';
import {
  INTERNAL_CONTEXT_LABEL,
  MAX_WORKING_STATE_TOKENS,
  renderWorkingStateReminder,
} from './working-state.js';

import {
  makeEntry,
  userMsg,
  systemMsg,
  assistantToolCallMsg,
  toolResultMsg,
  bodyMessageText,
  runCompactionNow,
} from './test-support.js';

test('canonical file operations preserve ellipsis-prefixed paths', () => {
  const block = formatFileOperations(['...notes'], ['...changes']);
  const ops = extractFileOps([makeEntry(1, 'pi.compaction', [userMsg(block)])]);
  assert.deepEqual(ops.readFiles, ['...notes']);
  assert.deepEqual(ops.modifiedFiles, ['...changes']);
  assert.deepEqual(ops.recentFiles, ['...changes', '...notes']);
});

test('extractFileOps and attachCompactionFileOps capture read/write/edit, nested evidence, and multi-compaction carryover', () => {
  const priorCompaction = makeEntry(1, 'pi.compaction', [
    userMsg(
      `Earlier summary\n\n${formatFileOperations(['prior/read.ts', 'prior/later-edited.ts'], ['prior/mod.ts'])}`,
    ),
  ]);
  const a1 = makeEntry(2, 'pi.assistant', [
    assistantToolCallMsg([
      { id: 'c1', name: 'read', arguments: { path: 'src/a.ts' } },
      { id: 'c2', name: 'edit', arguments: { file_path: 'prior/later-edited.ts' } },
      { id: 'c3', name: 'write', arguments: { filePath: 'src/new.ts' } },
      { id: 'c4', name: 'codemode', arguments: { code: 'return 1' } },
      { id: 'c5', name: 'read', arguments: { path: 'src/missing-failed.ts' } },
    ]),
  ]);
  const trResults = [
    makeEntry(3, 'pi.tool-result', [toolResultMsg('c1', 'read', 'ok')]),
    makeEntry(4, 'pi.tool-result', [toolResultMsg('c2', 'edit', 'ok')]),
    makeEntry(5, 'pi.tool-result', [toolResultMsg('c3', 'write', 'ok')]),
    makeEntry(6, 'pi.tool-result', [toolResultMsg('c5', 'read', 'ENOENT', { isError: true })]),
  ];
  const trNested = makeEntry(7, 'pi.tool-result', [
    toolResultMsg('c4', 'codemode', 'ok', {
      details: {
        nestedEvidence: [
          {
            nestedCallId: 'c4/c1',
            toolName: 'read',
            isError: false,
            arguments: { path: 'src/nested-read.ts' },
          },
          {
            nestedCallId: 'c4/c2',
            toolName: 'edit',
            isError: false,
            arguments: { path: 'src/nested-edit.ts' },
          },
          {
            nestedCallId: 'c4/c3',
            toolName: 'write',
            arguments: { path: 'src/nested-failed.ts' },
            isError: true,
          },
          { nestedCallId: 'c4/c4', toolName: 'write', arguments: { path: 'src/unconfirmed.ts' } },
        ],
      },
    }),
  ]);

  const ops = extractFileOps([priorCompaction, a1, ...trResults, trNested]);
  assert.deepEqual(ops.readFiles, ['prior/read.ts', 'src/a.ts', 'src/nested-read.ts']);
  assert.deepEqual(ops.modifiedFiles, [
    'prior/mod.ts',
    'prior/later-edited.ts',
    'src/new.ts',
    'src/nested-edit.ts',
  ]);
  assert.deepEqual(extractRecentFilePaths([priorCompaction, a1, ...trResults, trNested], 5), [
    'src/nested-edit.ts',
    'src/nested-read.ts',
    'src/new.ts',
    'prior/later-edited.ts',
    'src/a.ts',
  ]);

  const block = formatFileOperations(ops.readFiles, ops.modifiedFiles, ops.recentFiles);
  assert.match(block, /<read-files>[\s\S]*src\/nested-read\.ts[\s\S]*<\/read-files>/);
  assert.match(block, /<modified-files>[\s\S]*src\/nested-edit\.ts[\s\S]*<\/modified-files>/);
  assert.match(block, /<recent-files>[\s\S]*src\/nested-edit\.ts[\s\S]*<\/recent-files>/);

  // Idempotent on repeat calls, and still attaches fresh file ops even if degraded summary includes an older <read-files>.
  const attached1 = attachCompactionFileOps(
    'Checkpoint text',
    [priorCompaction, a1, ...trResults, trNested],
    [],
  );
  const attached2 = attachCompactionFileOps(attached1, [priorCompaction, a1, ...trResults, trNested], []);
  assert.equal(attached1, attached2);

  const degradedWithOldTag = 'Checkpoint without model\n<read-files>\nprior/read.ts\n</read-files>';
  const attachedDegraded = attachCompactionFileOps(
    degradedWithOldTag,
    [priorCompaction, a1, ...trResults, trNested],
    [],
  );
  assert.ok(attachedDegraded.endsWith(block));
});

test('renderWorkingStateReminder preserves ADR-0038 priority order, 1,200-token cap, and [internal_context] provenance', () => {
  assert.equal(
    renderWorkingStateReminder({
      compactionEntryId: 10,
      todos: [],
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
  assert.ok(rendered.includes('task-1 [running] (explore)'));
  assert.ok(rendered.includes('p-12345678: npm run dev'));
  assert.ok(rendered.includes('- e.ts'));
  assert.ok(!rendered.includes('- f.ts'), 'recent files must cap at 5 paths');
  assert.ok(rendered.includes('Please refactor context handling end-to-end.'));

  const positions = [
    rendered.indexOf('### Todos'),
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
  const largeBashWithSpill = `${'build log line\n'.repeat(700)}\nFull output: /tmp/pi-bash-spill-123.txt`;
  const largeConnectorWithSpill = `${'connector row\n'.repeat(700)}\n[full output saved to /tmp/tool-output/c1/connector.txt; use read with offset/limit]`;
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
    toolResultMsg('m1', 'connector_call', largeConnectorWithSpill, {
      details: { spillPath: '/tmp/tool-output/c1/connector.txt' },
    }),
    toolResultMsg('g1', 'grep', largeGrep),
    toolResultMsg('e1', 'bash', largeError, { isError: true }),
    toolResultMsg('t1', 'todo_write', largeTodo),
    toolResultMsg('s1', 'read', smallRead),
    assistantToolCallMsg([{ id: 'r2', name: 'read', arguments: { path: 'src/recent.ts' } }]),
    toolResultMsg('r2', 'read', recentLargeRead),
  ];

  const trustedBashSpillPaths = new Map<string, readonly string[]>([['b1', ['/tmp/pi-bash-spill-123.txt']]]);

  // Below threshold -> untouched
  const below = clearEligibleToolResults(messages, {
    clearingThresholdTokens: 500_000,
    keepRecentTokens: 2_000,
    trustedBashSpillPaths,
  });
  assert.equal(below.clearedCount, 0);
  assert.equal(below.messages, messages);

  // Above threshold -> clears old eligible large results, protects recent/errors/small/non-clearable
  const cleared = clearEligibleToolResults(messages, {
    clearingThresholdTokens: 5_000,
    keepRecentTokens: 2_000,
    allowedSpillDirs: ['/tmp/tool-output/c1'],
    trustedBashSpillPaths,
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
    const lines = Array.from(
      { length: 200 },
      (_, i) => `LINE_${String(i).padStart(3, '0')}: ${'x'.repeat(80)}`,
    );
    const full = `HEAD_SENTINEL\n${lines.join('\n')}\nTAIL_SENTINEL_ERROR_999`;

    const headTail = truncateHeadTail(full, 2_000);
    assert.equal(headTail.truncated, true);
    assert.equal(headTail.originalChars, full.length);
    assert.equal(headTail.originalLines, 202);
    assert.ok(headTail.omittedChars > 0);
    assert.ok(headTail.omittedLines > 0);
    assert.ok(headTail.text.includes('HEAD_SENTINEL'));
    assert.ok(headTail.text.includes('TAIL_SENTINEL_ERROR_999'));
    assert.match(
      headTail.text,
      /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: \d+ chars, 202 lines\) \.\.\.\]/,
    );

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
    assert.ok(spilled.spillPath.includes('tool-output'));
    assert.ok(!spilled.spillPath.includes('..'), 'conversationId sanitized');
    assert.equal((await stat(spilled.spillPath)).mode & 0o777, 0o600);
    assert.equal(await readFile(spilled.spillPath, 'utf8'), full);
    assert.ok(
      spilled.text.endsWith(`[full output saved to ${spilled.spillPath}; use read with offset/limit]`),
    );
    assert.equal(await countSpillFiles(root, ['../unsafe/conv:123']), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cleanupSpillFiles evicts expired files by TTL, enforces total byte quota oldest-first, prunes empty dirs, and skips symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-spill-cleanup-'));
  const externalFile = join(root, 'outside-target.txt');
  try {
    await writeFile(externalFile, 'do-not-delete-external');
    const t0 = 1_700_000_000_000;
    const oldSpill = await spillAndTruncate({
      text: 'OLD_SPILL_'.repeat(300),
      maxChars: 200,
      dataDirectory: root,
      conversationId: 'conv-old',
      keyPrefix: 'old',
      nowMs: t0 - 10 * 24 * 60 * 60 * 1000,
    });
    const midSpill = await spillAndTruncate({
      text: 'MID_SPILL_'.repeat(300),
      maxChars: 200,
      dataDirectory: root,
      conversationId: 'conv-live',
      keyPrefix: 'mid',
      nowMs: t0 - 2 * 60 * 60 * 1000,
    });
    const newSpill = await spillAndTruncate({
      text: 'NEW_SPILL_'.repeat(300),
      maxChars: 200,
      dataDirectory: root,
      conversationId: 'conv-live',
      keyPrefix: 'new',
      nowMs: t0 - 1_000,
    });
    assert.ok(oldSpill.spillPath && midSpill.spillPath && newSpill.spillPath);
    await utimes(oldSpill.spillPath, new Date(t0 - 10 * 24 * 60 * 60 * 1000), new Date(t0 - 10 * 24 * 60 * 60 * 1000));
    await utimes(midSpill.spillPath, new Date(t0 - 2 * 60 * 60 * 1000), new Date(t0 - 2 * 60 * 60 * 1000));
    await utimes(newSpill.spillPath, new Date(t0 - 1_000), new Date(t0 - 1_000));

    // Place a symlink inside conv-live to ensure cleanup never follows or deletes external targets.
    const symlinkPath = join(root, 'tool-output', 'conv-live', 'escape.txt');
    await symlink(externalFile, symlinkPath);

    // Phase 1: TTL eviction deletes oldSpill and prunes its now-empty conv-old directory.
    const ttlResult = await cleanupSpillFiles(root, {
      nowMs: t0,
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
      maxTotalBytes: 10 * 1024 * 1024,
    });
    assert.equal(ttlResult.deletedFiles, 1);
    assert.equal(ttlResult.deletedDirs, 1);
    assert.equal(await countSpillFiles(root, ['conv-old']), 0);
    assert.equal(await countSpillFiles(root, ['conv-live']), 2);
    assert.equal(await readFile(externalFile, 'utf8'), 'do-not-delete-external');

    // Phase 2: Byte-quota eviction deletes midSpill (oldest) while keeping newSpill.
    const newSize = (await stat(newSpill.spillPath)).size;
    const quotaResult = await cleanupSpillFiles(root, {
      nowMs: t0,
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
      maxTotalBytes: newSize,
    });
    assert.equal(quotaResult.deletedFiles, 1);
    assert.equal(await countSpillFiles(root, ['conv-live']), 1);
    assert.ok(await stat(newSpill.spillPath));
    assert.equal(await readFile(externalFile, 'utf8'), 'do-not-delete-external');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

    const userTexts = body.messages.filter(m => m.role === 'user').map(m => bodyMessageText(m.content));

    // Background child subagent: wait until released so it stays running during parent compaction,
    // and check that child's own compaction never leaks parent state.
    if (userTexts.some(t => t.includes('Message Type: NEW_TASK') && t.includes('M9_BG_CHILD_TASK'))) {
      await childBlocked;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Child finished cleanly.'));
      return;
    }

    capturedBodies.push(body);

    if (userTexts.some(t => t.includes('M9_WORK_TURN'))) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const alreadyCalled = (name: string) =>
        body.messages.some(m => m.role === 'assistant' && JSON.stringify(m).includes(`"${name}"`));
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
              name: 'apply_patch',
              arguments: { patch: '*** Begin Patch\n*** Add File: gamma.txt\n+gamma written\n*** End Patch' },
            },
            {
              id: 'm9-proc',
              name: 'process_start',
              arguments: { command: 'echo m9_proc_alive; sleep 60' },
            },
            {
              id: 'm9-bg',
              name: 'spawn_agent',
              arguments: {
                task_name: 'm9_bg_child',
                message: 'M9_BG_CHILD_TASK',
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
        models: [
          { id: 'compact-small', contextWindow: 16_384, maxTokens: 1_024, reasoning: false, images: false },
        ],
      },
      defaultModel: 'compact-small',
      compaction: { enabled: false, thresholdPercent: 85 as const },
    });
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    // 1. Run working turn: updates todos, reads alpha.txt, writes gamma.txt, starts background process & background task.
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

    // Verify child isolation before child compaction: parent compaction does NOT leak into child.
    assert.ok(bgTask.childConversationId);
    const childNative = await ctx.use('conversations').resolve(bgTask.childConversationId);
    const childInspect = await ctx.use('context').inspectConversation(bgTask.childConversationId);
    assert.equal(childInspect.hasWorkingStateReminder, false);
    const childPreView = await childNative.context(BACKGROUND_CONTEXT);
    assert.notEqual(childPreView.head?.kind, 'pi.compaction', 'parent compaction does not compact child');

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
    assert.equal(
      hasAdjacentUserMessages(postCompactReq1.messages),
      false,
      'H6: no adjacent user -> user after compaction',
    );
    const wsMessages1 = internalContextTexts(postCompactReq1 as ModelRequest).filter(t =>
      t.includes('<working-state '),
    );
    assert.equal(wsMessages1.length, 1, 'exactly one working-state block at tail');
    const wsText1 = wsMessages1[0]!;
    assert.ok(
      wsText1.startsWith(`${INTERNAL_CONTEXT_LABEL}\n<working-state compaction-id="${compactionId1}">`),
    );
    assert.ok(wsText1.includes('Step 2: Keep working state across compaction'), 'todos restored');
    assert.ok(wsText1.includes(bgTask.agentPath), 'running background task restored');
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
    assert.equal(hasAdjacentUserMessages(postCompactReq2.messages), false);
    const wsMessages2 = internalContextTexts(postCompactReq2 as ModelRequest).filter(t =>
      t.includes('<working-state '),
    );
    assert.equal(wsMessages2.length, 1, 'idempotent per compaction entry ID (no duplication)');
    assert.ok(wsMessages2[0]!.includes(`compaction-id="${compactionId1}"`));
    // Post-compaction working-state is anchored and pinned at the compaction head so subsequent
    // turns repeat the entire prior request prefix byte-for-byte (preserving provider prompt caches).
    assert.deepEqual(
      postCompactReq2.messages.slice(0, postCompactReq1.messages.length),
      postCompactReq1.messages,
      'post-compaction message prefix must stay byte-for-byte identical across turns',
    );
    assert.ok(
      !JSON.stringify(postCompactReq2.messages.at(-1)).includes('<working-state '),
      'trailing user message must not be mutated with moving working-state reminder',
    );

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
    await until(() => ctx.use('task').listTasks(conversationId)[0]?.status === 'completed');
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
    assert.equal(hasAdjacentUserMessages(afterRestartReq.messages), false);
    const wsAfterRestart = internalContextTexts(afterRestartReq as ModelRequest).filter(t =>
      t.includes('<working-state '),
    );
    assert.equal(wsAfterRestart.length, 1, 'idempotent across restart');
    assert.ok(wsAfterRestart[0]!.includes(`compaction-id="${compactionId1}"`));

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
    assert.equal(hasAdjacentUserMessages(reqAfterSecond.messages), false);
    const wsAfterSecond = internalContextTexts(reqAfterSecond as ModelRequest).filter(t =>
      t.includes('<working-state '),
    );
    assert.equal(wsAfterSecond.length, 1);
    assert.ok(wsAfterSecond[0]!.includes(`compaction-id="${compactionId2}"`));
  } finally {
    releaseChild();
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
