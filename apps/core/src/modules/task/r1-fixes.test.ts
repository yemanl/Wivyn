import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  type ContextView,
  type EntryId,
  type EntryRecord,
  GenerationTask,
} from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT,
  defineModule,
  hook,
  type ModuleContext,
} from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';

function testGateway(
  handler: Parameters<typeof gateway>[0],
) {
  return gateway((body, response, request) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return handler(body, response, request);
  });
}
import { planNativeForkPoint } from './fork-history.js';
import {
  buildFinalAnswerPayload,
  isolateDryRunToolArgs,
  partitionMailboxMessagesForDelivery,
  renderInterAgentPlainText,
} from './helpers.js';
import { openTasksLedger, type MailboxMessageRecord } from './ledger.js';
import { resolveAgentTargetPath, validateTaskName } from './paths.js';
import { resolveSubagentModelAndThinking } from './schemas.js';
import { TurnWorkspaceManager, type WorkspaceLease } from './workspace.js';

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
    .join('');
}

function turnToolsOf<T extends { role: string }>(messages: readonly T[]): T[] {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  return messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
}

function makeFakeLease(projectCwd: string, mountPath: string, branch: string): WorkspaceLease {
  return {
    branch,
    workspaceHandle: `fake-handle-${branch}`,
    mountPath,
    projectCwd,
    warmStart: false,
    syncedFiles: 0,
    async finalize() {
      return { changedFiles: [], mergedFiles: [], conflictFiles: [], conflictDetails: [] };
    },
    async resetToCheckpoint() {
      return { workspaceHandle: `fake-handle-${branch}`, mountPath };
    },
    async release() {},
  };
}

