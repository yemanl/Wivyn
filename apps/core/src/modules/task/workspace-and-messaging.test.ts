import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type {
  ContextView,
  EntryId,
  EntryRecord,
} from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import {
  defineModule,
  type ModuleContext,
} from '../../runtime/module.js';
import { openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { planNativeForkPoint } from './fork-history.js';
import {
  buildFinalAnswerPayload,
  partitionMailboxMessagesForDelivery,
  renderInterAgentPlainText,
} from './helpers.js';
import { openTasksLedger, type MailboxMessageRecord } from './ledger.js';
import { resolveAgentTargetPath, validateTaskName } from './paths.js';
import { resolveSubagentModelAndThinking } from './schemas.js';
import { testGateway, textOf, turnToolsOf, } from './r1-fixes-fixtures.js';


test('H7: concurrent followup+followup and spawn+followup under tree lock never exceed 3 active agents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h7-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdActive!: () => void;
  const activeGate = new Promise<void>(r => { holdActive = r; });
  const activeEntered = new Set<string>();
  const followupOutcomes: Array<Record<string, unknown>> = [];
  const mixedOutcomes: Array<Record<string, unknown>> = [];

  const server = await testGateway(async (body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(body.messages);

    for (const tag of ['HOLD_A', 'HOLD_B', 'HOLD_C', 'HOLD_D', 'HOLD_E']) {
      if (lastUser.includes(tag)) {
        activeEntered.add(tag);
        await activeGate;
        response.end(streamed(`${tag}_DONE`));
        return;
      }
    }
    if (lastUser.includes('QUICK_IDLE')) {
      response.end(streamed('QUICK_DONE'));
      return;
    }

    if (lastUser.includes('SETUP_IDLE_PAIR')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-i1', name: 'spawn_agent', arguments: { task_name: 'idle_1', message: 'QUICK_IDLE', fork_turns: 'none' } },
            { id: 'sp-i2', name: 'spawn_agent', arguments: { task_name: 'idle_2', message: 'QUICK_IDLE', fork_turns: 'none' } },
          ),
        );
        return;
      }
      response.end(streamed('Idle pair spawned.'));
      return;
    }

    if (lastUser.includes('RACE_FOLLOWUP_FOLLOWUP')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-r1', name: 'spawn_agent', arguments: { task_name: 'run_1', message: 'HOLD_A', fork_turns: 'none' } },
            { id: 'sp-r2', name: 'spawn_agent', arguments: { task_name: 'run_2', message: 'HOLD_B', fork_turns: 'none' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        // 2 running + 2 idle -> race TWO parallel followup_task calls simultaneously!
        response.end(
          toolCalls(
            { id: 'ft-race-1', name: 'followup_task', arguments: { target: '/root/idle_1', message: 'HOLD_C' } },
            { id: 'ft-race-2', name: 'followup_task', arguments: { target: '/root/idle_2', message: 'HOLD_D' } },
          ),
        );
        return;
      }
      for (const m of tools.slice(2)) {
        const txt = textOf(m.content);
        try { followupOutcomes.push(JSON.parse(txt) as Record<string, unknown>); }
        catch { followupOutcomes.push({ error: txt }); }
      }
      response.end(streamed('Race 1 done.'));
      return;
    }

    if (lastUser.includes('RACE_SPAWN_FOLLOWUP')) {
      if (tools.length === 0) {
        const targetMatch = lastUser.match(/TARGET:(\/root\/idle_[12])/);
        const targetPath = targetMatch?.[1] ?? '/root/idle_2';
        // 2 running + 1 idle remaining -> race spawn_agent + followup_task simultaneously!
        response.end(
          toolCalls(
            { id: 'sp-race', name: 'spawn_agent', arguments: { task_name: 'run_3', message: 'HOLD_E', fork_turns: 'none' } },
            { id: 'ft-race-3', name: 'followup_task', arguments: { target: targetPath, message: 'HOLD_D' } },
          ),
        );
        return;
      }
      for (const m of tools) {
        const txt = textOf(m.content);
        try { mixedOutcomes.push(JSON.parse(txt) as Record<string, unknown>); }
        catch { mixedOutcomes.push({ error: txt }); }
      }
      response.end(streamed('Race 2 done.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-h7' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SETUP_IDLE_PAIR' }),
  );
  await until(() => ctx.use('task').listTasks(convId).filter(r => r.status === 'completed').length === 2);
  await settled(core, convId);

  // Race 1: parallel followup_task + followup_task with 2 active -> max 3 active!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'RACE_FOLLOWUP_FOLLOWUP' }),
  );
  await settled(core, convId);
  const activeAfterRace1 = ctx.use('task').listTasks(convId).filter(r => r.status === 'running' || r.status === 'pending_init');
  assert.equal(activeAfterRace1.length, 3, 'H7: parallel followup+followup must never exceed 3 active agents');
  assert.equal(followupOutcomes.filter(o => o.ok === true).length, 1);
  assert.equal(followupOutcomes.filter(o => typeof o.error === 'string' && /concurrency limit/i.test(o.error)).length, 1);

  // Free 1 slot (stop run_1) so we have 2 active again, then race spawn_agent + followup_task against the still-idle child!
  const run1 = activeAfterRace1.find(r => r.taskName === 'run_1')!;
  await ctx.use('task').stopTask(convId, run1.id);
  const stillIdle = ctx
    .use('task')
    .listTasks(convId)
    .find(r => (r.taskName === 'idle_1' || r.taskName === 'idle_2') && r.status === 'completed')!;
  assert.ok(stillIdle, 'H7: one of idle_1/idle_2 must remain completed after Race 1');
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: `RACE_SPAWN_FOLLOWUP TARGET:${stillIdle.agentPath}`,
    }),
  );
  await settled(core, convId);
  const activeAfterRace2 = ctx.use('task').listTasks(convId).filter(r => r.status === 'running' || r.status === 'pending_init');
  assert.ok(activeAfterRace2.length <= 3, 'H7: parallel spawn+followup must never exceed 3 active agents');
  assert.equal(mixedOutcomes.filter(o => typeof o.error === 'string' && /concurrency limit/i.test(o.error)).length, 1);

  holdActive();
  await until(() => ctx.use('task').listTasks(convId).every(r => r.status !== 'running' && r.status !== 'pending_init'));
  await settled(core, convId);
});

