import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage, Message, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import {
  allItems,
  hasAdjacentUserMessages,
  internalContextTexts,
  lastUserText,
  type ModelRequest,
} from '../../testing/harness/support.js';
import { clearEligibleToolResults } from './clearing.js';
import {
  computeContextThresholds,
  estimateContextOccupancy,
  resolveEffectiveCompactionPolicy,
  shapeRequestMessages,
} from './policy.js';

import {
  userMsg,
  systemMsg,
  assistantToolCallMsg,
  toolResultMsg,
  bodyMessageText,
  runCompactionNow,
} from './test-support.js';

test('H6, M1, M2 & M6: rejects stale pre-compaction usage, handles backgroundTokens=0, ignores owner-forged markers, and avoids adjacent user -> user', () => {
  // M2: backgroundTokens === 0 yields backgroundAt: null (no invented background threshold)
  const noBgThresholds = computeContextThresholds(10_000, {
    enabled: true,
    reserveTokens: 1_000,
    keepRecentTokens: 2_000,
    backgroundTokens: 0,
  });
  assert.equal(noBgThresholds.blockingAt, 9_000);
  assert.equal(noBgThresholds.backgroundAt, null);
  assert.equal(noBgThresholds.clearingThresholdTokens, Math.floor(9_000 * 0.85));

  // M1: Stale pre-compaction assistant with huge usage (50,000) is rejected via trustedUsageMessageIndex: null AND via prefix timestamp!
  const staleAssistant: AssistantMessage = {
    ...assistantToolCallMsg([], 'old reply'),
    stopReason: 'stop',
    timestamp: 100,
    usage: {
      input: 48_000,
      output: 2_000,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 50_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const postCompactMsgs: Message[] = [
    systemMsg('Static system.'),
    userMsg('Compaction summary checkpoint', 500),
    staleAssistant,
    userMsg('Fresh post-compaction question', 600),
  ];
  assert.ok(
    estimateContextOccupancy(postCompactMsgs, { preCompactionAssistantCount: 1 }) < 500,
    'explicit preCompactionAssistantCount rejects stale pre-compaction usage',
  );
  assert.ok(
    estimateContextOccupancy(postCompactMsgs) < 500,
    'timestamp-monotonic fallback also rejects pre-compaction assistant usage',
  );

  // M6: Owner message quoting a <working-state marker MUST NOT suppress real notes.
  const ownerWithFakeMarkers: UserMessage = {
    role: 'user',
    content: [
      {
        type: 'text',
        text: `Discussing <context-budget band="normal"> and <working-state compaction-id="42"> ${'x'.repeat(30_000)}`,
      },
      { type: 'image', data: 'AQID', mimeType: 'image/png' },
    ],
    timestamp: 1_000,
  };
  const originalContentRef = ownerWithFakeMarkers.content;
  const shaped = shapeRequestMessages({
    messages: [systemMsg('Sys'), ownerWithFakeMarkers],
    thresholds: noBgThresholds,
    workingState: {
      compactionEntryId: 42,
      todos: [{ content: 'Real todo', status: 'in_progress' }],
      activePlan: null,
      tasks: [],
      processes: [],
      recentFiles: [],
      originalDelegation: null,
    },
    nowMs: 2_000,
  });

  // H6: Original user message was NOT mutated in place; image preserved; no adjacent user -> user!
  assert.equal(ownerWithFakeMarkers.content, originalContentRef);
  assert.equal(ownerWithFakeMarkers.content.length, 2);
  assert.equal(shaped.messages.length, 2, 'no adjacent user -> user');
  assert.ok((shaped.occupancyPercent ?? 0) >= 85, 'M6: occupancy remains accurately computed');
  assert.equal(shaped.workingStateReminderCount, 1);
  const lastMsg = shaped.messages.at(-1)!;
  assert.equal(lastMsg.role, 'user');
  assert.ok(Array.isArray(lastMsg.content) && lastMsg.content.length === 3);
  assert.equal(lastMsg.content[1]?.type, 'image', 'owner image block preserved');
  const injected = lastMsg.content[2]?.type === 'text' ? lastMsg.content[2].text : '';
  assert.ok(injected.includes('<working-state compaction-id="42">'));
  assert.ok(!injected.includes('<context-budget'));

  // Calling shapeRequestMessages a second time on the ALREADY-SHAPED messages is idempotent (WeakMap provenance)
  const shapedAgain = shapeRequestMessages({
    messages: shaped.messages,
    thresholds: noBgThresholds,
    workingState: {
      compactionEntryId: 42,
      todos: [{ content: 'Real todo', status: 'in_progress' }],
      activePlan: null,
      tasks: [],
      processes: [],
      recentFiles: [],
      originalDelegation: null,
    },
    nowMs: 3_000,
  });
  assert.equal(shapedAgain.changed, false);
  assert.equal(shapedAgain.occupancyPercent, shaped.occupancyPercent);

  // H3: When trailing message is toolResult (parallel tools), attaches internal context to the
  // trailing toolResult so Google, Anthropic, and OpenAI image serialization never emit user -> user.
  const afterTools = shapeRequestMessages({
    messages: [
      systemMsg('Sys'),
      userMsg('Run parallel tools'),
      assistantToolCallMsg([
        { id: 't1', name: 'read', arguments: { path: 'a.ts' } },
        { id: 't2', name: 'read', arguments: { path: 'b.ts' } },
      ]),
      toolResultMsg('t1', 'read', 'a'),
      toolResultMsg('t2', 'read', 'b'),
    ],
    thresholds: null,
    workingState: {
      compactionEntryId: 55,
      todos: [{ content: 'Parallel todo', status: 'pending' }],
      activePlan: null,
      tasks: [],
      processes: [],
      recentFiles: [],
      originalDelegation: null,
    },
    nowMs: 4_000,
  });
  assert.equal(afterTools.messages.length, 5);
  const lastAfterTools = afterTools.messages.at(-1);
  assert.equal(lastAfterTools?.role, 'toolResult');
  assert.ok(
    lastAfterTools?.role === 'toolResult' &&
      lastAfterTools.content.some(
        b => b.type === 'text' && b.text.includes('<working-state compaction-id="55">'),
      ),
  );
  for (let i = 1; i < afterTools.messages.length; i++) {
    assert.ok(
      !(afterTools.messages[i - 1]!.role === 'user' && afterTools.messages[i]!.role === 'user'),
      'no adjacent user -> user after parallel tools',
    );
  }
});

test('H2, M7 & M8: queued followUp never leaks into active turn delegation, completed plans retire cleanly, and SQL task filter keeps old active tasks past 100 settled rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-h2-m7-m8-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'work.txt'), 'work file content\n');

  let ctx!: ModuleContext;
  let releaseToolTurn!: () => void;
  let markInToolTurn!: () => void;
  const inToolTurn = new Promise<void>(resolve => {
    markInToolTurn = resolve;
  });
  const toolGate = new Promise<void>(resolve => {
    releaseToolTurn = resolve;
  });
  const captured: ModelRequest[] = [];

  const server = await gateway(async (body, response) => {
    const bodyText = JSON.stringify(body.messages);
    if (bodyText.includes('Summarize a conversation so work can continue')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Compact checkpoint.'));
      return;
    }

    captured.push(body as ModelRequest);
    const req = body as ModelRequest;
    const latestOwner = lastUserText(req);
    const toolCount = req.messages.filter(m => m.role === 'tool').length;

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (latestOwner.includes('MAKE_PLAN_M7') && !bodyText.includes('"plan_ready"')) {
      response.end(
        toolCalls({
          id: 'plan-m7',
          name: 'plan_ready',
          arguments: {
            plan: 'RETIRE_ME_PLAN_M7_UNIQUE: finish step one.',
            steps: ['Finish step one'],
          },
        }),
      );
      return;
    }
    if (latestOwner.includes('COMPLETE_PLAN_M7') && !bodyText.includes('Finish step one')) {
      response.end(streamed('Done.'));
      return;
    }
    if (latestOwner.includes('COMPLETE_PLAN_M7') && !bodyText.includes('"todo_write"')) {
      response.end(
        toolCalls({
          id: 'todo-m7-done',
          name: 'todo_write',
          arguments: {
            todos: [{ content: 'Finish step one', status: 'completed' }],
          },
        }),
      );
      return;
    }
    if (latestOwner.includes('ACTIVE_TURN_A')) {
      if (toolCount === 0 || !bodyText.includes('"read-a-1"')) {
        response.end(toolCalls({ id: 'read-a-1', name: 'read', arguments: { path: 'work.txt' } }));
        return;
      }
      if (!bodyText.includes('"read-a-2"')) {
        markInToolTurn();
        await toolGate;
        response.end(toolCalls({ id: 'read-a-2', name: 'read', arguments: { path: 'work.txt' } }));
        return;
      }
      response.end(streamed('Active turn A done.'));
      return;
    }
    response.end(streamed('OK.'));
  });

  const captureModule = defineModule(c => {
    ctx = c;
    return { name: 'm9-h2-m7-m8-capture' };
  });

  const core = await openCore(root, { extra: [captureModule] });
  try {
    await core.models.save({
      gateway: {
        name: 'H2Gateway',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'synthetic',
        models: [{ id: 'h2-16k', contextWindow: 16_384, maxTokens: 1_024, reasoning: false, images: false }],
      },
      defaultModel: 'h2-16k',
      compaction: { enabled: false, thresholdPercent: 85 as const },
    });

    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    // M7: Hand in a plan, start executing it, complete all todos, then compact -> plan MUST be retired!
    await core.plan.set({ conversationId, on: true });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'MAKE_PLAN_M7',
      }),
    );
    await settled(core, conversationId);
    await core.plan.set({ conversationId, on: false });

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'COMPLETE_PLAN_M7',
      }),
    );
    await settled(core, conversationId);

    const native = await ctx.use('conversations').resolve(conversationId);
    const planAfterComplete = await ctx.use('plan').activePlan(native.id);
    assert.equal(planAfterComplete.text, null, 'M7: completing all todos durably retires the handed-in plan');

    // Push filler so conversation compacts cleanly.
    for (let i = 0; i < 5; i++) {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: `FILLER_${i} ${'pad '.repeat(450)}`,
        }),
      );
      await settled(core, conversationId);
    }
    await runCompactionNow(ctx.harness(), native);

    // H2: Start active turn A in the compacted conversation; while A is mid-turn, queue followUp B (unplaced)
    // AND submit a steer S; verify followUp B NEVER appears as A's Original Delegation!
    const followUpSecret = 'QUEUED_FOLLOWUP_B_MUST_NOT_LEAK_INTO_TURN_A';
    const turnAPromise = core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'ACTIVE_TURN_A',
      }),
    );
    await turnAPromise;
    await inToolTurn;

    const reqCountBeforeFollowUp = captured.length;
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: followUpSecret,
        mode: 'followUp',
      }),
    );
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'STEER_S_FOR_ACTIVE_TURN_A',
        mode: 'steer',
      }),
    );
    releaseToolTurn();
    await settled(core, conversationId);

    const requestsDuringA = captured.slice(reqCountBeforeFollowUp);
    const aSecondCall = requestsDuringA.find(r => JSON.stringify(r.messages).includes('read-a-2'));
    assert.ok(aSecondCall, 'captured follow-on request inside active turn A');
    const wsDuringA = internalContextTexts(aSecondCall).join('\n');
    assert.ok(
      !wsDuringA.includes(followUpSecret),
      'H2: unplaced queued followUp must NEVER appear in turn A',
    );
    assert.ok(
      !wsDuringA.includes('RETIRE_ME_PLAN_M7_UNIQUE'),
      'M7: retired plan must NOT appear after compaction',
    );
    assert.equal(hasAdjacentUserMessages(aSecondCall.messages), false, 'H6: no adjacent user -> user');

    // M8: Verify SQLite ledger filters active/unreported tasks BEFORE applying LIMIT even with >105 newer settled tasks!
    const { openTasksLedger } = await import('../task/ledger.js');
    const ledgerDir = join(root, 'm8-ledger');
    await mkdir(ledgerDir, { recursive: true });
    let tick = 1_000;
    const ledger = await openTasksLedger(ledgerDir, () => ++tick);
    try {
      const mkPending = (id: string, taskName: string, reqId: string, description: string, prompt: string) =>
        ledger.insertPending({
          id,
          ownerConversationId: 'conv-m8',
          agentPath: `/root/${taskName}`,
          taskName,
          parentPlanning: false,
          workspaceMode: 'shared',
          delegatedTask: prompt,
          delegatedRequestId: reqId,
          childRequestId: reqId,
          description,
          prompt,
        });
      const markDone = (id: string, summary: string) => {
        const row = ledger.get(id)!;
        ledger.completeTurnAndEnqueueMailbox({
          agentId: id,
          submissionId: row.childRequestId,
          turnNumber: row.turnCount,
          lastAgentMessage: summary,
          resultSummary: summary,
          mailboxMessageId: `msg-${id}`,
          mailboxBody: summary,
          provenanceJson: '{}',
          originRequestId: null,
        });
      };

      mkPending('old-running-task', 'old_running', 'cr-0', 'Old still-running task', 'keep running');
      ledger.markRunning('old-running-task');

      mkPending('old-unreported-task', 'old_unreported', 'cr-1', 'Old unreported finished task', 'done but unreported');
      markDone('old-unreported-task', 'summary');

      for (let i = 0; i < 120; i++) {
        const id = `settled-${i}`;
        mkPending(id, `settled_${i}`, `cr-s-${i}`, `Settled task ${i}`, 'done');
        markDone(id, 'ok');
        ledger.markReported(id);
      }

      const filtered = ledger.listActiveOrUnreportedByOwner('conv-m8');
      assert.equal(filtered.total, 2);
      assert.deepEqual(
        filtered.tasks.map(t => t.id).sort(),
        ['old-running-task', 'old-unreported-task'],
        'M8: old active/unreported tasks survive past 120 newer settled tasks',
      );
    } finally {
      ledger.close();
    }
  } finally {
    releaseToolTurn();
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M2 & M11: reported usage triggers clearing before default automatic compaction and observability shares preloaded entries cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-m2-auto-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    join(projectDir, 'big-log.txt'),
    `BIG_LOG_HEAD\n${'log entry line with detail\n'.repeat(350)}BIG_LOG_TAIL`,
  );
  await writeFile(
    join(projectDir, 'recent-log.txt'),
    `RECENT_LOG_HEAD\n${'recent payload line kept inside keepRecentTokens\n'.repeat(650)}RECENT_LOG_TAIL`,
  );

  const captured: ModelRequest[] = [];
  let compactionCalls = 0;
  let autoR2Sent = false;
  const server = await gateway((body, response) => {
    const req = body as ModelRequest;
    const text = JSON.stringify(req.messages);
    if (text.includes('Summarize a conversation so work can continue')) {
      compactionCalls++;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Auto compaction checkpoint.'));
      return;
    }
    captured.push(req);
    const prompt = lastUserText(req);
    const toolMsgs = req.messages.filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (prompt.includes('TRIGGER_AUTO_COMPACT')) {
      response.end(streamed('Post-auto-compaction answer.'));
      return;
    }
    if (toolMsgs.length === 0) {
      response.end(toolCalls({ id: 'auto-r1', name: 'read', arguments: { path: 'big-log.txt' } }));
      return;
    }
    if (!autoR2Sent) {
      autoR2Sent = true;
      // 32,768 window -> reserve 4,096, blockingAt 28,672, backgroundAt 24,576, default clearing midpoint = 26,624,
      // keepRecentTokens = 8,192. recent-log.txt (~9,800 tokens) fills keepRecentTokens so big-log.txt is eligible,
      // while usage 17,600 + recent-log.txt (~9,800) = ~27,400: above default clearing (26,624) and below blockingAt (28,672)!
      response.end(
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'auto-r2',
              type: 'function',
              function: { name: 'read', arguments: JSON.stringify({ path: 'recent-log.txt' }) },
            },
          ],
        }) +
          chunk({}, 'tool_calls') +
          `data: ${JSON.stringify({
            id: 'offline',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'offline',
            choices: [],
            usage: { prompt_tokens: 17_550, completion_tokens: 50, total_tokens: 17_600 },
          })}\n\n` +
          'data: [DONE]\n\n',
      );
      return;
    }
    // Report usage above blockingAt (28,672) on final answer so the NEXT turn triggers real automatic compaction!
    response.end(
      chunk({ role: 'assistant', content: 'Done with default thresholds.' }, null) +
        chunk({}, 'stop') +
        `data: ${JSON.stringify({
          id: 'offline',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'offline',
          choices: [],
          usage: { prompt_tokens: 29_000, completion_tokens: 100, total_tokens: 29_100 },
        })}\n\n` +
        'data: [DONE]\n\n',
    );
  });

  const core = await openCore(root, {});
  try {
    // Default automatic compaction enabled, NO policy override!
    await core.models.save({
      gateway: {
        name: 'AutoCompactionGw',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'synthetic',
        models: [
          { id: 'auto-32k', contextWindow: 32_768, maxTokens: 1_024, reasoning: false, images: false },
        ],
      },
      defaultModel: 'auto-32k',
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Read big-log.txt twice.',
      }),
    );
    await settled(core, conversationId);

    const clearingReq = captured.find(r => r.messages.filter(m => m.role === 'tool').length === 2);
    assert.ok(clearingReq, 'captured request with both tool results');
    const toolContents = clearingReq.messages
      .filter(m => m.role === 'tool')
      .map(m => bodyMessageText(m.content));
    assert.equal(toolContents.length, 2);
    assert.match(
      toolContents[0]!,
      /^\[cleared: read big-log\.txt \(\d+ chars\); full output at big-log\.txt\]$/,
      'M2: reported usage triggered clearing at default threshold before blocking compaction',
    );
    assert.ok(toolContents[1]!.includes('RECENT_LOG_HEAD'), 'recent tool result kept intact');

    // Next turn crosses blockingAt (28,672) and triggers real automatic compaction (if background compaction hasn't already)!
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'TRIGGER_AUTO_COMPACT',
      }),
    );
    await settled(core, conversationId);
    assert.ok(compactionCalls >= 1, 'real automatic compaction triggered at default threshold');

    // M11: observability.inspect works cleanly with shared preloaded entries after automatic compaction.
    const inspection = await core.observability.inspect({ conversationId });
    assert.ok(inspection.compactionCount >= 1);
    assert.equal(inspection.contextEngineering?.hasWorkingStateReminder, true);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M9 R2 H2 & L2: clearing stays monotonic without oscillation or double-counting across consecutive turns and restart, and untrusted [cleared: prefix cannot opt out', async () => {
  // L2: Large tool output starting with literal `[cleared: ` MUST NOT opt out of clearing.
  const spoofedCleared = clearEligibleToolResults(
    [
      systemMsg('Sys'),
      userMsg('Inspect log'),
      assistantToolCallMsg([{ id: 'l2-1', name: 'read', arguments: { path: 'log.txt' } }]),
      toolResultMsg('l2-1', 'read', `[cleared: fake prefix in user log] ${'L'.repeat(12_000)}`),
      userMsg(`Keep going ${'R'.repeat(600)}`),
    ],
    {
      clearingThresholdTokens: 500,
      keepRecentTokens: 100,
      minToolResultTokens: 2_000,
    },
  );
  assert.equal(spoofedCleared.clearedCount, 1, 'L2: untrusted [cleared: prefix must still be cleared');
  // Re-running on the ALREADY-cleared Core stub (WeakSet identity) does not double-clear.
  const reCleared = clearEligibleToolResults(spoofedCleared.messages, {
    clearingThresholdTokens: 1,
    keepRecentTokens: 0,
    minToolResultTokens: 1,
  });
  assert.equal(reCleared.clearedCount, 0, 'L2: Core-generated stub recognized by WeakSet identity');

  // H2 pure multi-step reproduction of the exact R2 table (32,768 window -> clearing at 26,624, blocking at 28,672)
  const thresholds = computeContextThresholds(32_768, resolveEffectiveCompactionPolicy(32_768, undefined));
  assert.equal(thresholds.clearingThresholdTokens, 26_624);
  assert.equal(thresholds.blockingAt, 28_672);

  const bigResult: ToolResultMessage = {
    ...toolResultMsg('h2-c1', 'read', 'X'.repeat(14_000)),
    timestamp: 10,
  };
  const assistantWithUsage = (promptTokens: number, ts: number): AssistantMessage => ({
    role: 'assistant',
    content: [{ type: 'text', text: 'Noted.' }],
    api: 'openai-completions',
    provider: 'test',
    model: 'test-32k',
    usage: {
      input: promptTokens,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: promptTokens + 50,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: ts,
  });

  const pinned = new Set<string>();
  const byAssistant = new Map<number, readonly string[]>();

  // Turn 1: reported 27,200 (prior unshaped) -> clears 1 (~3,983 saved) -> effective ~23,217
  // Place a recent non-clearable user message covering keepRecentTokens (8,192) before assistantWithUsage
  // so bigResult sits strictly outside keepRecentTokens while assistantWithUsage's reported 27,200 covers it.
  const msgs1: Message[] = [
    systemMsg('Sys'),
    userMsg('Read file', 1),
    {
      ...assistantToolCallMsg([{ id: 'h2-c1', name: 'read', arguments: { path: 'big.txt' } }]),
      timestamp: 2,
    },
    bigResult,
    userMsg(`Recent discussion ${'R'.repeat(30_000)}`, 15),
    assistantWithUsage(27_150, 20),
    userMsg('Next?', 30),
  ];
  const r1 = shapeRequestMessages({
    messages: msgs1,
    thresholds,
    nowMs: 31,
    clearingState: { pinnedClearedKeys: pinned, clearedKeysByAssistantIndex: byAssistant },
  });
  assert.equal(r1.clearedToolResults, 1, 'Turn 1 clears eligible result');
  assert.ok((r1.occupancyPercent ?? 0) >= 70 && (r1.occupancyPercent ?? 0) < 85);
  for (const k of r1.clearedKeys) pinned.add(k);
  byAssistant.set(r1.nextAssistantIndex, r1.clearedKeys);

  // Turn 2: provider reports 23,400 (which ALREADY excludes bigResult!).
  // Must keep bigResult cleared monotonically (clearedToolResults === 1) and NOT double-subtract!
  const msgs2: Message[] = [...msgs1, assistantWithUsage(23_350, 40), userMsg('Continue', 50)];
  const r2 = shapeRequestMessages({
    messages: msgs2,
    thresholds,
    nowMs: 51,
    clearingState: { pinnedClearedKeys: pinned, clearedKeysByAssistantIndex: byAssistant },
  });
  assert.equal(
    r2.clearedToolResults,
    1,
    'Turn 2 monotonically keeps cleared result cleared (no oscillation)',
  );
  assert.ok(
    r2.effectiveTokens >= 23_400 && r2.effectiveTokens <= 23_450,
    `Turn 2 effectiveTokens must stay ~23,400 (no double subtraction), got ${r2.effectiveTokens}`,
  );
  for (const k of r2.clearedKeys) pinned.add(k);
  byAssistant.set(r2.nextAssistantIndex, r2.clearedKeys);

  // Turn 3: provider reports 27,000 (with bigResult STILL cleared in Turn 2!).
  // Must keep bigResult cleared AND report effectiveTokens ~27,000 — NOT 23,017!
  const msgs3: Message[] = [...msgs2, assistantWithUsage(26_950, 60), userMsg('Final check', 70)];
  const r3 = shapeRequestMessages({
    messages: msgs3,
    thresholds,
    nowMs: 71,
    clearingState: { pinnedClearedKeys: pinned, clearedKeysByAssistantIndex: byAssistant },
  });
  assert.equal(r3.clearedToolResults, 1, 'Turn 3 still keeps cleared result cleared');
  assert.ok(
    r3.effectiveTokens >= 27_000 && r3.effectiveTokens <= 27_050,
    `Turn 3 effectiveTokens must stay ~27,000 (zero double-counting), got ${r3.effectiveTokens}`,
  );

  // End-to-end consecutive-request integration test with real openCore deriving provider usage
  // from the ACTUAL serialized shaped messages, INCLUDING across a full Core restart!
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m9-r2-h2-e2e-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'old-big.txt'), `OLD_BIG_HEAD\n${'A'.repeat(16_000)}\nOLD_BIG_TAIL`);
  await writeFile(join(projectDir, 'recent.txt'), `RECENT_HEAD\n${'B'.repeat(34_000)}\nRECENT_TAIL`);

  const captured: ModelRequest[] = [];
  let step = 0;
  // Derive synthetic provider prompt_tokens directly from the actual serialized shaped request bytes
  // (plus a fixed 10,000-token baseline so req3 crosses clearing threshold ~26,624, then drops below
  // 26,624 on req4 once old-big.txt is cleared, testing both non-oscillation and restart durability).
  const derivePromptTokens = (body: ModelRequest) =>
    10_000 + Math.ceil(JSON.stringify(body.messages).length / 3.5);

  const server = await gateway(async (body, response) => {
    const req = body as ModelRequest;
    captured.push(req);
    step++;
    const promptTokens = step > 3 ? 0 : derivePromptTokens(req);
    const completionTokens = step > 3 ? 0 : 60;
    const usageChunk = `data: ${JSON.stringify({
      id: 'offline',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'offline',
      choices: [],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    })}\n\n`;

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (step === 1) {
      response.end(
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'e2e-1',
              type: 'function',
              function: { name: 'read', arguments: '{"path":"old-big.txt"}' },
            },
          ],
        }) +
          chunk({}, 'tool_calls') +
          usageChunk +
          'data: [DONE]\n\n',
      );
      return;
    }
    if (step === 2) {
      response.end(
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'e2e-2',
              type: 'function',
              function: { name: 'read', arguments: '{"path":"recent.txt"}' },
            },
          ],
        }) +
          chunk({}, 'tool_calls') +
          usageChunk +
          'data: [DONE]\n\n',
      );
      return;
    }
    response.end(
      chunk({ role: 'assistant', content: `Ack step ${step}.` }, null) +
        chunk({}, 'stop') +
        usageChunk +
        'data: [DONE]\n\n',
    );
  });

  const modelConfig = {
    gateway: {
      name: 'H2StabilityGw',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: 'synthetic',
      models: [{ id: 'h2-32k', contextWindow: 32_768, maxTokens: 1_024, reasoning: false, images: false }],
    },
    defaultModel: 'h2-32k',
    compaction: { enabled: false, thresholdPercent: 85 as const },
  };

  let core = await openCore(root, {});
  try {
    await core.models.save(modelConfig);
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

    // Turn 1: reads old-big.txt + recent.txt; request #3 crosses clearing threshold and clears old-big.txt.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Read old-big.txt and recent.txt.',
      }),
    );
    await settled(core, conversationId);

    const req3 = captured[2]!;
    const req3Tool0 = bodyMessageText(req3.messages.filter(m => m.role === 'tool')[0]!.content);
    assert.match(req3Tool0, /^\[cleared: read old-big\.txt /, 'request #3 cleared old-big.txt');

    // Turn 2: provider usage on req3 ALREADY reflects the cleared request (so reported usage dropped!).
    // old-big.txt MUST stay cleared on req4 (zero oscillation!).
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Follow-up turn before restart.',
      }),
    );
    await settled(core, conversationId);

    const req4 = captured[3]!;
    const req4Tool0 = bodyMessageText(req4.messages.filter(m => m.role === 'tool')[0]!.content);
    assert.equal(req4Tool0, req3Tool0, 'Turn 2 keeps identical cleared stub (no oscillation / cache break)');

    const occupancy = async (req: ModelRequest) => {
      assert.deepEqual(
        internalContextTexts(req),
        [],
        'clearing does not inject occupancy into model requests',
      );
      const inspection = await core.observability.inspect({ conversationId });
      const diagnostics = inspection.contextEngineering;
      assert.ok(diagnostics);
      return diagnostics.effectiveTokens;
    };
    let previous = await occupancy(req4);
    assert.ok(previous >= derivePromptTokens(req3) + 60);
    // Keep using req3's reported usage past the 64-projection history.
    for (let i = 0; i < 66; i++) {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: 'Continue.',
        }),
      );
      await settled(core, conversationId);
      const current = await occupancy(captured.at(-1)!);
      assert.ok(current > previous, `occupancy dropped at ${i}: ${previous} -> ${current}`);
      previous = current;
    }

    // Full Core restart: reopen storage and verify clearing stays persisted and monotonic!
    await core.close();
    core = await openCore(root, {});

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Follow-up turn after restart.',
      }),
    );
    await settled(core, conversationId);

    const req5 = captured.at(-1)!;
    assert.ok((await occupancy(req5)) > previous, 'restart retains the trusted usage projection');
    const req5Tool0 = bodyMessageText(req5.messages.filter(m => m.role === 'tool')[0]!.content);
    assert.equal(req5Tool0, req3Tool0, 'Turn 3 after Core restart still keeps cleared stub monotonically');

    // Stored transcript still holds complete unmutated original old-big.txt content.
    const items = await allItems(core, conversationId);
    const oldReadItem = items.find(
      item => item.type === 'tool' && item.name === 'read' && item.output?.includes('OLD_BIG_TAIL'),
    );
    assert.ok(oldReadItem, 'stored transcript preserves original full old-big.txt output');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