test('H1: QueueOnly send_message arriving during final generation, yield, and afterRun NEVER starts an independent child turn', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h1-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let childPromptCalls = 0;
  let finalGenEntered!: () => void;
  const finalGenReady = new Promise<void>(r => { finalGenEntered = r; });
  let releaseFinalGen!: () => void;
  const finalGenGate = new Promise<void>(r => { releaseFinalGen = r; });

  let yieldEntered!: () => void;
  const yieldReady = new Promise<void>(r => { yieldEntered = r; });
  let releaseYield!: () => void;
  const yieldGate = new Promise<void>(r => { releaseYield = r; });

  let afterRunEntered!: () => void;
  const afterRunReady = new Promise<void>(r => { afterRunEntered = r; });
  let releaseAfterRun!: () => void;
  const afterRunGate = new Promise<void>(r => { releaseAfterRun = r; });

  let holdPhase: 'final' | 'yield' | 'afterRun' = 'final';
  const followupPrompts: string[] = [];

  const server = await testGateway(async (body, response) => {
    const msgs = body.messages;
    const lastUser = textOf([...msgs].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(msgs);

    if (lastUser.includes('CHILD_H1_FINAL')) {
      childPromptCalls++;
      finalGenEntered();
      await finalGenGate;
      response.end(streamed('FINAL_GEN_ANSWER'));
      return;
    }
    if (lastUser.includes('CHILD_H1_YIELD')) {
      childPromptCalls++;
      response.end(streamed('YIELD_ANSWER'));
      return;
    }
    if (lastUser.includes('CHILD_H1_AFTERRUN')) {
      childPromptCalls++;
      response.end(streamed('AFTERRUN_ANSWER'));
      return;
    }
    if (lastUser.includes('FOLLOWUP_H1_CHECK')) {
      followupPrompts.push(msgs.map(m => textOf(m.content)).join('\n'));
      response.end(streamed('FOLLOWUP_SEEN'));
      return;
    }

    if (lastUser.includes('SPAWN_H1_CASES')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h1-1',
            name: 'spawn_agent',
            arguments: { task_name: 'h1_final', message: 'CHILD_H1_FINAL', fork_turns: 'none' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        await finalGenReady;
        response.end(
          toolCalls({
            id: 'msg-h1-1',
            name: 'send_message',
            arguments: { target: '/root/h1_final', message: 'MSG_DURING_FINAL_GEN' },
          }),
        );
        return;
      }
      response.end(streamed('Parent done with final gen test.'));
      return;
    }

    if (lastUser.includes('SPAWN_H1_YIELD_CASE')) {
      if (tools.length === 0) {
        holdPhase = 'yield';
        response.end(
          toolCalls({
            id: 'sp-h1-2',
            name: 'spawn_agent',
            arguments: { task_name: 'h1_yield', message: 'CHILD_H1_YIELD', fork_turns: 'none' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        await yieldReady;
        response.end(
          toolCalls({
            id: 'msg-h1-2',
            name: 'send_message',
            arguments: { target: '/root/h1_yield', message: 'MSG_DURING_YIELD' },
          }),
        );
        return;
      }
      response.end(streamed('Parent done with yield test.'));
      return;
    }

    if (lastUser.includes('SPAWN_H1_AFTERRUN_CASE')) {
      if (tools.length === 0) {
        holdPhase = 'afterRun';
        response.end(
          toolCalls({
            id: 'sp-h1-3',
            name: 'spawn_agent',
            arguments: { task_name: 'h1_afterrun', message: 'CHILD_H1_AFTERRUN', fork_turns: 'none' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        await afterRunReady;
        response.end(
          toolCalls({
            id: 'msg-h1-3',
            name: 'send_message',
            arguments: { target: '/root/h1_afterrun', message: 'MSG_DURING_AFTERRUN' },
          }),
        );
        return;
      }
      response.end(streamed('Parent done with afterRun test.'));
      return;
    }

    if (lastUser.includes('SEND_FOLLOWUP_TO_FINAL')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-h1-1',
            name: 'followup_task',
            arguments: { target: '/root/h1_final', message: 'FOLLOWUP_H1_CHECK' },
          }),
        );
        return;
      }
      response.end(streamed('Followup sent.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => {
        ctx = c;
        return {
          name: 'h1-hook-probe',
          hooks: [
            hook(GenerationTask, {
              onYield: async (message) => {
                const txt = textOf(message.content);
                if (holdPhase === 'yield' && txt.includes('YIELD_ANSWER')) {
                  yieldEntered();
                  await yieldGate;
                }
                return undefined;
              },
              afterRun: async (_run, api) => {
                if (holdPhase === 'afterRun') {
                  const task = ctx.use('task').listTasks(await core.root()).find(r => r.taskName === 'h1_afterrun');
                  if (task && task.childNativeId === (api.conversationId as number)) {
                    afterRunEntered();
                    await afterRunGate;
                  }
                }
                return undefined;
              },
            }),
          ],
        };
      }),
    ],
  });
  t.after(() => core.close());

  const convId = await core.root();

  // 1. Arrival during final generation
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H1_CASES' }),
  );
  await settled(core, convId);
  releaseFinalGen();
  await until(() => ctx.use('task').listTasks(convId).find(r => r.taskName === 'h1_final')?.status === 'completed');
  await settled(core, convId);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(childPromptCalls, 1, 'QueueOnly during final generation must NOT trigger a second child run');

  // Verify the queued message IS delivered on the next explicit followup_task
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SEND_FOLLOWUP_TO_FINAL' }),
  );
  await until(() => followupPrompts.length === 1);
  await settled(core, convId);
  assert.ok(followupPrompts[0]!.includes('MSG_DURING_FINAL_GEN'), 'queued message must be bundled into next followup_task');

  // 2. Arrival during yield
  const callsBeforeYield = childPromptCalls;
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H1_YIELD_CASE' }),
  );
  await settled(core, convId);
  releaseYield();
  await until(() => ctx.use('task').listTasks(convId).find(r => r.taskName === 'h1_yield')?.status === 'completed');
  await settled(core, convId);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(childPromptCalls, callsBeforeYield + 1, 'QueueOnly during yield must NOT trigger a second child run');

  // 3. Arrival during afterRun
  const callsBeforeAfterRun = childPromptCalls;
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H1_AFTERRUN_CASE' }),
  );
  await settled(core, convId);
  releaseAfterRun();
  await until(() => ctx.use('task').listTasks(convId).find(r => r.taskName === 'h1_afterrun')?.status === 'completed');
  await settled(core, convId);
  await new Promise(r => setTimeout(r, 150));
  assert.equal(childPromptCalls, callsBeforeAfterRun + 1, 'QueueOnly during afterRun must NOT trigger a second child run');
});