test('M1 + M2 + M3 + M4 + M5 + L1-L4: root drain, busy followup steer, coalesced provenance, chunking, fork pairing, and path/model/list validation', async t => {
  // L1: whitespace in path segments rejected
  assert.equal(validateTaskName(' bad').ok, false);
  assert.equal(validateTaskName('bad ').ok, false);
  assert.equal(validateTaskName('a b').ok, false);
  assert.equal(resolveAgentTargetPath('/root', '/root/ review').ok, false);
  assert.equal(resolveAgentTargetPath('/root', '/root/review').ok, true);

  // L2: explicit whitespace-only model rejected instead of falling back
  const wsModel = resolveSubagentModelAndThinking({ has: () => false } as unknown as ModuleContext, {
    requestedModel: '   ',
    parentModel: { provider: 'openai', modelId: 'gpt-5' },
    parentThinking: 'off',
  });
  assert.equal(wsModel.ok, false);

  // M4: 4,000-char accepted instruction NOT silently truncated by headers, and large batch splits cleanly
  const exact4k = 'A'.repeat(3_990) + 'TAIL_END_!';
  assert.equal(exact4k.length, 4_000);
  const rendered4k = renderInterAgentPlainText({
    kind: 'NEW_TASK',
    taskName: 'big_task',
    senderPath: '/root',
    payload: exact4k,
  });
  assert.ok(rendered4k.endsWith('TAIL_END_!'), 'M4: 4,000-char task must NOT be truncated by envelope header');

  const bigMessages: MailboxMessageRecord[] = Array.from({ length: 4 }, (_, i) => ({
    seq: i + 1,
    messageId: `msg-${i}`,
    treeId: 'tree-1',
    recipientAgentId: 'tree-1',
    recipientPath: '/root',
    senderAgentId: `agent-${i}`,
    senderPath: `/root/w_${i}`,
    kind: 'FINAL_ANSWER',
    body: buildFinalAnswerPayload({
      status: 'completed',
      answer: `AGENT_${i}_BODY_` + 'x'.repeat(3_000),
      workspaceReport: { stagedBranch: `t-br-${i}`, stagedPreview: 'diff' },
    }),
    triggerTurn: false,
    wakeParent: true,
    subagentTurnNumber: 1,
    originRequestId: null,
    provenanceJson: '{}',
    deliveredAt: null,
    submissionId: null,
    createdAt: 1000 + i,
  }));
  const chunks = partitionMailboxMessagesForDelivery(bigMessages, 8_000);
  assert.ok(chunks.length >= 2, 'M4: oversized batch must split into multiple independent deliveries');
  const allRendered = chunks.map(c => c.rendered).join('\n');
  for (let i = 0; i < 4; i++) {
    assert.ok(allRendered.includes(`t-br-${i}`), `M4: stagedBranch t-br-${i} must be preserved without truncation`);
  }

  // M5: planNativeForkPoint asymmetric child_retention: false after compaction (BOTH directions!)
  const makeEntry = (id: number, kind: string, model: EntryRecord['model'], data?: Record<string, unknown>): EntryRecord =>
    ({ id: id as EntryId, kind, model, data } as unknown as EntryRecord);
  const viewAsymmetric: ContextView = {
    head: undefined,
    entries: [
      makeEntry(10, 'pi.compaction', [{ role: 'user', content: 'Compacted summary', timestamp: 1 }]),
      // Orphaned post-compaction tool result (its assistant call was compacted away!)
      makeEntry(11, 'pi.tool-result', [{ role: 'toolResult', toolCallId: 'orphan-0', toolName: 'read', content: [{ type: 'text', text: 'old' }], isError: false, timestamp: 2 }]),
      // Case 1: assistant marked child_retention: false, result retained -> BOTH omitted!
      makeEntry(12, 'pi.assistant', [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }], stopReason: 'toolUse', timestamp: 3 } as never], { child_retention: false }),
      makeEntry(13, 'pi.tool-result', [{ role: 'toolResult', toolCallId: 'call-1', toolName: 'read', content: [{ type: 'text', text: 'res1' }], isError: false, timestamp: 4 }]),
      // Case 2: assistant retained with TWO calls, one result marked child_retention: false -> ENTIRE group (14, 15, 16) omitted!
      makeEntry(14, 'pi.assistant', [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call-2a', name: 'read', arguments: {} }, { type: 'toolCall', id: 'call-2b', name: 'read', arguments: {} }], stopReason: 'toolUse', timestamp: 5 } as never]),
      makeEntry(15, 'pi.tool-result', [{ role: 'toolResult', toolCallId: 'call-2a', toolName: 'read', content: [{ type: 'text', text: 'res2a' }], isError: false, timestamp: 6 }], { child_retention: false }),
      makeEntry(16, 'pi.tool-result', [{ role: 'toolResult', toolCallId: 'call-2b', toolName: 'read', content: [{ type: 'text', text: 'res2b' }], isError: false, timestamp: 7 }]),
      // Clean retained assistant turn
      makeEntry(17, 'pi.assistant', [{ role: 'assistant', content: [{ type: 'text', text: 'Balanced final' }], stopReason: 'stop', timestamp: 8 } as never]),
    ],
    contributions: [
      [{ role: 'user', content: 'Compacted summary', timestamp: 1 }],
      [{ role: 'toolResult', toolCallId: 'orphan-0', toolName: 'read', content: [{ type: 'text', text: 'old' }], isError: false, timestamp: 2 }],
      [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }], stopReason: 'toolUse', timestamp: 3 } as never],
      [{ role: 'toolResult', toolCallId: 'call-1', toolName: 'read', content: [{ type: 'text', text: 'res1' }], isError: false, timestamp: 4 }],
      [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call-2a', name: 'read', arguments: {} }, { type: 'toolCall', id: 'call-2b', name: 'read', arguments: {} }], stopReason: 'toolUse', timestamp: 5 } as never],
      [{ role: 'toolResult', toolCallId: 'call-2a', toolName: 'read', content: [{ type: 'text', text: 'res2a' }], isError: false, timestamp: 6 }],
      [{ role: 'toolResult', toolCallId: 'call-2b', toolName: 'read', content: [{ type: 'text', text: 'res2b' }], isError: false, timestamp: 7 }],
      [{ role: 'assistant', content: [{ type: 'text', text: 'Balanced final' }], stopReason: 'stop', timestamp: 8 } as never],
    ],
    messages: [],
  };
  const planned = planNativeForkPoint(viewAsymmetric);
  assert.equal(planned.forkAtEntryId, 17);
  assert.deepEqual(planned.omitEntryIds, [11, 12, 13, 14, 15, 16], 'M5: asymmetric retention & post-compaction orphans must omit complete tool-call groups');

  // L3 + M3: SQL prefix filtering past 200 historical agents & multi-contributor taskIdsForReport
  const ledgerDir = await mkdtemp(join(tmpdir(), 'wivyn-r1-l3-'));
  t.after(() => rm(ledgerDir, { recursive: true, force: true }));
  let clock = 1_000;
  const ledger = await openTasksLedger(ledgerDir, () => ++clock);
  t.after(() => ledger.close());
  for (let i = 0; i < 210; i++) {
    const id = `agent-${i}`;
    ledger.insertPending({
      id,
      treeId: 'tree-big',
      ownerConversationId: 'tree-big',
      agentPath: `/root/hist_${i}`,
      taskName: `hist_${i}`,
      parentPlanning: false,
      workspaceMode: 'shared',
      delegatedTask: 'task',
      delegatedRequestId: `req-${i}`,
      childRequestId: `req-${i}`,
      description: 'desc',
      prompt: 'task',
    });
    if (i < 209) {
      ledger.markRunning(id);
      ledger.markInterrupted(id);
    }
  }
  const exactLatest = ledger.listByTree('tree-big', { pathPrefix: '/root/hist_209' });
  assert.equal(exactLatest.length, 1, 'L3: SQL prefix filter must find agent #209 past 200 historical rows');
  assert.equal(exactLatest[0]!.agentPath, '/root/hist_209');
  const activeVisible = ledger.listByTree('tree-big');
  assert.equal(activeVisible[0]!.agentPath, '/root/hist_209', 'L3: active agents must sort first and stay visible');

  // M3: coalesced batch records ALL contributors and preserves individual finished vs failed statuses
  for (const messageId of ['m-a', 'm-b']) {
    ledger.enqueueMailboxMessage({
      messageId, treeId: 'tree-big', recipientAgentId: 'tree-big', recipientPath: '/root',
      senderAgentId: 'agent-0', senderPath: '/root/hist_0', kind: 'FINAL_ANSWER', body: messageId,
      triggerTurn: false, wakeParent: true, provenanceJson: '{}',
    });
  }
  const batchReqId = randomUUID();
  ledger.createMailboxBatch({
    batchId: 'batch-m3',
    treeId: 'tree-big',
    recipientAgentId: 'tree-big',
    deliveryKind: 'parent_wake',
    submissionId: batchReqId,
    messageIds: ['m-a', 'm-b'],
    renderedPayload: 'coalesced',
    reportMeta: {
      taskId: 'agent-0',
      status: 'failed',
      kind: 'subagent',
      description: '2 subagent updates',
      contributors: [
        { messageId: 'm-a', agentId: 'agent-0', agentPath: '/root/hist_0', kind: 'FINAL_ANSWER', status: 'finished', turnNumber: 1 },
        { messageId: 'm-b', agentId: 'agent-1', agentPath: '/root/hist_1', kind: 'FINAL_ANSWER', status: 'failed', turnNumber: 1 },
      ],
    },
  });
  assert.throws(() => ledger.createMailboxBatch({
    batchId: 'overlap', treeId: 'tree-big', recipientAgentId: 'tree-big',
    deliveryKind: 'passive_write', submissionId: randomUUID(), messageIds: ['m-b'], renderedPayload: 'duplicate',
  }));
  assert.equal(ledger.listUndeliveredMailbox('tree-big', 'tree-big').length, 0);
  const contribIds = ledger.getTaskIdsByReportRequestId(batchReqId);
  assert.deepEqual(contribIds, ['agent-0', 'agent-1'], 'M3: reverse lookup must return ALL contributing agent IDs');
  const storedBatch = ledger.getMailboxBatchBySubmission(batchReqId)!;
  assert.equal(storedBatch.reportMeta?.contributors[0]?.status, 'finished');
  assert.equal(storedBatch.reportMeta?.contributors[1]?.status, 'failed');

  // M1: idle parent queued send_message is drained into next owner turn without waking idle parent
  const rootM1 = await mkdtemp(join(tmpdir(), 'wivyn-r1-m1-m2-'));
  t.after(() => rm(rootM1, { recursive: true, force: true }));
  let childToolEntered!: () => void;
  const childToolReady = new Promise<void>(r => { childToolEntered = r; });
  let releaseChildTool!: () => void;
  const childToolGate = new Promise<void>(r => { releaseChildTool = r; });
  const parentNextTurnMessages: string[] = [];
  const childPostToolMessages: string[] = [];

  const serverM12 = await testGateway(async (body, response) => {
    const msgs = body.messages;
    const allText = msgs.map(m => textOf(m.content)).join('\n');
    const lastUser = textOf([...msgs].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(msgs);
    const allTools = msgs.filter(m => m.role === 'tool');

    if (allText.includes('M1_SENDER')) {
      if (allTools.length === 0) {
        response.end(
          toolCalls({
            id: 'm1-send',
            name: 'send_message',
            arguments: { target: '/root', message: 'M1_QUEUED_FOR_NEXT_OWNER_TURN' },
          }),
        );
        return;
      }
      if (allTools.length === 1) {
        // Hold in wait_agent so M2 followup_task unblocks immediately!
        childToolEntered();
        response.end(toolCalls({ id: 'm2-wait', name: 'wait_agent', arguments: { timeout_ms: 5_000 } }));
        return;
      }
      childPostToolMessages.push(allText);
      await childToolGate;
      response.end(streamed('M2_STEERED_DONE'));
      return;
    }
    if (lastUser.includes('SPAWN_M1_M2')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-m12',
            name: 'spawn_agent',
            arguments: { task_name: 'm12_child', message: 'M1_SENDER', fork_turns: 'none' },
          }),
        );
        return;
      }
      response.end(streamed('Parent idle now.'));
      return;
    }
    if (lastUser.includes('OWNER_NEXT_TURN_M1')) {
      parentNextTurnMessages.push(msgs.map(m => textOf(m.content)).join('\n'));
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-m2',
            name: 'followup_task',
            arguments: { target: '/root/m12_child', message: 'M2_CLARIFICATION_STEER' },
          }),
        );
        return;
      }
      response.end(streamed('Owner turn saw queued note and sent clarification.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => serverM12.close());

  const followupOrigin = randomUUID();
  const coreM12 = await openCore(rootM1, { env: serverM12.env(), taskOptions: { minWaitTimeoutMs: 50 } });
  t.after(() => coreM12.close());
  const convM12 = await coreM12.root();

  await coreM12.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convM12, requestId: randomUUID(), message: 'SPAWN_M1_M2' }),
  );
  await Promise.all([settled(coreM12, convM12), childToolReady]);
  // Give wait_agent a moment to subscribe on the child
  await new Promise(r => setTimeout(r, 80));

  // Owner sends next ordinary turn -> M1 drains queued send_message BEFORE LLM sees owner turn,
  // AND parent sends M2 followup_task to busy child waiting in wait_agent -> wakes immediately!
  await coreM12.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convM12, requestId: followupOrigin, message: 'OWNER_NEXT_TURN_M1' }),
  );
  await until(() => childPostToolMessages.length === 1, 'M2: busy child did not receive clarification promptly');
  const db = new DatabaseSync(join(rootM1, 'data/modules/task/tasks.sqlite'));
  t.after(() => db.close());
  const joined = db.prepare("SELECT * FROM subagent_submissions WHERE kind='follow_up'").get();
  assert.equal(joined?.parent_request_id, followupOrigin);
  assert.equal(joined?.turn_number, 1);
  releaseChildTool();
  await settled(coreM12, convM12);

  assert.ok(
    parentNextTurnMessages[0]!.includes('M1_QUEUED_FOR_NEXT_OWNER_TURN'),
    'M1: queued root message must be visible on the next admitted owner turn',
  );
  assert.ok(
    childPostToolMessages[0]!.includes('M2_CLARIFICATION_STEER'),
    'M2: followup_task clarification must unblock busy child without waiting for timeout',
  );
});