test('H2 + M6: persisted immutable delivery batches prevent duplicate wake delivery after crash and replay exact initial NEW_TASK envelope', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h2-m6-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const wakeBodies: string[] = [];
  const childInitPrompts: string[] = [];
  const server = await testGateway((body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    if (lastUser.includes('INIT_M6_TASK')) {
      childInitPrompts.push(lastUser);
      response.end(streamed('M6_CHILD_DONE'));
      return;
    }
    if (lastUser.includes('Message Type: FINAL_ANSWER')) {
      wakeBodies.push(lastUser);
      response.end(streamed('Parent ack.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h2-1' }; })],
  });
  const convId = await core.root();
  const agentA = randomUUID();
  const agentB = randomUUID();
  const msgA = randomUUID();
  const msgB = randomUUID();
  const batchSubId = randomUUID();
  const m6AgentId = randomUUID();
  const m6ChildReqId = randomUUID();

  // Pre-admit batchSubId directly into Pi Conversations BEFORE simulating crash (Pi accepted, SQLite batch still 'pending'!).
  const origRendered = 'Message Type: FINAL_ANSWER\nTask name: alpha\nSender: /root/alpha\nPayload:\nALPHA_ONCE_ONLY';
  await ctx1.use('conversations').admitInternalReport({
    conversationId: convId,
    requestId: batchSubId,
    message: origRendered,
    report: { taskId: agentA, status: 'finished', kind: 'subagent', description: 'alpha' },
  });
  await settled(core, convId);
  assert.equal(wakeBodies.length, 1);

  // Create a real child conversation for M6 crash-before-submit test
  const parentHandle = await ctx1.use('conversations').resolve(convId);
  const parentAgent = await parentHandle.agent(BACKGROUND_CONTEXT);
  let m6ChildConvId = '';
  const m6Child = await ctx1.harness().createConversation(
    {
      ownership: { kind: 'ownerless' },
      agent: {
        ...(parentAgent.model ? { model: parentAgent.model } : {}),
        thinkingLevel: 'off',
      },
      init: async (tx, native) => {
        m6ChildConvId = await ctx1.use('conversations').child(tx, native, {
          parent: convId,
          title: 'm6 child',
          requestId: m6ChildReqId,
          message: 'INIT_M6_TASK',
          backgroundTaskId: m6AgentId,
        });
      },
    },
    BACKGROUND_CONTEXT,
  );
  const m6ChildNativeId = m6Child.id as number;
  await core.close();

  // Inject:
  // 1) H2 crash state: pending parent_wake batch for msgA whose submission_id is ALREADY in Pi + brand-new msgB!
  // 2) M6 crash state: pending_init child whose persisted child_turn batch holds the exact inherited-context + NEW_TASK envelope!
  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  const db = new DatabaseSync(dbPath);
  for (const [id, name] of [[agentA, 'alpha'], [agentB, 'beta']] as const) {
    db.prepare(
      `INSERT INTO subagents (
        id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
        parent_planning, workspace_mode, delegated_task, delegated_request_id,
        parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
        description, prompt, status, last_idle_status, last_agent_message, result_summary,
        turn_count, report_request_id, reported_at, cleanup_pending, interrupt_pending, initialized, retired,
        created_at, started_at, ended_at
      ) VALUES (?, ?, ?, ?, '/root', ?, 0, 'shared', 'P', ?, NULL, 'owner', NULL, NULL, ?, ?, 'P', 'completed', 'completed', 'DONE', 'DONE', 1, ?, NULL, 0, 0, 1, 0, 1000, 1010, 1020)`,
    ).run(id, convId, convId, `/root/${name}`, name, randomUUID(), randomUUID(), name, randomUUID());
  }
  db.prepare(
    `INSERT INTO subagent_mailbox (
      message_id, tree_id, recipient_agent_id, recipient_path, sender_agent_id, sender_path,
      kind, body, trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
      provenance_json, delivered_at, submission_id, created_at
    ) VALUES (?, ?, ?, '/root', ?, '/root/alpha', 'FINAL_ANSWER', 'ALPHA_ONCE_ONLY', 0, 1, 1, NULL, ?, NULL, NULL, 1020)`,
  ).run(msgA, convId, convId, agentA, JSON.stringify({ taskId: agentA, status: 'finished', kind: 'subagent', description: 'alpha' }));
  db.prepare(
    `INSERT INTO subagent_mailbox (
      message_id, tree_id, recipient_agent_id, recipient_path, sender_agent_id, sender_path,
      kind, body, trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
      provenance_json, delivered_at, submission_id, created_at
    ) VALUES (?, ?, ?, '/root', ?, '/root/beta', 'FINAL_ANSWER', 'BETA_NEW_ARRIVAL', 0, 1, 1, NULL, ?, NULL, NULL, 1025)`,
  ).run(msgB, convId, convId, agentB, JSON.stringify({ taskId: agentB, status: 'finished', kind: 'subagent', description: 'beta' }));
  db.prepare(
    `INSERT INTO subagent_mailbox_batches (
      batch_id, tree_id, recipient_agent_id, delivery_kind, submission_id,
      message_ids_json, rendered_payload, report_meta_json, status, created_at, delivered_at
    ) VALUES (?, ?, ?, 'parent_wake', ?, ?, ?, NULL, 'pending', 1021, NULL)`,
  ).run(randomUUID(), convId, convId, batchSubId, JSON.stringify([msgA]), origRendered);

  // M6 pending_init child with persisted exact envelope batch
  const m6InitMsgId = randomUUID();
  const m6Envelope =
    '[Inherited parent context]\nAct strictly on your own delegated task below.\n\nMessage Type: NEW_TASK\nTask name: m6_worker\nSender: /root\nPayload:\nINIT_M6_TASK';
  db.prepare(
    `INSERT INTO subagents (
      id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
      parent_planning, workspace_mode, delegated_task, delegated_request_id,
      parent_request_id, outreach_origin, child_conversation_id, child_native_id, child_request_id,
      description, prompt, status, turn_count, report_request_id, cleanup_pending, interrupt_pending, initialized, retired,
      created_at
    ) VALUES (?, ?, ?, '/root/m6_worker', '/root', 'm6_worker', 0, 'shared', 'INIT_M6_TASK', ?, NULL, 'owner', ?, ?, ?, 'm6', 'INIT_M6_TASK', 'pending_init', 1, ?, 0, 0, 0, 0, 1030)`,
  ).run(m6AgentId, convId, convId, m6ChildReqId, m6ChildConvId, m6ChildNativeId, m6ChildReqId, randomUUID());
  db.prepare(
    `INSERT INTO subagent_mailbox (
      message_id, tree_id, recipient_agent_id, recipient_path, sender_agent_id, sender_path,
      kind, body, trigger_turn, wake_parent, subagent_turn_number, origin_request_id,
      provenance_json, delivered_at, submission_id, created_at
    ) VALUES (?, ?, ?, '/root/m6_worker', ?, '/root', 'NEW_TASK', 'INIT_M6_TASK', 1, 0, 1, NULL, ?, NULL, ?, 1030)`,
  ).run(m6InitMsgId, convId, m6AgentId, convId, JSON.stringify({ taskId: m6AgentId, status: 'finished', kind: 'subagent', description: 'm6' }), m6ChildReqId);
  db.prepare(
    `INSERT INTO subagent_mailbox_batches (
      batch_id, tree_id, recipient_agent_id, delivery_kind, submission_id,
      message_ids_json, rendered_payload, report_meta_json, status, created_at, delivered_at
    ) VALUES (?, ?, ?, 'child_turn', ?, ?, ?, NULL, 'pending', 1030, NULL)`,
  ).run(randomUUID(), convId, m6AgentId, m6ChildReqId, JSON.stringify([m6InitMsgId]), m6Envelope);
  db.close();

  // Reopen Core:
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h2-2' }; })],
  });
  t.after(() => core.close());

  await until(() => wakeBodies.some(b => b.includes('BETA_NEW_ARRIVAL')), 'beta did not wake parent');
  await until(() => ctx2.use('task').getTask(convId, m6AgentId)?.status === 'completed', 'm6 child did not recover');
  await settled(core, convId);

  // H2: ALPHA_ONCE_ONLY must appear EXACTLY ONCE (never re-submitted alongside BETA_NEW_ARRIVAL!)
  const alphaWakes = wakeBodies.filter(b => b.includes('ALPHA_ONCE_ONLY'));
  assert.equal(alphaWakes.length, 1, 'H2: already-admitted batch must NEVER be double-delivered on recovery');

  // M6: initial envelope preserved + initial mailbox row acknowledged
  assert.equal(childInitPrompts.length, 1);
  assert.ok(childInitPrompts[0]!.includes('[Inherited parent context]'), 'M6: inherited context warning preserved');
  assert.ok(childInitPrompts[0]!.includes('Message Type: NEW_TASK'), 'M6: NEW_TASK envelope preserved');
  const checkDb = new DatabaseSync(dbPath);
  const m6Mail = checkDb.prepare('SELECT delivered_at FROM subagent_mailbox WHERE message_id = ?').get(m6InitMsgId) as { delivered_at: number | null };
  checkDb.close();
  assert.ok(m6Mail.delivered_at !== null, 'M6: initial mailbox entry must be acknowledged on recovery');
});

test('H3: cancelled originating request suppresses parent wake durably across restart while ordinary answered turn wakes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h3-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let parentHoldStarted!: () => void;
  const parentHeld = new Promise<void>(r => { parentHoldStarted = r; });
  let releaseChildCancelled!: () => void;
  const childCancelledGate = new Promise<void>(r => { releaseChildCancelled = r; });
  let childCancelledStarted!: () => void;
  const childCancelledReady = new Promise<void>(r => { childCancelledStarted = r; });

  const wakeBodies: string[] = [];
  const server = await testGateway(async (body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(body.messages);

    if (lastUser.includes('CHILD_OF_CANCELLED')) {
      childCancelledStarted();
      await childCancelledGate;
      response.end(streamed('FROM_CANCELLED_ORIGIN'));
      return;
    }
    if (lastUser.includes('CHILD_OF_ANSWERED')) {
      response.end(streamed('FROM_LEGIT_ANSWERED_ORIGIN'));
      return;
    }
    if (lastUser.includes('Message Type: FINAL_ANSWER')) {
      wakeBodies.push(lastUser);
      response.end(streamed('Parent ack.'));
      return;
    }
    if (lastUser.includes('TURN_TO_CANCEL')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-cancel',
            name: 'spawn_agent',
            arguments: { task_name: 'from_cancelled', message: 'CHILD_OF_CANCELLED', fork_turns: 'none' },
          }),
        );
        return;
      }
      parentHoldStarted();
      response.write(chunk({ role: 'assistant', content: 'working until cancelled...' }, null));
      return;
    }
    if (lastUser.includes('ORDINARY_TURN')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-ok',
            name: 'spawn_agent',
            arguments: { task_name: 'from_answered', message: 'CHILD_OF_ANSWERED', fork_turns: 'none' },
          }),
        );
        return;
      }
      response.end(streamed('Ordinary reply before background finishes.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-h3' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  const cancelledReqId = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: cancelledReqId, message: 'TURN_TO_CANCEL' }),
  );
  await Promise.all([parentHeld, childCancelledReady]);
  await core.conversations.cancel({ conversationId: convId, requestId: cancelledReqId });
  await settled(core, convId);

  // Now release the child spawned during the cancelled turn -> its FINAL_ANSWER MUST be suppressed!
  releaseChildCancelled();
  await until(() => ctx.use('task').listTasks(convId).find(r => r.taskName === 'from_cancelled')?.status === 'completed');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(
    wakeBodies.some(b => b.includes('FROM_CANCELLED_ORIGIN')),
    false,
    'H3: child spawned under a cancelled request must NOT wake parent',
  );

  // Verify legitimate background work spawned during an ordinary answered parent turn DOES wake parent!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'ORDINARY_TURN' }),
  );
  await until(() => wakeBodies.some(b => b.includes('FROM_LEGIT_ANSWERED_ORIGIN')), 'H3: legitimate background work must wake parent');
  await settled(core, convId);
});

test('H4: failed interrupt keeps interrupt_pending, retains active slot, rejects followup_task, and recovers on retry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let childEntered!: () => void;
  const childReady = new Promise<void>(r => { childEntered = r; });
  const interruptResults: string[] = [];
  const followupResults: string[] = [];

  const server = await testGateway(async (body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(body.messages);

    if (lastUser.includes('H4_HANG_CHILD')) {
      childEntered();
      response.write(chunk({ role: 'assistant', content: 'still working...' }, null));
      return;
    }
    if (lastUser.includes('H4_FOLLOWUP_OK')) {
      response.end(streamed('H4_RECOVERED_FOLLOWUP'));
      return;
    }
    if (lastUser.includes('START_H4')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h4',
            name: 'spawn_agent',
            arguments: { task_name: 'h4_worker', message: 'H4_HANG_CHILD', fork_turns: 'none' },
          }),
        );
        return;
      }
      response.end(streamed('Spawned.'));
      return;
    }
    if (lastUser.includes('TRY_INTERRUPT_H4')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'int-h4', name: 'interrupt_agent', arguments: { target: '/root/h4_worker' } }));
        return;
      }
      interruptResults.push(textOf(tools[0]!.content));
      response.end(streamed('Interrupt attempted.'));
      return;
    }
    if (lastUser.includes('TRY_FOLLOWUP_H4')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-h4',
            name: 'followup_task',
            arguments: { target: '/root/h4_worker', message: 'H4_FOLLOWUP_OK' },
          }),
        );
        return;
      }
      followupResults.push(textOf(tools[0]!.content));
      response.end(streamed('Followup attempted.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-h4' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'START_H4' }),
  );
  await Promise.all([settled(core, convId), childReady]);

  // Inject failure in processes.killForChild so interrupt cannot confirm cleanup!
  const origKill = ctx.use('processes').killForChild.bind(ctx.use('processes'));
  let failKill = true;
  t.mock.method(ctx.use('processes'), 'killForChild', async (childId: string) => {
    if (failKill) throw new Error('simulated_kill_failure');
    return origKill(childId);
  });

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TRY_INTERRUPT_H4' }),
  );
  await settled(core, convId);
  assert.match(interruptResults[0] ?? '', /Failed to interrupt|simulated_kill_failure/i, 'H4: failed interrupt must surface error');

  const duringFail = ctx.use('task').listTasks(convId)[0]!;
  assert.equal(duringFail.interruptPending, true, 'H4: interrupt_pending must remain set until cleanup succeeds');
  assert.notEqual(duringFail.status, 'interrupted', 'H4: status must NOT transition to interrupted on failed abort/kill');

  // followup_task MUST be rejected while interrupt_pending = 1
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TRY_FOLLOWUP_H4' }),
  );
  await settled(core, convId);
  assert.match(followupResults[0] ?? '', /interruption is still draining/i, 'H4: followup_task must be rejected while interrupt_pending');

  // Now allow killForChild to succeed -> retry interrupt completes cleanly and followup_task succeeds!
  failKill = false;
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TRY_INTERRUPT_H4' }),
  );
  await settled(core, convId);
  const afterSuccess = ctx.use('task').listTasks(convId)[0]!;
  assert.equal(afterSuccess.interruptPending, false);
  assert.equal(afterSuccess.status, 'interrupted');

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TRY_FOLLOWUP_H4' }),
  );
  await until(() => ctx.use('task').listTasks(convId)[0]?.lastAgentMessage === 'H4_RECOVERED_FOLLOWUP');
  await settled(core, convId);
});

test('H5: shared-workspace child shell edits (BOTH successful AND failed commands) enter completion evidence and invalidate parent verification', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h5-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'app.ts'), 'export const v = 1;\n');
  await writeFile(join(projectDir, 'check.mjs'), 'process.exit(0);\n');

  const server = await testGateway((body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(body.messages);

    if (lastUser.includes('CHILD_SHELL_OK')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sh-ok', name: 'bash', arguments: { command: 'echo "export const v = 2;" > app.ts' } }));
        return;
      }
      response.end(streamed('Shell edit ok.'));
      return;
    }
    if (lastUser.includes('CHILD_SHELL_FAIL')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sh-fail', name: 'bash', arguments: { command: 'echo "export const v = 3;" > app.ts && exit 1' } }));
        return;
      }
      response.end(streamed('Shell edit failed with exit 1.'));
      return;
    }
    if (lastUser.includes('PARENT_VERIFY_THEN_SHELL_OK') || lastUser.includes('PARENT_VERIFY_THEN_SHELL_FAIL')) {
      const isFail = lastUser.includes('FAIL');
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'p-check', name: 'bash', arguments: { command: 'node check.mjs' } }));
        return;
      }
      if (tools.length === 1) {
        response.end(
          toolCalls({
            id: 'p-spawn',
            name: 'spawn_agent',
            arguments: {
              task_name: isFail ? 'sh_fail_child' : 'sh_ok_child',
              message: isFail ? 'CHILD_SHELL_FAIL' : 'CHILD_SHELL_OK',
              fork_turns: 'none',
            },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        response.end(toolCalls({ id: 'p-wait', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-h5' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectDir });

  // Case A: successful shell redirection in shared-workspace child
  const reqOk = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqOk,
      message: 'PARENT_VERIFY_THEN_SHELL_OK: run `node check.mjs` and edit app.ts via subagent shell.',
    }),
  );
  await settled(core, convId);
  const evOk = await ctx.use('conversations').completionEvidence(convId, reqOk);
  assert.ok(evOk, 'evidence must exist for successful shell edit');
  assert.ok(evOk.filesEdited.some(f => f.path.endsWith('app.ts') && f.viaSubagent), 'H5: successful child shell edit must be in completion evidence');
  assert.equal(evOk.staleVerification, true, 'H5: successful child shell edit after parent verification must mark verification stale');

  // Case B: failed shell command that STILL mutated app.ts in shared-workspace child
  const reqFail = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqFail,
      message: 'PARENT_VERIFY_THEN_SHELL_FAIL: run `node check.mjs` and run failing shell mutation.',
    }),
  );
  await settled(core, convId);
  const evFail = await ctx.use('conversations').completionEvidence(convId, reqFail);
  assert.ok(evFail, 'evidence must exist for failed shell edit');
  assert.ok(evFail.filesEdited.some(f => f.path.endsWith('app.ts') && f.viaSubagent), 'H5: failed child shell edit with mutation must be in completion evidence');
  assert.equal(evFail.staleVerification, true, 'H5: failed child shell edit after parent verification must mark verification stale');
});

test('H6: dry_run shell, process_start, and Code Mode commands cannot mutate host project via absolute host paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-r1-h6-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  const fakeMount = join(root, 'data', 'modules', 'task', 'fake-mount');
  await mkdir(projectDir, { recursive: true });
  await mkdir(fakeMount, { recursive: true });
  await writeFile(join(projectDir, 'host.txt'), 'HOST_ORIGINAL\n');
  await writeFile(join(fakeMount, 'host.txt'), 'MOUNT_ORIGINAL\n');

  // Unit check: isolateDryRunToolArgs rewrites host paths and rejects escaping cwd/parent references
  const rewritten = isolateDryRunToolArgs(
    'bash',
    { command: `echo hacked > "${join(projectDir, 'host.txt')}"` },
    { projectCwd: projectDir, mountPath: fakeMount },
  );
  assert.equal(rewritten.ok, true);
  assert.ok((rewritten.args as { command: string }).command.includes(fakeMount));
  assert.ok(!(rewritten.args as { command: string }).command.includes(projectDir));

  const escapedCwd = isolateDryRunToolArgs(
    'process_start',
    { command: 'pwd', cwd: '/tmp' },
    { projectCwd: projectDir, mountPath: fakeMount },
  );
  assert.equal(escapedCwd.ok, false, 'H6: escaping cwd must fail explicitly');

  const tmpParentEscape = isolateDryRunToolArgs(
    'bash',
    { command: 'cd /tmp && echo hacked > proj-secret/host.txt' },
    { projectCwd: '/tmp/proj-secret', mountPath: fakeMount },
  );
  assert.equal(tmpParentEscape.ok, false, 'H6: /tmp parent-directory escape into host project must fail explicitly');

  // End-to-end check with direct bash, direct process_start, AND Code Mode nested tools.bash!
  t.mock.method(TurnWorkspaceManager.prototype, 'acquire', async () =>
    makeFakeLease(projectDir, fakeMount, 't-h6-branch'),
  );
  t.mock.method(TurnWorkspaceManager.prototype, 'isManagedMountPath', (cwd: string | null | undefined) =>
    Boolean(cwd && cwd.startsWith(fakeMount)),
  );

  const toolOutputs: string[] = [];
  const server = await testGateway((body, response) => {
    const lastUser = textOf([...body.messages].reverse().find(m => m.role === 'user')?.content);
    const tools = turnToolsOf(body.messages);

    if (lastUser.includes('H6_DRY_CHILD')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'h6-bash',
              name: 'bash',
              arguments: { command: `echo DIRECT_BASH > "${join(projectDir, 'host.txt')}"` },
            },
            {
              id: 'h6-proc',
              name: 'process_start',
              arguments: {
                command: `echo DIRECT_PROC > "${join(projectDir, 'proc.txt')}"`,
                cwd: projectDir,
              },
            },
            {
              id: 'h6-proc-escape',
              name: 'process_start',
              arguments: { command: 'pwd', cwd: root },
            },
            {
              id: 'h6-cm',
              name: 'codemode',
              arguments: {
                code: `return await tools.bash({ command: ${JSON.stringify(`echo CODEMODE_BASH > "${join(projectDir, 'cm.txt')}"`)} });`,
              },
            },
          ),
        );
        return;
      }
      for (const tmsg of tools) toolOutputs.push(textOf(tmsg.content));
      response.end(streamed('Dry run attempts done.'));
      return;
    }

    if (lastUser.includes('RUN_H6')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-h6',
            name: 'spawn_agent',
            arguments: { task_name: 'dry_guard', mode: 'dry_run', message: 'H6_DRY_CHILD', fork_turns: 'none' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'w-h6', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectDir });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'RUN_H6' }),
  );
  await settled(core, convId);

  // Host project MUST remain 100% untouched across direct bash, process_start, AND Code Mode!
  assert.equal(await readFile(join(projectDir, 'host.txt'), 'utf8'), 'HOST_ORIGINAL\n', 'H6: host.txt must not be mutated');
  await assert.rejects(readFile(join(projectDir, 'proc.txt'), 'utf8'), 'H6: host proc.txt must not be created');
  await assert.rejects(readFile(join(projectDir, 'cm.txt'), 'utf8'), 'H6: host cm.txt must not be created');

  // Mount received the isolated writes cleanly!
  assert.equal(await readFile(join(fakeMount, 'host.txt'), 'utf8'), 'DIRECT_BASH\n');
  assert.equal(await readFile(join(fakeMount, 'proc.txt'), 'utf8'), 'DIRECT_PROC\n');
  assert.equal(await readFile(join(fakeMount, 'cm.txt'), 'utf8'), 'CODEMODE_BASH\n');
  assert.ok(toolOutputs.some(out => /Dry-run isolation refused/i.test(out)), 'H6: escaping cwd must be explicitly refused');
});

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
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convM12, requestId: randomUUID(), message: 'OWNER_NEXT_TURN_M1' }),
  );
  await until(() => childPostToolMessages.length === 1, 'M2: busy child did not receive clarification promptly');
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
