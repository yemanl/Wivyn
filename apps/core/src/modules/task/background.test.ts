import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  type ActivityEvent,
  errorCode,
  type ModelInput,
  SubmissionSchema,
  type TranscriptItem,
} from '@wivyn/protocol';
import type { EntryId, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, defineModule, defineTool, Type } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { Admissions, TASK_REPORT_ENTRY_KIND } from '../conversations/registry.js';
import { sameSubmission } from '../conversations/submit.js';
import type { ConversationsApi, InternalReportMeta, WorkingActivity } from '../conversations/types.js';
import type { MemoryApi } from '../memory/types.js';
import type { PulseApi } from '../pulse/types.js';
import type { TaskApi } from './index.js';
import { renderBackgroundTaskReport, renderLegacyBackgroundTaskReport } from './background.js';
import { openTasksLedger, reportRequestIdFor, type BackgroundTaskRecord } from './ledger.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

function submitInput(conversationId: string, message: string, requestId = randomUUID()) {
  return SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message });
}

function makeGate() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return { promise, open: resolve };
}

function extractTaskIds(text: string): string[] {
  return [
    ...text.matchAll(
      /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi,
    ),
  ].map(match => match[1]!);
}

function makeObserver() {
  let taskApi: TaskApi | undefined;
  let workingEvents: Array<{ conversationId: string; working: boolean }> = [];
  const module = defineModule(ctx => ({
    name: 'test-bg-observer',
    start() {
      taskApi = ctx.use('task');
      ctx.use('conversations').onWorking((conversationId, working) => {
        workingEvents.push({ conversationId, working });
      });
    },
  }));
  return {
    module,
    task: () => {
      assert.ok(taskApi, 'TaskApi not captured');
      return taskApi;
    },
    workingEvents: () => workingEvents,
    resetEvents: () => {
      workingEvents = [];
    },
  };
}

test('background dispatch returns before child finishes, list/get inspect it, and completion admits one report waking parent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-basic-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const childGate = makeGate();
  let childStarted = false;
  let inspectedTaskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_SLOW_1')) {
      childStarted = true;
      await childGate.promise;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Child finding: route is in index.ts'));
      return;
    }

    if (lastUser.includes('DISPATCH_BG_1')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_call_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Check repo routing',
              prompt: 'CHILD_SLOW_1',
              background: true,
            },
          }),
        );
        return;
      }
      const out = String(toolMsgs[0]!.content);
      inspectedTaskId = extractTaskIds(out)[0] ?? '';
      response.end(streamed(`Dispatched task ${inspectedTaskId}`));
      return;
    }

    if (lastUser.includes('CHECK_STATUS_1')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls(
            { id: 'list_1', name: 'task', arguments: { action: 'list' } },
            { id: 'get_1', name: 'task', arguments: { action: 'get', taskId: inspectedTaskId } },
          ),
        );
        return;
      }
      response.end(streamed('Checked status'));
      return;
    }

    if (lastUser.includes('[Background task finished')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Acknowledged background report.'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Default response'));
  });
  t.after(() => server.close());

  const observer = makeObserver();
  const core = await openCore(root, { env: server.env(), extra: [observer.module] });
  t.after(() => core.close());

  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_BG_1'));

  // Parent turn finishes while child is still blocked on childGate.
  const dispatchSnap = await settled(core, parentId);
  assert.ok(inspectedTaskId, 'expected taskId in dispatch output');
  await until(() => childStarted, 'child did not start');

  const dispatchTool = dispatchSnap.items.find(item => item.type === 'tool' && item.name === 'task');
  assert.ok(dispatchTool?.type === 'tool' && dispatchTool.status === 'done');
  assert.match(dispatchTool.output, new RegExp(inspectedTaskId));

  // Background child must not mark parent conversation as working.
  await until(async () => !(await core.conversations.list({})).working.includes(parentId));

  // Query status via list and get while child is still running.
  await core.conversations.submit(submitInput(parentId, 'CHECK_STATUS_1'));
  const statusSnap = await settled(core, parentId);
  const statusTools = statusSnap.items.filter(item => item.type === 'tool' && item.name === 'task');
  const listOut = statusTools.find(item => item.type === 'tool' && item.output.includes('created:'));
  const getOut = statusTools.find(item => item.type === 'tool' && item.output.includes('Status: running'));
  assert.ok(listOut?.type === 'tool' && listOut.output.includes(inspectedTaskId));
  assert.ok(listOut.output.includes('[running]'));
  assert.ok(getOut?.type === 'tool' && getOut.output.includes('Check repo routing'));

  // Release the child and wait for the completion report to wake the parent and settle.
  childGate.open();
  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return (
      snap.turns.some(turn => turn.message.includes('[Background task finished')) &&
      snap.turns.every(turn => turn.status !== 'pending')
    );
  }, 'background report did not arrive and settle');

  const finalSnap = await core.conversations.snapshot({ conversationId: parentId });
  const reportTurns = finalSnap.turns.filter(turn => turn.message.includes('[Background task'));
  assert.equal(reportTurns.length, 1);
  assert.equal(reportTurns[0]!.status, 'answered');
  assert.match(reportTurns[0]!.message, new RegExp(`\\[Background task finished · ${inspectedTaskId} · Check repo routing\\]`));
  assert.match(reportTurns[0]!.message, /Child finding: route is in index\.ts/);

  const persisted = observer.task().getTask(parentId, inspectedTaskId);
  assert.ok(persisted);
  assert.equal(persisted.status, 'finished');
  assert.ok(persisted.reportedAt !== null);
  assert.match(persisted.resultSummary ?? '', /Child finding: route is in index\.ts/);
});

test('stop cancels one background task without reporting and leaves sibling background tasks unaffected', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-stop-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const gateA = makeGate();
  const gateB = makeGate();
  let startedA = false;
  let startedB = false;
  let taskIdA = '';
  let taskIdB = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_STOP_A')) {
      startedA = true;
      await gateA.promise;
      if (!response.destroyed) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(streamed('Should not be reported'));
      }
      return;
    }

    if (lastUser.includes('CHILD_KEEP_B')) {
      startedB = true;
      await gateB.promise;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Sibling B completed cleanly'));
      return;
    }

    if (lastUser.includes('DISPATCH_BATCH')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_batch',
            name: 'task',
            arguments: {
              background: true,
              tasks: [
                { kind: 'explore', description: 'Task A to stop', prompt: 'CHILD_STOP_A' },
                { kind: 'explore', description: 'Task B to keep', prompt: 'CHILD_KEEP_B' },
              ],
            },
          }),
        );
        return;
      }
      const ids = extractTaskIds(String(toolMsgs[0]!.content));
      taskIdA = ids[0] ?? '';
      taskIdB = ids[1] ?? '';
      response.end(streamed(`Dispatched batch ${taskIdA} and ${taskIdB}`));
      return;
    }

    if (lastUser.includes('STOP_TASK_A')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'stop_a',
            name: 'task',
            arguments: { action: 'stop', taskId: taskIdA },
          }),
        );
        return;
      }
      response.end(streamed('Stopped A'));
      return;
    }

    if (lastUser.includes('OTHER_CONV_PROBE')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'get_foreign',
            name: 'task',
            arguments: { action: 'get', taskId: taskIdB },
          }),
        );
        return;
      }
      response.end(streamed('Foreign probe done'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  const observer = makeObserver();
  const core = await openCore(root, { env: server.env(), extra: [observer.module] });
  t.after(async () => {
    gateA.open();
    gateB.open();
    await core.close();
  });

  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_BATCH'));
  await settled(core, parentId);
  assert.ok(taskIdA && taskIdB && taskIdA !== taskIdB);
  await until(() => startedA && startedB, 'both batch children should start');

  // Stop task A; release gateA afterwards so any pending HTTP handler unwinds cleanly.
  await core.conversations.submit(submitInput(parentId, 'STOP_TASK_A'));
  await settled(core, parentId);
  gateA.open();

  const stoppedA = observer.task().getTask(parentId, taskIdA);
  assert.ok(stoppedA);
  assert.equal(stoppedA.status, 'stopped');
  assert.equal(stoppedA.cleanupPending, false);

  // Stopping again is idempotent.
  const stoppedAgain = await observer.task().stopTask(parentId, taskIdA);
  assert.equal(stoppedAgain?.status, 'stopped');

  // Another conversation cannot read or stop parentId's tasks.
  const otherConv = await core.conversations.create({ conversationId: randomUUID() });
  await core.conversations.submit(submitInput(otherConv.conversationId, 'OTHER_CONV_PROBE'));
  const otherSnap = await settled(core, otherConv.conversationId);
  const foreignTool = otherSnap.items.find(item => item.type === 'tool' && item.name === 'task');
  assert.ok(foreignTool?.type === 'tool' && foreignTool.status === 'error');
  assert.match(foreignTool.output, /not found/);
  assert.equal(observer.task().getTask(otherConv.conversationId, taskIdB), undefined);

  // Release task B -> completes and reports while task A never reports.
  gateB.open();
  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return (
      snap.turns.some(turn => turn.message.includes(taskIdB)) &&
      snap.turns.every(turn => turn.status !== 'pending')
    );
  }, 'sibling task B did not report');

  const finalSnap = await core.conversations.snapshot({ conversationId: parentId });
  const reportTurns = finalSnap.turns.filter(turn => turn.message.includes('[Background task'));
  assert.equal(reportTurns.length, 1);
  assert.match(reportTurns[0]!.message, new RegExp(taskIdB));
  assert.match(reportTurns[0]!.message, /Sibling B completed cleanly/);
  assert.doesNotMatch(reportTurns[0]!.message, new RegExp(taskIdA));
});

test('rejects project-bound general and dry_run background tasks before writing state, while synchronous task stays inline', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-validation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });

  let rejectedChildStarted = false;
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('SHOULD_NOT_START')) {
      rejectedChildStarted = true;
      response.end(streamed('Unexpected'));
      return;
    }

    if (lastUser.includes('SYNC_EXPLORE_CHILD')) {
      response.end(streamed('Inline synchronous answer 42'));
      return;
    }

    if (lastUser.includes('TEST_REJECT_AND_SYNC')) {
      if (!toolMsgs.length) {
        response.end(
          toolCalls(
            {
              id: 'bad_gen',
              name: 'task',
              arguments: {
                kind: 'general',
                description: 'Invalid bg general',
                prompt: 'SHOULD_NOT_START',
                background: true,
              },
            },
            {
              id: 'bad_dry',
              name: 'task',
              arguments: {
                kind: 'general',
                description: 'Invalid bg dry_run',
                prompt: 'SHOULD_NOT_START',
                mode: 'dry_run',
                background: true,
              },
            },
            {
              id: 'good_sync',
              name: 'task',
              arguments: {
                kind: 'explore',
                description: 'Sync probe',
                prompt: 'SYNC_EXPLORE_CHILD',
              },
            },
          ),
        );
        return;
      }
      response.end(streamed('All checks done'));
      return;
    }

    response.end(streamed('Done'));
  });
  t.after(() => server.close());

  const observer = makeObserver();
  const core = await openCore(root, { env: server.env(), extra: [observer.module] });
  t.after(() => core.close());

  const parentId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: parentId, cwd: projectDir });
  await core.conversations.submit(submitInput(parentId, 'TEST_REJECT_AND_SYNC'));
  const snap = await settled(core, parentId);

  const taskItems = snap.items.filter(item => item.type === 'tool' && item.name === 'task');
  assert.equal(taskItems.length, 3);
  const errors = taskItems.filter(item => item.type === 'tool' && item.status === 'error');
  assert.equal(errors.length, 2);
  const syncDone = taskItems.find(item => item.type === 'tool' && item.status === 'done');
  assert.ok(syncDone?.type === 'tool');
  assert.match(syncDone.output, /Inline synchronous answer 42/);

  assert.equal(rejectedChildStarted, false);
  assert.equal(observer.task().listTasks(parentId).length, 0);
  assert.equal(snap.turns.length, 1);
});

test('restart recovery: running task completes and reports once, and finished-unreported task reports once without duplicates', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdChild = true;
  let childHits = 0;
  let runningTaskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_RECOVER_HOLD')) {
      childHits++;
      if (holdChild) return; // Hold open until Core 1 closes.
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Recovered child result 777'));
      return;
    }

    if (lastUser.includes('DISPATCH_FOR_RESTART')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_restart_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Survive restart',
              prompt: 'CHILD_RECOVER_HOLD',
              background: true,
            },
          }),
        );
        return;
      }
      runningTaskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${runningTaskId}`));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent handled report'));
  });
  t.after(() => server.close());

  // Phase 1: dispatch background task and close Core 1 while child is still running.
  let core = await openCore(root, { env: server.env() });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_FOR_RESTART'));
  await settled(core, parentId);
  assert.ok(runningTaskId, 'expected taskId');
  await until(() => childHits === 1, 'child request never reached gateway');
  await core.close();

  // Also seed a finished-but-unreported task directly in tasks.sqlite while Core is closed.
  const unreportedTaskId = randomUUID();
  const directLedger = await openTasksLedger(join(root, 'data', 'modules', 'task'), Date.now);
  directLedger.insertQueued({
    id: unreportedTaskId,
    ownerConversationId: parentId,
    childRequestId: randomUUID(),
    kind: 'explore',
    description: 'Finished before crash',
    prompt: 'Already ran',
  });
  directLedger.finish(unreportedTaskId, 'Persisted answer before shutdown');
  directLedger.close();

  // Phase 2: release child hold and reopen Core 2 -> both tasks should report once.
  holdChild = false;
  const observer2 = makeObserver();
  core = await openCore(root, { env: server.env(), extra: [observer2.module] });
  try {
    await until(async () => {
      const snap = await core.conversations.snapshot({ conversationId: parentId });
      const hasRunningReport = snap.turns.some(turn => turn.message.includes(runningTaskId));
      const hasUnreportedReport = snap.turns.some(turn => turn.message.includes(unreportedTaskId));
      return (
        hasRunningReport &&
        hasUnreportedReport &&
        snap.turns.every(turn => turn.status !== 'pending')
      );
    }, 'recovered tasks did not deliver both reports');

    const snap2 = await core.conversations.snapshot({ conversationId: parentId });
    const runningReports = snap2.turns.filter(turn => turn.message.includes(runningTaskId));
    const unreportedReports = snap2.turns.filter(turn => turn.message.includes(unreportedTaskId));
    assert.equal(runningReports.length, 1);
    assert.equal(unreportedReports.length, 1);
    assert.match(runningReports[0]!.message, /Recovered child result 777/);
    assert.match(unreportedReports[0]!.message, /Persisted answer before shutdown/);

    const rowRunning = observer2.task().getTask(parentId, runningTaskId);
    const rowUnreported = observer2.task().getTask(parentId, unreportedTaskId);
    assert.equal(rowRunning?.status, 'finished');
    assert.ok(rowRunning?.reportedAt !== null);
    assert.equal(rowUnreported?.status, 'finished');
    assert.ok(rowUnreported?.reportedAt !== null);
  } finally {
    await core.close();
  }

  // Phase 3: reopen Core 3 -> verify neither report is duplicated.
  const observer3 = makeObserver();
  core = await openCore(root, { env: server.env(), extra: [observer3.module] });
  try {
    await until(() => {
      const r1 = observer3.task().getTask(parentId, runningTaskId);
      const r2 = observer3.task().getTask(parentId, unreportedTaskId);
      return Boolean(r1?.reportedAt && r2?.reportedAt);
    });
    const snap3 = await core.conversations.snapshot({ conversationId: parentId });
    assert.equal(snap3.turns.filter(turn => turn.message.includes(runningTaskId)).length, 1);
    assert.equal(snap3.turns.filter(turn => turn.message.includes(unreportedTaskId)).length, 1);
  } finally {
    await core.close();
  }
});

test('cancelling parent turn does not abort a running background child', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-cancel-parent-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const childGate = makeGate();
  const parentHoldGate = makeGate();
  let childStarted = false;
  let parentSecondStarted = false;
  let taskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_SURVIVES_CANCEL')) {
      childStarted = true;
      await childGate.promise;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Child survived parent cancel'));
      return;
    }

    if (lastUser.includes('START_BG_BEFORE_CANCEL')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_before_cancel',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Survive parent cancel',
              prompt: 'CHILD_SURVIVES_CANCEL',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    if (lastUser.includes('PARENT_TURN_TO_CANCEL')) {
      parentSecondStarted = true;
      await parentHoldGate.promise;
      if (!response.destroyed) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(streamed('Should be cancelled'));
      }
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent ack'));
  });
  t.after(() => server.close());

  const observer = makeObserver();
  const core = await openCore(root, { env: server.env(), extra: [observer.module] });
  t.after(async () => {
    childGate.open();
    parentHoldGate.open();
    await core.close();
  });

  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'START_BG_BEFORE_CANCEL'));
  await settled(core, parentId);
  await until(() => childStarted, 'child did not start');

  // Start a second parent turn and cancel it while background child is running.
  const cancelReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'PARENT_TURN_TO_CANCEL', cancelReqId));
  await until(() => parentSecondStarted, 'second parent turn did not start');
  const cancelResult = await core.conversations.cancel({ conversationId: parentId, requestId: cancelReqId });
  parentHoldGate.open();
  assert.equal(cancelResult.outcome.status, 'cancelled');

  // Background child must still be running and finish + report once released.
  assert.equal(observer.task().getTask(parentId, taskId)?.status, 'running');
  childGate.open();
  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return (
      snap.turns.some(turn => turn.message.includes(taskId)) &&
      snap.turns.every(turn => turn.status !== 'pending')
    );
  }, 'background child did not finish and report after parent cancel');

  const finalSnap = await core.conversations.snapshot({ conversationId: parentId });
  const reportTurn = finalSnap.turns.find(turn => turn.message.includes(taskId));
  assert.ok(reportTurn);
  assert.equal(reportTurn.status, 'answered');
  assert.match(reportTurn.message, /Child survived parent cancel/);
});

test('admitInternalReport is idempotent without duplicate working events, archived parent marks reported, and reports stay <= 4000 chars', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-report-edges-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1. Deterministic report rendering capped at 4000 chars.
  const hugeRow: BackgroundTaskRecord = {
    id: randomUUID(),
    ownerConversationId: randomUUID(),
    parentRequestId: null,
    childConversationId: randomUUID(),
    childNativeId: 2,
    childRequestId: randomUUID(),
    kind: 'explore',
    description: 'Very large summary task',
    prompt: 'Inspect everything',
    status: 'finished',
    resultSummary: 'X'.repeat(5000),
    error: null,
    reportRequestId: randomUUID(),
    reportedAt: null,
    cleanupPending: false,
    createdAt: 1,
    startedAt: 2,
    endedAt: 3,
  };
  const rendered1 = renderBackgroundTaskReport(hugeRow);
  const rendered2 = renderBackgroundTaskReport(hugeRow);
  assert.equal(rendered1, rendered2);
  assert.ok(rendered1.length <= 4000, `expected <= 4000 chars, got ${rendered1.length}`);
  assert.ok(rendered1.startsWith(`[Background task finished · ${hugeRow.id} · Very large summary task]`));

  const server = await gateway((_body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Report processed'));
  });
  t.after(() => server.close());

  let admitInternalReport!: (input: {
    conversationId: string;
    requestId: string;
    message: string;
    report: InternalReportMeta;
  }) => Promise<unknown>;
  const workingTrueEvents: string[] = [];
  let taskApi!: TaskApi;

  const probeModule = defineModule(ctx => ({
    name: 'test-report-edges-probe',
    start() {
      const convs = ctx.use('conversations');
      taskApi = ctx.use('task');
      admitInternalReport = convs.admitInternalReport;
      convs.onWorking((id, working) => {
        if (working) workingTrueEvents.push(id);
      });
    },
  }));

  let core = await openCore(root, { env: server.env(), extra: [probeModule] });
  const parentId = await core.root();
  const archivedConv = await core.conversations.create({ conversationId: randomUUID() });
  await core.conversations.update({
    action: 'archive',
    conversationId: archivedConv.conversationId,
    archived: true,
  });

  // 2. Duplicate admitInternalReport calls must not emit duplicate working notifications or duplicate turns.
  const reportReqId = randomUUID();
  const reportMsg = '[Background task finished · id-1 · Demo]\nSource: background task report (not from the owner)\nKind: explore\n\nAll good.';
  const reportMeta: InternalReportMeta = {
    taskId: 'id-1',
    status: 'finished',
    kind: 'explore',
    description: 'Demo',
  };
  await admitInternalReport({ conversationId: parentId, requestId: reportReqId, message: reportMsg, report: reportMeta });
  await settled(core, parentId);
  const workingCountBeforeRetry = workingTrueEvents.filter(id => id === parentId).length;
  await admitInternalReport({ conversationId: parentId, requestId: reportReqId, message: reportMsg, report: reportMeta });
  assert.equal(
    workingTrueEvents.filter(id => id === parentId).length,
    workingCountBeforeRetry,
    'retry of already-submitted report must not emit duplicate working notification',
  );
  const snap = await core.conversations.snapshot({ conversationId: parentId });
  assert.equal(snap.turns.filter(turn => turn.requestId === reportReqId).length, 1);
  await core.close();

  // 3. Unreported task for an archived parent is marked reported with a note on restart so recovery does not loop.
  const archivedTaskId = randomUUID();
  const directLedger = await openTasksLedger(join(root, 'data', 'modules', 'task'), Date.now);
  directLedger.insertQueued({
    id: archivedTaskId,
    ownerConversationId: archivedConv.conversationId,
    childRequestId: randomUUID(),
    kind: 'explore',
    description: 'Archived parent task',
    prompt: 'Probe',
  });
  directLedger.finish(archivedTaskId, 'Done before archive');
  directLedger.close();

  core = await openCore(root, { env: server.env(), extra: [probeModule] });
  try {
    await until(() => taskApi.getTask(archivedConv.conversationId, archivedTaskId)?.reportedAt !== null);
    const row = taskApi.getTask(archivedConv.conversationId, archivedTaskId)!;
    assert.equal(row.status, 'finished');
    assert.ok(row.reportedAt !== null);
    assert.match(row.error ?? '', /conversation_archived/);
  } finally {
    await core.close();
  }
});

test('stopped task with live child at crash does not run after restart and ends stopped', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-stopped-restart-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdChild = true;
  let childHitsBeforeRestart = 0;
  let childHitsAfterRestart = 0;
  let restarted = false;
  let taskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_STOPPED_AT_CRASH')) {
      if (restarted) {
        childHitsAfterRestart++;
      } else {
        childHitsBeforeRestart++;
      }
      if (holdChild) return; // Hold open until Core 1 closes.
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Child should never have run after restart'));
      return;
    }

    if (lastUser.includes('DISPATCH_STOPPED_CRASH')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_stop_crash_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Stop before restart',
              prompt: 'CHILD_STOPPED_AT_CRASH',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent ack'));
  });
  t.after(() => server.close());

  // Phase 1: dispatch child and close Core 1 while the child generation is still live.
  let core = await openCore(root, { env: server.env() });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_STOPPED_CRASH'));
  await settled(core, parentId);
  assert.ok(taskId, 'expected taskId');
  await until(() => childHitsBeforeRestart === 1, 'child request never reached gateway');
  await core.close();

  // Simulate crash right after durable ledger.stop() (cleanup_pending = 1) before child.abort() ran.
  const directLedger = await openTasksLedger(join(root, 'data', 'modules', 'task'), Date.now);
  assert.equal(directLedger.stop(taskId), true);
  const stoppedRow = directLedger.get(taskId);
  assert.equal(stoppedRow?.status, 'stopped');
  assert.equal(stoppedRow?.cleanupPending, true);
  directLedger.close();

  // Phase 2: release hold and reopen Core 2 -> pre-resume hook aborts child before scheduling resumes.
  holdChild = false;
  restarted = true;
  const observer2 = makeObserver();
  core = await openCore(root, { env: server.env(), extra: [observer2.module] });
  try {
    await until(
      () => observer2.task().getTask(parentId, taskId)?.cleanupPending === false,
      'stopped task cleanup_pending was not cleared on restart',
    );
    // Run a parent turn to guarantee scheduling is active and has drained any pending work.
    await core.conversations.submit(submitInput(parentId, 'PARENT_PING_AFTER_RESTART'));
    const snap = await settled(core, parentId);

    assert.equal(
      childHitsAfterRestart,
      0,
      'stopped child must not execute any provider request after restart',
    );
    const persisted = observer2.task().getTask(parentId, taskId);
    assert.equal(persisted?.status, 'stopped');
    assert.equal(persisted?.cleanupPending, false);
    assert.equal(
      snap.turns.filter(turn => turn.message.includes('[Background task')).length,
      0,
      'stopped task must not admit a report',
    );
  } finally {
    await core.close();
  }
});

test('report admitted before crash with reported_at still NULL is not duplicated on restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-report-dedup-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let taskId = '';
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_FAST_DEDUP')) {
      response.end(streamed('Fast finding 99'));
      return;
    }

    if (lastUser.includes('DISPATCH_DEDUP')) {
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_dedup_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Fast dedup check',
              prompt: 'CHILD_FAST_DEDUP',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    response.end(streamed('Parent handled report'));
  });
  t.after(() => server.close());

  // Phase 1: run task to completion and wait for report delivery + settlement.
  const observer1 = makeObserver();
  let core = await openCore(root, { env: server.env(), extra: [observer1.module] });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_DEDUP'));
  await settled(core, parentId);
  assert.ok(taskId);
  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return (
      snap.turns.some(turn => turn.message.includes(taskId)) &&
      snap.turns.every(turn => turn.status !== 'pending') &&
      observer1.task().getTask(parentId, taskId)?.reportedAt !== null
    );
  }, 'initial report did not settle');
  await core.close();

  // Simulate crash after atomic report admission but before tasks.sqlite recorded reported_at.
  const db = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
  db.prepare('UPDATE background_tasks SET reported_at = NULL WHERE id = ?').run(taskId);
  db.close();

  // Phase 2: reopen Core -> reconciliation re-runs report admission idempotently and marks reported_at.
  const observer2 = makeObserver();
  core = await openCore(root, { env: server.env(), extra: [observer2.module] });
  try {
    await until(
      () => observer2.task().getTask(parentId, taskId)?.reportedAt !== null,
      'reported_at was not restored after restart',
    );
    const snap2 = await core.conversations.snapshot({ conversationId: parentId });
    assert.equal(
      snap2.turns.filter(turn => turn.message.includes(taskId)).length,
      1,
      'admitted report must not be duplicated after restart',
    );
    assert.equal(
      observer2.workingEvents().filter(e => e.conversationId === parentId && e.working).length,
      0,
      'idempotent restart report check must not emit duplicate working notifications',
    );
  } finally {
    await core.close();
  }
});

test('dispatch with whitespace-only description rejects before inserting a queued row, and pulse parents reject background dispatch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-invalid-inputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });

  let unexpectedChildRuns = 0;
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('NEVER_RUN_INVALID')) {
      unexpectedChildRuns++;
      response.end(streamed('Unexpected'));
      return;
    }

    if (lastUser.includes('TEST_WHITESPACE_DESC')) {
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bad_ws_desc',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: '   \t  ',
              prompt: 'NEVER_RUN_INVALID',
              background: true,
            },
          }),
        );
        return;
      }
      response.end(streamed('Checked whitespace description'));
      return;
    }

    if (lastUser.includes('TEST_PULSE_BG')) {
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bad_pulse_bg',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Pulse bg probe',
              prompt: 'NEVER_RUN_INVALID',
              background: true,
            },
          }),
        );
        return;
      }
      response.end(streamed('Checked pulse background rejection'));
      return;
    }

    response.end(streamed('Done'));
  });
  t.after(() => server.close());

  let convApi!: {
    exploration: (input: { conversationId: string; cwd: string; title: string }) => Promise<unknown>;
    appendExploration: (input: { conversationId: string; requestId: string; message: string }) => Promise<unknown>;
  };
  const observer = makeObserver();
  const pulseProbe = defineModule(ctx => ({
    name: 'test-pulse-bg-probe',
    start() {
      convApi = ctx.use('conversations');
    },
  }));
  const core = await openCore(root, { env: server.env(), extra: [observer.module, pulseProbe] });
  t.after(() => core.close());

  // 1. Whitespace-only description rejects before inserting any row.
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'TEST_WHITESPACE_DESC'));
  const snap = await settled(core, parentId);
  const wsTool = snap.items.find(item => item.type === 'tool' && item.callId === 'bad_ws_desc');
  assert.ok(wsTool?.type === 'tool' && wsTool.status === 'error');
  assert.match(wsTool.output, /description/i);
  assert.equal(observer.task().listTasks(parentId).length, 0);

  // 2. Pulse-origin parent rejects background dispatch before inserting any row.
  const pulseConvId = randomUUID();
  await convApi.exploration({ conversationId: pulseConvId, cwd: projectDir, title: 'Pulse probe' });
  await convApi.appendExploration({
    conversationId: pulseConvId,
    requestId: randomUUID(),
    message: 'TEST_PULSE_BG',
  });
  const pulseSnap = await settled(core, pulseConvId);
  const pulseTool = pulseSnap.items.find(item => item.type === 'tool' && item.callId === 'bad_pulse_bg');
  assert.ok(pulseTool?.type === 'tool' && pulseTool.status === 'error');
  assert.match(pulseTool.output, /pulse/i);
  assert.equal(observer.task().listTasks(pulseConvId).length, 0);
  assert.equal(unexpectedChildRuns, 0);
});

test('recovery defers live background submissions while models are not ready without enabling scheduling', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-models-unready-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdChild = true;
  let childHits = 0;
  let taskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_MODELS_DEFER')) {
      childHits++;
      if (holdChild) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Finished after models configured'));
      return;
    }

    if (lastUser.includes('DISPATCH_MODELS_DEFER')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_models_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Wait for models',
              prompt: 'CHILD_MODELS_DEFER',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  // Phase 1: start a live background task and close Core 1 while child is still running.
  let core = await openCore(root, { env: server.env() });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_MODELS_DEFER'));
  await settled(core, parentId);
  assert.ok(taskId);
  await until(() => childHits === 1, 'child request never reached gateway');
  await core.close();

  // Phase 2: reopen Core 2 WITHOUT model env -> models are not_configured, scheduling must stay paused.
  holdChild = false;
  let recoveredWait!: Promise<void>;
  let inspectScheduling!: () => Promise<string>;
  const inspectorProbe = defineModule(ctx => ({
    name: 'test-scheduling-probe',
    start() {
      recoveredWait = ctx.use('conversations').recovered();
      inspectScheduling = async () => (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling;
    },
  }));
  core = await openCore(root, { extra: [inspectorProbe] });
  try {
    assert.equal(await core.models.readiness({}), 'not_configured');
    await recoveredWait;
    // Allow background task reconciliation microtasks/timers to run.
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(
      await inspectScheduling(),
      'paused',
      'scheduling must remain paused while models are not ready',
    );
    assert.equal(childHits, 1, 'live child must not be resumed while models are unavailable');
  } finally {
    await core.close();
  }
});

test('background task report appears with typed source across reopen, marks model context, and stays out of owner consumers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-report-identity-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let taskId = '';
  let reportModelPrompt = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_IDENTITY_PROBE')) {
      response.end(streamed('Found 7 matching routes.'));
      return;
    }

    if (lastUser.includes('DISPATCH_IDENTITY_PROBE')) {
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_identity_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Audit routing table',
              prompt: 'CHILD_IDENTITY_PROBE',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    if (lastUser.includes('[Background task finished')) {
      reportModelPrompt = lastUser;
      response.end(streamed('Summary from background audit: 7 matching routes.'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let convApi!: ConversationsApi;
  let taskApi!: TaskApi;
  const probe = defineModule(ctx => ({
    name: 'test-identity-probe',
    start() {
      convApi = ctx.use('conversations');
      taskApi = ctx.use('task');
    },
  }));

  let core = await openCore(root, { env: server.env(), extra: [probe] });
  const parentId = await core.root();
  const dispatchReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_IDENTITY_PROBE', dispatchReqId));
  await settled(core, parentId);
  assert.ok(taskId);

  await until(() => {
    const r = taskApi.getTask(parentId, taskId);
    return r?.status === 'finished' && r.reportedAt !== null;
  }, 'background task did not finish and report');
  const row = taskApi.getTask(parentId, taskId)!;
  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return (
      snap.turns.some(turn => turn.requestId === row.reportRequestId) &&
      snap.turns.every(turn => turn.status !== 'pending')
    );
  }, 'report turn did not settle');

  // 1. Model request received by provider marks the input as a background task report, not from the owner.
  assert.ok(reportModelPrompt.includes(`[Background task finished · ${taskId} · Audit routing table]`));
  assert.ok(reportModelPrompt.includes('Source: background task report (not from the owner)'));
  assert.ok(reportModelPrompt.includes('Found 7 matching routes.'));

  // 2. Parent snapshot items carry typed source on the report item and leave owner messages without source.
  const snap = await core.conversations.snapshot({ conversationId: parentId });
  const ownerItem = snap.items.find(
    item => item.type === 'message' && item.requestId === dispatchReqId && item.role === 'owner',
  );
  assert.ok(ownerItem && ownerItem.type === 'message');
  assert.equal(ownerItem.source, undefined, 'owner message must not have a backgroundTask source');

  const reportItem = snap.items.find(
    item => item.type === 'message' && item.requestId === row.reportRequestId && item.source?.kind === 'backgroundTask',
  );
  assert.ok(reportItem && reportItem.type === 'message', 'report item with typed source missing from snapshot');
  assert.deepEqual(reportItem.source, {
    kind: 'backgroundTask',
    taskId,
    status: 'finished',
  });
  assert.match(reportItem.text, /Found 7 matching routes\./);

  const reportReply = snap.items.find(
    item => item.type === 'message' && item.role === 'wivyn' && item.requestId === row.reportRequestId,
  );
  assert.ok(reportReply && reportReply.type === 'message');
  assert.match(reportReply.text, /Summary from background audit/);

  // 3. Underlying Pi Durable entry uses custom kind 'wivyn.task-report' and structured data.
  const reportEntryId = await convApi.requestEntry(parentId, row.reportRequestId);
  assert.ok(reportEntryId !== undefined);
  const parentHandle = await convApi.resolve(parentId);
  const { items: rawEntries } = await parentHandle.entries(
    { minEntryId: reportEntryId as EntryId, maxEntryId: reportEntryId as EntryId },
    5,
    undefined,
    BACKGROUND_CONTEXT,
  );
  assert.equal(rawEntries.length, 1);
  assert.equal(rawEntries[0]!.kind, TASK_REPORT_ENTRY_KIND);
  assert.deepEqual(rawEntries[0]!.data, {
    taskId,
    status: 'finished',
    kind: 'explore',
    description: 'Audit routing table',
  });

  // 4. Non-owner consumers do not misattribute the report as owner speech.
  const { messages } = await convApi.messages(parentId);
  assert.ok(
    messages.some(m => m.role === 'owner' && m.text.includes('DISPATCH_IDENTITY_PROBE')),
    'owner prompt remains in messages()',
  );
  assert.ok(
    !messages.some(m => m.role === 'owner' && m.text.includes('Found 7 matching routes.')),
    'background task report must not appear as role owner in messages() (search index)',
  );
  assert.ok(
    messages.some(m => m.role === 'wivyn' && m.text.includes('Summary from background audit')),
    'assistant response to report remains in messages()',
  );

  const evidence = await convApi.evidenceTurns(parentId);
  const reportEvidence = evidence.find(turn => turn.requestId === row.reportRequestId);
  assert.ok(reportEvidence);
  assert.equal(reportEvidence.owner, '', 'evidenceTurns must not attribute report text as owner speech');
  assert.match(reportEvidence.wivyn, /Summary from background audit/);

  const runs = await convApi.settledRuns(parentId);
  const reportRun = runs.find(run => run.requestId === row.reportRequestId);
  assert.ok(reportRun);
  assert.equal(reportRun.owner, '', 'settledRuns must not attribute report text as owner speech');
  assert.match(reportRun.wivyn, /Summary from background audit/);

  // 5. Reopen Core and verify typed source and attribution persist across restart.
  await core.close();
  core = await openCore(root, { env: server.env(), extra: [probe] });
  try {
    const reopenedSnap = await core.conversations.snapshot({ conversationId: parentId });
    const reopenedReport = reopenedSnap.items.find(
      item => item.type === 'message' && item.requestId === row.reportRequestId && item.source?.kind === 'backgroundTask',
    );
    assert.ok(reopenedReport && reopenedReport.type === 'message');
    assert.deepEqual(reopenedReport.source, {
      kind: 'backgroundTask',
      taskId,
      status: 'finished',
    });
    const reopenedReply = reopenedSnap.items.find(
      item => item.type === 'message' && item.role === 'wivyn' && item.requestId === row.reportRequestId,
    );
    assert.ok(reopenedReply && reopenedReply.type === 'message');
    assert.match(reopenedReply.text, /Summary from background audit/);
  } finally {
    await core.close();
  }
});

test('recovered queued report survives parent cancellation (onAbort keep) and is placed once on next owner input', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-recovered-cancel-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const childGate = makeGate();
  let holdParent1 = true;
  let holdParent2 = true;
  let restarted = false;
  let parentBusyBeforeRestart = false;
  let parentBusyAfterRestart = false;
  let taskId = '';
  let reportTurnHits = 0;
  let nextOwnerHits = 0;
  let reportOccurrencesInNextOwnerPrompt = 0;

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_SURVIVE_CANCEL')) {
      await childGate.promise;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Recovered queued report payload 42'));
      return;
    }

    if (lastUser.includes('DISPATCH_RECOVERED_CANCEL')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_rec_cancel_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Report queued across restart and cancel',
              prompt: 'CHILD_SURVIVE_CANCEL',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    if (lastUser.includes('HOLD_PARENT_FOR_QUEUE')) {
      if (!restarted) {
        parentBusyBeforeRestart = true;
        if (holdParent1) return; // Hold open until Core 1 closes.
      } else {
        parentBusyAfterRestart = true;
        if (holdParent2) return; // Hold open until parent cancel aborts it.
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Held parent finished'));
      return;
    }

    if (lastUser.includes('NEXT_OWNER_AFTER_CANCEL')) {
      nextOwnerHits++;
      reportOccurrencesInNextOwnerPrompt = body.messages
        .filter(m => m.role === 'user')
        .map(m => JSON.stringify(m.content))
        .filter(u => u.includes('Recovered queued report payload 42')).length;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Handled next owner input after recovered report.'));
      return;
    }

    if (lastUser.includes('Recovered queued report payload 42')) {
      reportTurnHits++;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Handled recovered report.'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  // Phase 1: dispatch background task, make parent busy, let child finish so report queues in pi.inbox.
  const observer1 = makeObserver();
  let core = await openCore(root, { env: server.env(), extra: [observer1.module] });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_RECOVERED_CANCEL'));
  await settled(core, parentId);
  assert.ok(taskId);

  const busyReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'HOLD_PARENT_FOR_QUEUE', busyReqId));
  await until(() => parentBusyBeforeRestart, 'parent did not enter busy state before restart');

  childGate.open();
  await until(() => {
    const r = observer1.task().getTask(parentId, taskId);
    return r?.status === 'finished' && r.reportedAt !== null;
  }, 'background task did not finish and queue report while parent busy');
  const reportRow = observer1.task().getTask(parentId, taskId)!;

  await until(async () => {
    const snap = await core.conversations.snapshot({ conversationId: parentId });
    return snap.queued.some(q => q.requestId === reportRow.reportRequestId);
  }, 'report did not appear in parent queued inbox before restart');

  // Close Core 1 while busyReqId is still active and the report is queued (unplaced) in pi.inbox.
  await core.close();

  // Phase 2: reopen Core 2 (recovery), verify report is still queued, cancel the busy parent turn.
  restarted = true;
  const observer2 = makeObserver();
  core = await openCore(root, { env: server.env(), extra: [observer2.module] });
  try {
    await until(() => parentBusyAfterRestart, 'busy parent turn did not resume after restart');
    const preCancelSnap = await core.conversations.snapshot({ conversationId: parentId });
    assert.ok(
      preCancelSnap.queued.some(q => q.requestId === reportRow.reportRequestId),
      'recovered report must still be queued before parent cancel',
    );

    const cancelResult = await core.conversations.cancel({
      conversationId: parentId,
      requestId: busyReqId,
    });
    assert.equal(cancelResult.outcome.status, 'cancelled');
    holdParent2 = false;

    const postCancelSnap = await core.conversations.snapshot({ conversationId: parentId });
    assert.ok(
      postCancelSnap.queued.some(q => q.requestId === reportRow.reportRequestId),
      'queued report must survive parent cancellation via onAbort: keep',
    );
    const reportTurnAfterCancel = postCancelSnap.turns.find(t => t.requestId === reportRow.reportRequestId);
    assert.equal(reportTurnAfterCancel?.status, 'pending');
    assert.equal(
      postCancelSnap.items.filter(item => item.requestId === reportRow.reportRequestId).length,
      0,
      'kept report stays queued until next owner input places it',
    );

    // Send next owner input: Pi Durable places the kept report and answers it once.
    const nextOwnerReqId = randomUUID();
    await core.conversations.submit(submitInput(parentId, 'NEXT_OWNER_AFTER_CANCEL', nextOwnerReqId));
    await until(async () => {
      const snap = await core.conversations.snapshot({ conversationId: parentId });
      return snap.turns.every(t => t.status !== 'pending');
    }, 'parent did not settle after next owner input');

    const finalSnap = await core.conversations.snapshot({ conversationId: parentId });
    const reportTurns = finalSnap.turns.filter(t => t.requestId === reportRow.reportRequestId);
    assert.equal(reportTurns.length, 1, 'report must not be duplicated in turns');
    assert.equal(reportTurns[0]!.status, 'answered');

    const reportItems = finalSnap.items.filter(
      (item): item is Extract<TranscriptItem, { type: 'message' }> =>
        item.type === 'message' && item.source?.kind === 'backgroundTask',
    );
    assert.equal(reportItems.length, 1, 'report must be placed exactly once in transcript items');
    assert.equal(reportItems[0]!.requestId, reportRow.reportRequestId);
    assert.deepEqual(reportItems[0]!.source, {
      kind: 'backgroundTask',
      taskId,
      status: 'finished',
    });
    assert.match(reportItems[0]!.text, /Recovered queued report payload 42/);

    const nextOwnerTurn = finalSnap.turns.find(t => t.requestId === nextOwnerReqId);
    assert.equal(nextOwnerTurn?.status, 'answered');
    assert.equal(reportTurnHits, 1, 'kept report must be answered in exactly one turn');
    assert.equal(nextOwnerHits, 1, 'next owner input must be answered once');
    assert.equal(
      reportOccurrencesInNextOwnerPrompt,
      1,
      'conversation context for next owner input must contain the report exactly once',
    );
    const reportReply = finalSnap.items.find(
      item => item.type === 'message' && item.role === 'wivyn' && item.requestId === reportRow.reportRequestId,
    );
    assert.ok(reportReply && reportReply.type === 'message');
    assert.match(reportReply.text, /Handled recovered report\./);
  } finally {
    holdParent1 = false;
    holdParent2 = false;
    childGate.open();
    await core.close();
  }
});

test('admitInternalReport rejects same requestId with different content (request_id_conflict) without overwriting the first report', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-report-conflict-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await gateway((_body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Report acknowledged'));
  });
  t.after(() => server.close());

  let convApi!: ConversationsApi;
  const probe = defineModule(ctx => ({
    name: 'test-conflict-probe',
    start() {
      convApi = ctx.use('conversations');
    },
  }));

  const core = await openCore(root, { env: server.env(), extra: [probe] });
  t.after(() => core.close());

  const parentId = await core.root();
  const reportReqId = randomUUID();
  const taskId = 'task-conflict-1';
  const firstMessage = `[Background task finished · ${taskId} · First report]\nSource: background task report (not from the owner)\nKind: explore\n\nOriginal findings.`;
  const secondMessage = `[Background task finished · ${taskId} · Conflicting report]\nSource: background task report (not from the owner)\nKind: explore\n\nMutated findings that must be rejected.`;
  const reportMeta: InternalReportMeta = {
    taskId,
    status: 'finished',
    kind: 'explore',
    description: 'First report',
  };

  await convApi.admitInternalReport({
    conversationId: parentId,
    requestId: reportReqId,
    message: firstMessage,
    report: reportMeta,
  });
  await settled(core, parentId);

  // Conflicting content for the same report_request_id must reject with request_id_conflict.
  await assert.rejects(
    () =>
      convApi.admitInternalReport({
        conversationId: parentId,
        requestId: reportReqId,
        message: secondMessage,
        report: { ...reportMeta, description: 'Conflicting report' },
      }),
    error => errorCode(error) === 'request_id_conflict',
  );

  // Metadata-only conflict: identical requestId and message, different taskId or status must reject.
  await assert.rejects(
    () =>
      convApi.admitInternalReport({
        conversationId: parentId,
        requestId: reportReqId,
        message: firstMessage,
        report: { ...reportMeta, taskId: 'task-conflict-other' },
      }),
    error => errorCode(error) === 'request_id_conflict',
  );
  await assert.rejects(
    () =>
      convApi.admitInternalReport({
        conversationId: parentId,
        requestId: reportReqId,
        message: firstMessage,
        report: { ...reportMeta, status: 'failed' },
      }),
    error => errorCode(error) === 'request_id_conflict',
  );

  // Owner submit with the same requestId, identical message, AND explicit mode 'followUp' must still
  // reject solely due to origin mismatch (isolating origin from mode).
  await assert.rejects(
    () =>
      core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId: parentId,
          requestId: reportReqId,
          message: firstMessage,
          mode: 'followUp',
        }),
      ),
    error => errorCode(error) === 'request_id_conflict',
  );

  // Positive control: retrying an ordinary owner submission with identical message and mode 'followUp' succeeds.
  const ownerReqId = randomUUID();
  const ownerFollowUp = SubmissionSchema.parse({
    schemaVersion: 1,
    conversationId: parentId,
    requestId: ownerReqId,
    message: 'Owner follow-up idempotency check',
    mode: 'followUp',
  });
  await core.conversations.submit(ownerFollowUp);
  await core.conversations.submit(ownerFollowUp);
  await settled(core, parentId);

  const snap = await core.conversations.snapshot({ conversationId: parentId });
  const matchingTurns = snap.turns.filter(turn => turn.requestId === reportReqId);
  assert.equal(matchingTurns.length, 1);
  assert.equal(matchingTurns[0]!.message, firstMessage);
  assert.equal(matchingTurns[0]!.status, 'answered');
  assert.deepEqual(matchingTurns[0]!.source, {
    kind: 'backgroundTask',
    taskId,
    status: 'finished',
  });

  const reportItems = snap.items.filter(
    (item): item is Extract<TranscriptItem, { type: 'message' }> =>
      item.type === 'message' && item.requestId === reportReqId && item.source?.kind === 'backgroundTask',
  );
  assert.equal(reportItems.length, 1);
  assert.equal(reportItems[0]!.text, firstMessage);
  assert.deepEqual(reportItems[0]!.source, {
    kind: 'backgroundTask',
    taskId,
    status: 'finished',
  });
});

test('Finding 1: failed pre-resume cleanup keeps scheduling paused until retry clears cleanup_pending without resuming stopped child', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-cleanup-fault-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdChild = true;
  let childHits = 0;
  let taskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_FAULT_STOP')) {
      childHits++;
      if (holdChild) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('STOPPED CHILD MUST NEVER RUN'));
      return;
    }

    if (lastUser.includes('DISPATCH_FAULT_STOP')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_fault_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Crash before cleanup',
              prompt: 'CHILD_FAULT_STOP',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent healthy'));
  });
  t.after(() => server.close());

  // Phase 1: start a live background child, close Core 1 while running, then commit stopped + cleanup_pending = 1.
  let core = await openCore(root, { env: server.env() });
  const parentId = await core.root();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_FAULT_STOP'));
  await settled(core, parentId);
  assert.ok(taskId);
  await until(() => childHits === 1, 'child never reached gateway');
  await core.close();

  const db = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
  const ts = Date.now();
  db.prepare(
    `UPDATE background_tasks
     SET status = 'stopped', ended_at = ?, reported_at = ?, cleanup_pending = 1
     WHERE id = ?`,
  ).run(ts, ts, taskId);
  db.close();

  // Phase 2: reopen Core 2 with transient abortTask failures. Scheduling must stay paused until cleanup succeeds.
  holdChild = false;
  let failAbort = true;
  let abortAttempts = 0;
  let recoveredWait!: Promise<void>;
  let inspectScheduling!: () => Promise<string>;
  let taskApi!: TaskApi;

  const faultProbe = defineModule(ctx => ({
    name: 'test-abort-fault',
    start() {
      recoveredWait = ctx.use('conversations').recovered();
      taskApi = ctx.use('task');
      const harness = ctx.harness();
      inspectScheduling = async () => (await harness.inspect(BACKGROUND_CONTEXT)).scheduling;
      const origAbortTask = harness.abortTask.bind(harness);
      harness.abortTask = (async (...args: Parameters<typeof harness.abortTask>) => {
        abortAttempts++;
        if (failAbort) throw new Error('transient_abort_task_error');
        return origAbortTask(...args);
      }) as typeof harness.abortTask;
    },
  }));

  core = await openCore(root, { env: server.env(), extra: [faultProbe] });
  try {
    await recoveredWait;
    await until(() => abortAttempts >= 1, 'pre-resume abortTask was never attempted');
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(
      await inspectScheduling(),
      'paused',
      'scheduling must stay paused while stopped child cleanup is failing',
    );
    assert.equal(childHits, 1, 'stopped child must not resume while cleanup fails');
    assert.equal(taskApi.getTask(parentId, taskId)?.cleanupPending, true);

    // Release the transient fault: retry must clear cleanup_pending and resume scheduling without running the child.
    failAbort = false;
    await until(
      () => taskApi.getTask(parentId, taskId)?.cleanupPending === false,
      'cleanup_pending never cleared after transient fault healed',
    );
    await until(
      async () => (await inspectScheduling()) === 'running',
      'scheduling never resumed after cleanup succeeded',
    );
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(childHits, 1, 'stopped child must remain aborted after scheduling resumes');

    // Verify normal parent turns now run and settle.
    const followReq = randomUUID();
    await core.conversations.submit(submitInput(parentId, 'Hello after cleanup recovery', followReq));
    const snap = await settled(core, parentId);
    assert.equal(snap.turns.find(turn => turn.requestId === followReq)?.status, 'answered');
  } finally {
    await core.close();
  }
});

test('Finding 2 & 5: queued reports carry source, refuse owner dequeue, and failed reports preserve Turn.source across pagination', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-queue-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdParent = true;
  let heldParentResponse: ServerResponse | undefined;
  let failReportTurn = false;

  const server = await gateway((body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    if (lastUser.includes('HOLD_PARENT_TURN') && holdParent) {
      holdParent = false;
      heldParentResponse = response;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return;
    }
    if (lastUser.includes('TASK_FAIL_REPORT') && failReportTurn) {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'provider boom' } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent reply ok'));
  });
  t.after(() => server.close());

  let convApi!: ConversationsApi;
  const probe = defineModule(ctx => ({
    name: 'test-conv-probe-q',
    start() {
      convApi = ctx.use('conversations');
    },
  }));

  const core = await openCore(root, { env: server.env(), extra: [probe] });
  t.after(() => core.close());

  const parentId = await core.root();
  const liveReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'HOLD_PARENT_TURN', liveReqId));
  await until(() => heldParentResponse !== undefined, 'parent turn did not reach gateway');

  const reportReqId = randomUUID();
  const ownerQueuedId = randomUUID();
  const reportMsg =
    '[Background task finished · task-q-1 · Queue guard check]\nSource: background task report (not from the owner)\nKind: explore\n\nTASK_FAIL_REPORT details.';
  const reportMeta: InternalReportMeta = {
    taskId: 'task-q-1',
    status: 'finished',
    kind: 'explore',
    description: 'Queue guard check',
  };

  await convApi.admitInternalReport({
    conversationId: parentId,
    requestId: reportReqId,
    message: reportMsg,
    report: reportMeta,
  });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: ownerQueuedId,
      message: 'Owner queued message',
      mode: 'followUp',
    }),
  );

  const queuedSnap = await core.conversations.snapshot({ conversationId: parentId });
  assert.equal(queuedSnap.queued.length, 2);
  const queuedReport = queuedSnap.queued.find(q => q.requestId === reportReqId);
  const queuedOwner = queuedSnap.queued.find(q => q.requestId === ownerQueuedId);
  assert.ok(queuedReport);
  assert.deepEqual(queuedReport.source, {
    kind: 'backgroundTask',
    taskId: 'task-q-1',
    status: 'finished',
  });
  assert.equal(queuedOwner?.source, undefined);

  // Core must refuse owner dequeue of a queued background report without removing it.
  await assert.rejects(
    () => core.conversations.dequeue({ conversationId: parentId, requestId: reportReqId }),
    error => errorCode(error) === 'cannot_dequeue_report',
  );
  // Owner queued message can still be dequeued normally.
  assert.deepEqual(
    await core.conversations.dequeue({ conversationId: parentId, requestId: ownerQueuedId }),
    { requestId: ownerQueuedId, outcome: 'removed' },
  );

  const afterDequeue = await core.conversations.snapshot({ conversationId: parentId });
  assert.equal(afterDequeue.queued.length, 1);
  assert.equal(afterDequeue.queued[0]!.requestId, reportReqId);
  assert.deepEqual(afterDequeue.queued[0]!.source, {
    kind: 'backgroundTask',
    taskId: 'task-q-1',
    status: 'finished',
  });

  // Now fail the report turn and check Turn.source on a paginated snapshot where the report message item is outside the page.
  failReportTurn = true;
  heldParentResponse!.end(streamed('Finished parent turn'));
  const finalSnap = await settled(core, parentId);
  const failedTurn = finalSnap.turns.find(turn => turn.requestId === reportReqId);
  assert.equal(failedTurn?.status, 'failed');
  assert.deepEqual(failedTurn?.source, {
    kind: 'backgroundTask',
    taskId: 'task-q-1',
    status: 'finished',
  });

  const paginated = await core.conversations.snapshot({
    conversationId: parentId,
    page: { limit: 1 },
  });
  assert.equal(paginated.items.length, 1);
  assert.equal(paginated.items[0]!.type, 'error');
  assert.equal(paginated.items[0]!.requestId, reportReqId);
  assert.deepEqual(
    paginated.turns.find(turn => turn.requestId === reportReqId)?.source,
    { kind: 'backgroundTask', taskId: 'task-q-1', status: 'finished' },
  );
});

test('Finding 3: report queued (followUp) then owner steer placed first keeps evidence, settledRuns, fork, and rewind accurate', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-steer-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'proj');
  await mkdir(projectDir, { recursive: true });
  const targetFile = join(projectDir, 'note.txt');
  await writeFile(targetFile, 'initial\n');

  const toolEntered = makeGate();
  const toolRelease = makeGate();

  const holdToolModule = defineModule(() => ({
    name: 'test-hold-tool',
    tools: [
      {
        ...defineTool({
          name: 'hold_pause',
          description: 'Test gate tool',
          parameters: Type.Object({}),
          async execute() {
            toolEntered.open();
            await toolRelease.promise;
            return { output: [{ type: 'text', text: 'hold released' }] };
          },
        }),
        effect: 'none' as const,
      },
    ],
  }));

  let convApi!: ConversationsApi;
  const probe = defineModule(ctx => ({
    name: 'test-steer-probe',
    start() {
      convApi = ctx.use('conversations');
    },
  }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const users = body.messages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content));
    const lastUser = users.at(-1) ?? '';
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgsAfterLastUser = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('TURN_A_START')) {
      if (toolMsgsAfterLastUser.length === 0) {
        response.end(toolCalls({ id: 'call_hold_1', name: 'hold_pause', arguments: {} }));
        return;
      }
      response.end(streamed('ANSWER_A_SHOULD_NOT_HAPPEN_WITHOUT_STEER'));
      return;
    }
    if (lastUser.includes('STEER_C_EDIT')) {
      if (toolMsgsAfterLastUser.length === 0) {
        response.end(
          toolCalls({
            id: 'call_edit_c',
            name: 'write',
            arguments: { path: targetFile, content: 'edited by steer C\n' },
          }),
        );
        return;
      }
      response.end(streamed('ANSWER_FOR_STEER_C'));
      return;
    }
    if (lastUser.includes('REPORT_B_BODY')) {
      response.end(streamed('ANSWER_FOR_REPORT_B'));
      return;
    }
    response.end(streamed('fallback'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env(), extra: [holdToolModule, probe] });
  t.after(() => core.close());

  const parentId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: parentId, cwd: projectDir });

  const reqA = randomUUID();
  const reqB = randomUUID();
  const reqC = randomUUID();

  // 1. Admit owner A -> starts hold_pause tool.
  await core.conversations.submit(submitInput(parentId, 'TURN_A_START', reqA));
  await toolEntered.promise;

  // 2. While A's tool is running: admit background report B (followUp) FIRST, then owner steer C SECOND.
  const reportText =
    '[Background task finished · task-order-1 · Ordered check]\nSource: background task report (not from the owner)\nKind: explore\n\nREPORT_B_BODY';
  await convApi.admitInternalReport({
    conversationId: parentId,
    requestId: reqB,
    message: reportText,
    report: {
      taskId: 'task-order-1',
      status: 'finished',
      kind: 'explore',
      description: 'Ordered check',
    },
  });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: reqC,
      message: 'STEER_C_EDIT',
      mode: 'steer',
    }),
  );

  // 3. Release tool -> Pi Durable places C at postTools boundary BEFORE B (which waits for final boundary).
  toolRelease.open();
  await settled(core, parentId);

  const entryA = await convApi.requestEntry(parentId, reqA);
  const entryB = await convApi.requestEntry(parentId, reqB);
  const entryC = await convApi.requestEntry(parentId, reqC);
  assert.ok(entryA !== undefined && entryB !== undefined && entryC !== undefined);
  assert.ok(entryA < entryC && entryC < entryB, `expected A(${entryA}) < C(${entryC}) < B(${entryB})`);
  assert.equal(await readFile(targetFile, 'utf8'), 'edited by steer C\n');

  // 4. Evidence turns must follow placed order [A, C, B] with accurate assistant attribution.
  const evidence = await convApi.evidenceTurns(parentId);
  assert.deepEqual(
    evidence.map(t => t.requestId),
    [reqA, reqC, reqB],
  );
  assert.equal(evidence[0]!.owner, 'TURN_A_START');
  assert.equal(evidence[0]!.wivyn, '');
  assert.equal(evidence[1]!.owner, 'STEER_C_EDIT');
  assert.equal(evidence[1]!.wivyn, 'ANSWER_FOR_STEER_C');
  assert.equal(evidence[2]!.owner, '');
  assert.equal(evidence[2]!.wivyn, 'ANSWER_FOR_REPORT_B');

  // 5. Settled runs must follow placed order [A, C, B] with accurate attribution and monotonic entries.
  const runs = await convApi.settledRuns(parentId);
  assert.deepEqual(
    runs.map(r => r.requestId),
    [reqA, reqC, reqB],
  );
  assert.ok(runs[0]!.throughEntry < runs[1]!.entry && runs[1]!.throughEntry < runs[2]!.entry);
  assert.equal(runs[1]!.owner, 'STEER_C_EDIT');
  assert.equal(runs[1]!.wivyn, 'ANSWER_FOR_STEER_C');
  assert.equal(runs[2]!.owner, '');
  assert.equal(runs[2]!.wivyn, 'ANSWER_FOR_REPORT_B');

  // 6. Inclusive fork at B must include A, C, and B (all entries present in forked history).
  const forkAtB = await core.conversations.fork({
    conversationId: parentId,
    requestId: reqB,
    select: false,
  });
  const forkBSnap = await core.conversations.snapshot({ conversationId: forkAtB.conversationId });
  assert.deepEqual(
    forkBSnap.turns.map(t => t.requestId),
    [reqA, reqC, reqB],
  );
  assert.ok(
    forkBSnap.items.some(
      item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('ANSWER_FOR_REPORT_B'),
    ),
  );
  assert.deepEqual(forkBSnap.turns[2]!.source, {
    kind: 'backgroundTask',
    taskId: 'task-order-1',
    status: 'finished',
  });

  // 7. Inclusive fork at C must include A and C, and exclude B.
  const forkAtC = await core.conversations.fork({
    conversationId: parentId,
    requestId: reqC,
    select: false,
  });
  const forkCSnap = await core.conversations.snapshot({ conversationId: forkAtC.conversationId });
  assert.deepEqual(
    forkCSnap.turns.map(t => t.requestId),
    [reqA, reqC],
  );
  assert.ok(
    !forkCSnap.items.some(
      item => item.type === 'message' && item.text.includes('ANSWER_FOR_REPORT_B'),
    ),
  );

  // 8. Rewind preview before B undoes ONLY B (1 turn, keeping C's file edit);
  //    rewind preview before C undoes BOTH C and B (2 turns, restoring note.txt!).
  const previewBeforeB = await core.rewind.preview({ conversationId: parentId, requestId: reqB });
  assert.equal(previewBeforeB.undoneTurns, 1);
  assert.equal(previewBeforeB.files.length, 0, 'rewinding before B must keep C file edits');

  const previewBeforeC = await core.rewind.preview({ conversationId: parentId, requestId: reqC });
  assert.equal(previewBeforeC.undoneTurns, 2);
  assert.equal(previewBeforeC.files.length, 1, 'rewinding before C must include C file edit');
  assert.equal(previewBeforeC.files[0]!.path, targetFile);
});

test('Finding 4: activity projection exposes activeRequestId for streaming turn in both directions (owner active + report queued, report active + owner queued)', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-activity-active-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let ownerResp: ServerResponse | undefined;
  let reportResp: ServerResponse | undefined;

  const server = await gateway((body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastUser.includes('STREAM_OWNER_A')) {
      ownerResp = response;
      response.write(chunk({ role: 'assistant', content: 'Streaming owner answer...' }));
      return;
    }
    if (lastUser.includes('STREAM_REPORT_B')) {
      reportResp = response;
      response.write(chunk({ role: 'assistant', content: 'Streaming report answer...' }));
      return;
    }
    response.end(streamed('Owner C done'));
  });
  t.after(() => server.close());

  let convApi!: ConversationsApi;
  const probe = defineModule(ctx => ({
    name: 'test-activity-probe',
    start() {
      convApi = ctx.use('conversations');
    },
  }));

  const core = await openCore(root, { env: server.env(), extra: [probe] });
  t.after(() => core.close());

  const parentId = await core.root();
  const { streamId } = await core.activity.attach({ conversationId: parentId });
  const events: ActivityEvent[] = [];
  const pollAll = async () => {
    events.push(...(await core.activity.poll({ streamId })));
  };

  // Direction 1: Owner A actively streaming while background report B is queued.
  const reqA = randomUUID();
  const reqB = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'STREAM_OWNER_A', reqA));
  await until(() => ownerResp !== undefined, 'owner A did not reach gateway');

  await convApi.admitInternalReport({
    conversationId: parentId,
    requestId: reqB,
    message:
      '[Background task finished · task-act-1 · Activity test]\nSource: background task report (not from the owner)\nKind: explore\n\nSTREAM_REPORT_B',
    report: {
      taskId: 'task-act-1',
      status: 'finished',
      kind: 'explore',
      description: 'Activity test',
    },
  });

  let activeWhileOwnerStreams: string | undefined;
  await until(async () => {
    await pollAll();
    const match = [...events].reverse().find(
      event =>
        event.kind !== 'resync_required' &&
        event.projection.status === 'running' &&
        event.projection.provisional?.text.includes('Streaming owner answer') &&
        event.projection.requests.some(r => r.requestId === reqB && r.status === 'pending'),
    );
    if (match && match.kind !== 'resync_required') {
      activeWhileOwnerStreams = match.projection.activeRequestId;
      return true;
    }
    return false;
  }, 'activity never showed owner streaming with queued report');
  assert.equal(activeWhileOwnerStreams, reqA, 'activeRequestId must point to owner A, not queued report B');

  // Finish owner A -> report B starts streaming; queue owner C behind report B.
  ownerResp!.end(`${chunk({}, 'stop')}data: [DONE]\n\n`);
  await until(() => reportResp !== undefined, 'report B did not start streaming');

  const reqC = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: reqC,
      message: 'QUEUED_OWNER_C',
      mode: 'followUp',
    }),
  );

  let activeWhileReportStreams: string | undefined;
  await until(async () => {
    await pollAll();
    const match = [...events].reverse().find(
      event =>
        event.kind !== 'resync_required' &&
        event.projection.status === 'running' &&
        event.projection.provisional?.text.includes('Streaming report answer') &&
        event.projection.requests.some(r => r.requestId === reqC && r.status === 'pending'),
    );
    if (match && match.kind !== 'resync_required') {
      activeWhileReportStreams = match.projection.activeRequestId;
      return true;
    }
    return false;
  }, 'activity never showed report streaming with queued owner');
  assert.equal(activeWhileReportStreams, reqB, 'activeRequestId must point to report B, not queued owner C');

  reportResp!.end(`${chunk({}, 'stop')}data: [DONE]\n\n`);
  await settled(core, parentId);
  await core.activity.detach({ streamId });
});

test('Finding 6: restoring model configuration resumes an already-admitted report with reported_at set', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-models-restore-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdReportAnswer = true;
  let reportAnswerHits = 0;

  const server = await gateway((body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    if (lastUser.includes('ALREADY_ADMITTED_REPORT')) {
      reportAnswerHits++;
      if (holdReportAnswer) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Settled after model configuration restored'));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  // Phase 1: admit report (and mark reported_at set in tasks.sqlite), close Core 1 while parent is still answering it.
  let convApi!: ConversationsApi;
  const probe1 = defineModule(ctx => ({
    name: 'test-restore-probe-1',
    start() {
      convApi = ctx.use('conversations');
    },
  }));

  let core = await openCore(root, { env: server.env(), extra: [probe1] });
  const parentId = await core.root();
  const taskId = randomUUID();
  const reportReqId = reportRequestIdFor(taskId);
  const reportMsg =
    `[Background task finished · ${taskId} · Restore models]\nSource: background task report (not from the owner)\nKind: explore\n\nALREADY_ADMITTED_REPORT`;

  await convApi.admitInternalReport({
    conversationId: parentId,
    requestId: reportReqId,
    message: reportMsg,
    report: { taskId, status: 'finished', kind: 'explore', description: 'Restore models' },
  });
  await until(() => reportAnswerHits === 1, 'report did not start answering in Core 1');
  await core.close();

  // Persist the task row as finished with reported_at already set (nothing left for task reconciliation to report).
  const ledger = await openTasksLedger(join(root, 'data', 'modules', 'task'), () => Date.now());
  ledger.insertQueued({
    id: taskId,
    ownerConversationId: parentId,
    childRequestId: randomUUID(),
    kind: 'explore',
    description: 'Restore models',
    prompt: 'check',
  });
  ledger.finish(taskId, 'ALREADY_ADMITTED_REPORT');
  ledger.markReported(taskId);
  ledger.close();

  // Phase 2: reopen Core 2 WITHOUT model env -> scheduling stays paused.
  holdReportAnswer = false;
  let recoveredWait!: Promise<void>;
  let inspectScheduling!: () => Promise<string>;
  const probe2 = defineModule(ctx => ({
    name: 'test-restore-probe-2',
    start() {
      recoveredWait = ctx.use('conversations').recovered();
      inspectScheduling = async () => (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling;
    },
  }));

  core = await openCore(root, { extra: [probe2] });
  try {
    assert.equal(await core.models.readiness({}), 'not_configured');
    await recoveredWait;
    assert.equal(await inspectScheduling(), 'paused');
    assert.equal(reportAnswerHits, 1);

    // Restore model configuration via models.save -> deferred conversation recovery must resume scheduling
    // and settle the already-admitted report automatically.
    const modelConfig: ModelInput = {
      gateway: {
        name: 'Local',
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'restored-key',
        models: [
          { id: 'offline', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
        ],
      },
      defaultModel: 'offline',
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await core.models.save(modelConfig);
    assert.equal(await core.models.readiness({}), 'ready');

    const finalSnap = await settled(core, parentId);
    assert.equal(await inspectScheduling(), 'running');
    assert.equal(finalSnap.turns.find(t => t.requestId === reportReqId)?.status, 'answered');
    assert.ok(
      finalSnap.items.some(
        item =>
          item.type === 'message' &&
          item.role === 'wivyn' &&
          item.text.includes('Settled after model configuration restored'),
      ),
    );
  } finally {
    await core.close();
  }
});

test('Finding 7: upgrading from main reconciles legacy unreported and reported admissions without conflict and preserves report identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-legacy-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    if (lastUser.includes('LEGACY_UNREPORTED_SUMMARY')) {
      response.end(streamed('Reply to legacy unreported'));
      return;
    }
    if (lastUser.includes('LEGACY_REPORTED_SUMMARY')) {
      response.end(streamed('Reply to legacy reported'));
      return;
    }
    response.end(streamed('Owner reply'));
  });
  t.after(() => server.close());

  // Phase 1: simulate main's legacy admissions (no origin, no report metadata, no custom entry, old header).
  const legacyUnreportedTaskId = randomUUID();
  const legacyReportedTaskId = randomUUID();
  const legacyUnreportedReqId = reportRequestIdFor(legacyUnreportedTaskId);
  const legacyReportedReqId = reportRequestIdFor(legacyReportedTaskId);
  let parentId = '';

  {
    let convApi!: ConversationsApi;
    const legacyInjector = defineModule(ctx => ({
      name: 'test-legacy-injector',
      start() {
        convApi = ctx.use('conversations');
      },
    }));
    const core1 = await openCore(root, { env: server.env(), extra: [legacyInjector] });
    parentId = await core1.root();

    const ledger1 = await openTasksLedger(join(root, 'data', 'modules', 'task'), () => Date.now());
    ledger1.insertQueued({
      id: legacyUnreportedTaskId,
      ownerConversationId: parentId,
      childRequestId: randomUUID(),
      kind: 'explore',
      description: 'Legacy unreported task',
      prompt: 'p1',
    });
    ledger1.finish(legacyUnreportedTaskId, 'LEGACY_UNREPORTED_SUMMARY');
    const rowUnreported = ledger1.get(legacyUnreportedTaskId)!;

    ledger1.insertQueued({
      id: legacyReportedTaskId,
      ownerConversationId: parentId,
      childRequestId: randomUUID(),
      kind: 'explore',
      description: 'Legacy reported task',
      prompt: 'p2',
    });
    ledger1.finish(legacyReportedTaskId, 'LEGACY_REPORTED_SUMMARY');
    ledger1.markReported(legacyReportedTaskId);
    const rowReported = ledger1.get(legacyReportedTaskId)!;
    ledger1.close();

    const legacyMsg1 = renderLegacyBackgroundTaskReport(rowUnreported);
    const legacyMsg2 = renderLegacyBackgroundTaskReport(rowReported);
    assert.ok(!legacyMsg1.includes('Source: background task report'));

    const conv = await convApi.resolve(parentId);
    for (const [requestId, message] of [
      [legacyUnreportedReqId, legacyMsg1],
      [legacyReportedReqId, legacyMsg2],
    ] as const) {
      await conv.commit(async tx => {
        await conv.admit(tx, {
          type: 'input',
          content: message,
          requestId,
          whenBusy: 'followUp',
          onAbort: 'keep',
        });
        const doc = await tx.doc(Admissions, conv.id);
        doc.requests.push({
          requestId,
          admittedAt: Date.now(),
          message,
          mode: 'followUp',
        });
      }, BACKGROUND_CONTEXT);
    }
    await settled(core1, parentId);
    await core1.close();
  }

  // Phase 2: reopen with upgraded core. Unreported legacy row must reconcile without conflict,
  // and both legacy reports must project as backgroundTask reports and stay excluded from owner consumers.
  let convApi2!: ConversationsApi;
  let taskApi2!: TaskApi;
  const probe2 = defineModule(ctx => ({
    name: 'test-legacy-probe-2',
    start() {
      convApi2 = ctx.use('conversations');
      taskApi2 = ctx.use('task');
    },
  }));
  const core2 = await openCore(root, { env: server.env(), extra: [probe2] });
  try {
    await until(
      () => taskApi2.getTask(parentId, legacyUnreportedTaskId)?.reportedAt !== null,
      'legacy unreported task never marked reported after upgrade',
    );
    const snap = await settled(core2, parentId);
    assert.equal(snap.turns.length, 2, 'must not create duplicate turns on legacy reconciliation');

    for (const [reqId, taskId] of [
      [legacyUnreportedReqId, legacyUnreportedTaskId],
      [legacyReportedReqId, legacyReportedTaskId],
    ] as const) {
      const turn = snap.turns.find(t => t.requestId === reqId);
      assert.equal(turn?.status, 'answered');
      assert.deepEqual(turn?.source, { kind: 'backgroundTask', taskId, status: 'finished' });
      const msgItem = snap.items.find(
        (item): item is Extract<TranscriptItem, { type: 'message' }> =>
          item.type === 'message' && item.role === 'owner' && item.requestId === reqId,
      );
      assert.deepEqual(msgItem?.source, { kind: 'backgroundTask', taskId, status: 'finished' });
      await assert.rejects(
        () => core2.conversations.dequeue({ conversationId: parentId, requestId: reqId }),
        error => errorCode(error) === 'cannot_dequeue_report',
      );
    }

    const searchMsgs = await convApi2.messages(parentId);
    assert.equal(
      searchMsgs.messages.filter(m => m.role === 'owner').length,
      0,
      'legacy reports must not appear as owner messages in search',
    );
    const evidence = await convApi2.evidenceTurns(parentId);
    assert.ok(evidence.every(e => e.owner === ''));
    const runs = await convApi2.settledRuns(parentId);
    assert.ok(runs.every(r => r.owner === ''));
  } finally {
    await core2.close();
  }
});

test('Finding 8: background batch rejects top-level and per-item mode dry_run before memoization or ledger insertion', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-batch-dryrun-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const toolErrors: Array<{ callId: string; text: string }> = [];

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('TOP_LEVEL_DRY_RUN_BATCH')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'call_batch_top_dry',
            name: 'task',
            arguments: {
              background: true,
              mode: 'dry_run',
              tasks: [
                { kind: 'general', description: 'Batch item A', prompt: 'Do A' },
                { kind: 'general', description: 'Batch item B', prompt: 'Do B' },
              ],
            },
          }),
        );
        return;
      }
      toolErrors.push({ callId: 'call_batch_top_dry', text: String(toolMsgs[0]!.content) });
      response.end(streamed('Top-level dry_run rejected'));
      return;
    }

    if (lastUser.includes('PER_ITEM_DRY_RUN_BATCH')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'call_batch_item_dry',
            name: 'task',
            arguments: {
              background: true,
              tasks: [
                { kind: 'general', description: 'Batch item C', prompt: 'Do C' },
                { kind: 'general', description: 'Batch item D', prompt: 'Do D', mode: 'dry_run' },
              ],
            },
          }),
        );
        return;
      }
      toolErrors.push({ callId: 'call_batch_item_dry', text: String(toolMsgs[0]!.content) });
      response.end(streamed('Per-item dry_run rejected'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  const observer = makeObserver();
  const core = await openCore(root, { env: server.env(), extra: [observer.module] });
  t.after(() => core.close());

  const parentId = await core.root();

  await core.conversations.submit(submitInput(parentId, 'TOP_LEVEL_DRY_RUN_BATCH'));
  const snap1 = await settled(core, parentId);
  assert.ok(toolErrors.some(e => e.callId === 'call_batch_top_dry' && e.text.includes('dry_run')));
  const toolItem1 = snap1.items.find(
    (item): item is Extract<TranscriptItem, { type: 'tool' }> =>
      item.type === 'tool' && item.callId === 'call_batch_top_dry',
  );
  assert.equal(toolItem1?.status, 'error');
  assert.equal(observer.task().listTasks(parentId).length, 0, 'no ledger rows for rejected top-level dry_run');

  await core.conversations.submit(submitInput(parentId, 'PER_ITEM_DRY_RUN_BATCH'));
  const snap2 = await settled(core, parentId);
  assert.ok(toolErrors.some(e => e.callId === 'call_batch_item_dry' && e.text.includes('dry_run')));
  const toolItem2 = snap2.items.find(
    (item): item is Extract<TranscriptItem, { type: 'tool' }> =>
      item.type === 'tool' && item.callId === 'call_batch_item_dry',
  );
  assert.equal(toolItem2?.status, 'error');
  assert.equal(observer.task().listTasks(parentId).length, 0, 'no ledger rows for rejected per-item dry_run');
});

test('Review2 Finding 1 & 2: shared pre-resume barrier blocks pulse exploration abort, pending forgetting edits, cancel, and ordinary submit replay until cleanup succeeds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-r2-barrier-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdChild = true;
  let holdParent = false;
  let childHits = 0;
  let rejectedHits = 0;
  let pulseHits = 0;
  let taskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_BARRIER_STOP')) {
      childHits++;
      if (holdChild) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('STOPPED CHILD MUST NEVER RUN'));
      return;
    }

    if (lastUser.includes('SHOULD_NEVER_REPLAY_AFTER_REJECT')) {
      rejectedHits++;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('REJECTED SUBMISSION MUST NEVER EXECUTE'));
      return;
    }

    if (lastUser.includes('PULSE_EXPLORE_PROMPT')) {
      pulseHits++;
      return;
    }

    if (lastUser.includes('PENDING_PARENT_TURN')) {
      if (holdParent) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Parent turn settled'));
      return;
    }

    if (lastUser.includes('DISPATCH_BARRIER_STOP')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_barrier_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Crash before cleanup with competing paths',
              prompt: 'CHILD_BARRIER_STOP',
              background: true,
            },
          }),
        );
        return;
      }
      taskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${taskId}`));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Parent healthy'));
  });
  t.after(() => server.close());

  // Phase 1: create live background child, a persisted Pulse exploration conversation, a pending parent turn,
  // and a pending context_edits row in pulse.sqlite.
  let conv1!: ConversationsApi;
  let pulse1!: PulseApi;
  const probe1 = defineModule(ctx => ({
    name: 'test-r2-barrier-probe-1',
    start() {
      conv1 = ctx.use('conversations');
      pulse1 = ctx.use('pulse');
    },
  }));
  let core = await openCore(root, { env: server.env(), extra: [probe1] });
  await pulse1.whenReady();
  const parentId = await core.root();
  const initialReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'DISPATCH_BARRIER_STOP', initialReqId));
  await settled(core, parentId);
  assert.ok(taskId);
  await until(() => childHits === 1, 'child never reached gateway');

  const initialEntryId = await conv1.requestEntry(parentId, initialReqId);
  assert.ok(initialEntryId !== undefined);

  // Create a persisted Pulse exploration conversation with a pending submission so exploration.start() must abort it.
  const pulseConvId = randomUUID();
  await conv1.exploration({ conversationId: pulseConvId, cwd: root, title: 'Persisted exploration' });
  await conv1.appendExploration({
    conversationId: pulseConvId,
    requestId: randomUUID(),
    message: 'PULSE_EXPLORE_PROMPT',
  });
  await until(() => pulseHits === 1, 'pulse exploration never started');

  // Leave an active pending parent turn on restart so concurrent cancel() targets a live pending request.
  holdParent = true;
  const pendingParentReqId = randomUUID();
  await core.conversations.submit(submitInput(parentId, 'PENDING_PARENT_TURN', pendingParentReqId));
  await new Promise(resolve => setTimeout(resolve, 80));

  await core.close();

  // Mark background child as stopped + cleanup_pending = 1.
  const taskDb = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
  const ts = Date.now();
  taskDb
    .prepare(
      `UPDATE background_tasks
       SET status = 'stopped', ended_at = ?, reported_at = ?, cleanup_pending = 1
       WHERE id = ?`,
    )
    .run(ts, ts, taskId);
  taskDb.close();

  // Insert a pending context_edits row in pulse.sqlite so forgetting.recover() wants to write to parentId on startup.
  const pulseDb = new DatabaseSync(join(root, 'data', 'modules', 'pulse', 'pulse.sqlite'));
  pulseDb
    .prepare(
      `INSERT INTO context_edits (id, conversation_id, request_id, entry_id, messages, state, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run(
      'edit-barrier-1',
      parentId,
      initialReqId,
      initialEntryId,
      JSON.stringify([{ role: 'user', content: [{ type: 'text', text: 'DISPATCH_BARRIER_STOP' }], timestamp: ts }]),
      ts,
    );
  pulseDb.close();

  // Phase 2: reopen Core 2 with transient abortTask failure. Competing paths must NOT enable scheduling.
  holdChild = false;
  holdParent = false;
  let failAbort = true;
  let abortAttempts = 0;
  let recoveredWait!: Promise<void>;
  let inspectScheduling!: () => Promise<string>;
  let taskApi2!: TaskApi;
  let pulseApi2!: PulseApi;
  let convApi2!: ConversationsApi;
  const workingEvents: Array<{ id: string; working: boolean; activity?: WorkingActivity | undefined }> = [];

  const faultProbe = defineModule(ctx => ({
    name: 'test-r2-barrier-fault',
    start() {
      convApi2 = ctx.use('conversations');
      recoveredWait = convApi2.recovered();
      taskApi2 = ctx.use('task');
      pulseApi2 = ctx.use('pulse');
      convApi2.onWorking((id, working, activity) => {
        workingEvents.push({ id, working, activity });
      });
      const harness = ctx.harness();
      inspectScheduling = async () => (await harness.inspect(BACKGROUND_CONTEXT)).scheduling;
      const origAbortTask = harness.abortTask.bind(harness);
      harness.abortTask = (async (...args: Parameters<typeof harness.abortTask>) => {
        abortAttempts++;
        if (failAbort) throw new Error('transient_abort_task_error');
        return origAbortTask(...args);
      }) as typeof harness.abortTask;
    },
  }));

  core = await openCore(root, { env: server.env(), extra: [faultProbe] });
  try {
    await recoveredWait;
    await until(() => abortAttempts >= 1, 'pre-resume abortTask was never attempted');
    await new Promise(resolve => setTimeout(resolve, 120));

    // Concurrent parent cancel must reject with runtime_unavailable and NOT resume scheduling.
    await assert.rejects(
      () => core.conversations.cancel({ conversationId: parentId, requestId: pendingParentReqId }),
      error => errorCode(error) === 'runtime_unavailable',
    );

    // Concurrent pulse.forget must also reject with runtime_unavailable and NOT resume scheduling.
    await assert.rejects(
      () => pulseApi2.forget({ nodeId: 'non-existent-node' }),
      error => errorCode(error) === 'runtime_unavailable',
    );

    // Ordinary submit must reject with runtime_unavailable WITHOUT persisting admission or emitting working events.
    const rejectedReqId = randomUUID();
    const workingCountBefore = workingEvents.length;
    await assert.rejects(
      () => core.conversations.submit(submitInput(parentId, 'SHOULD_NEVER_REPLAY_AFTER_REJECT', rejectedReqId)),
      error => errorCode(error) === 'runtime_unavailable',
    );
    assert.equal(workingEvents.length, workingCountBefore, 'rejected submit must not emit working notifications');

    // Already admitted and submitted request must STILL be recognized idempotently without runtime_unavailable.
    const idempotentAck = await core.conversations.submit(
      submitInput(parentId, 'DISPATCH_BARRIER_STOP', initialReqId),
    );
    assert.equal(idempotentAck.requestId, initialReqId);
    assert.equal(idempotentAck.durable, true);

    // Rejected submission must NOT be in Admissions.
    const snapWhileBlocked = await core.conversations.snapshot({ conversationId: parentId });
    assert.equal(
      snapWhileBlocked.turns.some(turn => turn.requestId === rejectedReqId),
      false,
      'rejected submission must not be persisted in Admissions',
    );

    // Scheduling MUST still be paused, stopped child must not have resumed, and context_edits must still be pending.
    assert.equal(await inspectScheduling(), 'paused');
    assert.equal(childHits, 1, 'stopped child must not resume while cleanup fails');
    assert.equal(pulseHits, 1, 'persisted pulse exploration must not resume');
    assert.equal(taskApi2.getTask(parentId, taskId)?.cleanupPending, true);

    // Release the transient fault: cleanup succeeds, pulse startup finishes forgetting edits, and scheduling resumes.
    failAbort = false;
    await until(
      () => taskApi2.getTask(parentId, taskId)?.cleanupPending === false,
      'retried pre-resume cleanup never cleared cleanup_pending',
    );
    await pulseApi2.whenReady();
    await settled(core, parentId);

    // Verify pending context_edits was applied cleanly after pre-resume cleanup succeeded.
    const verifyPulseDb = new DatabaseSync(join(root, 'data', 'modules', 'pulse', 'pulse.sqlite'));
    const pendingEdits = Number(
      verifyPulseDb.prepare("SELECT count(*) AS n FROM context_edits WHERE state='pending'").get()!.n,
    );
    verifyPulseDb.close();
    assert.equal(pendingEdits, 0, 'pending context_edits must apply once pre-resume cleanup succeeds');

    // Verify neither the stopped child nor the rejected ordinary submission ever executed.
    assert.equal(childHits, 1, 'stopped child must never execute after cleanup succeeds');
    assert.equal(rejectedHits, 0, 'rejected ordinary submission must never replay after recovery succeeds');
    const snapAfter = await core.conversations.snapshot({ conversationId: parentId });
    assert.equal(snapAfter.turns.some(turn => turn.requestId === rejectedReqId), false);

    // Fresh ordinary submission succeeds normally now that recovery completed.
    await core.conversations.submit(submitInput(parentId, 'Post-recovery check'));
    await settled(core, parentId);
  } finally {
    await core.close();
  }
});

test('Review2 Finding 3: queued legacy report blocks dequeue during delayed and failed migration, and failed migration retries independently', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-r2-legacy-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdParent = true;
  const heldParentResponses: ServerResponse[] = [];
  let holdChild = true;
  let childHits = 0;
  let stoppedTaskId = '';

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('CHILD_DELAY_CLEANUP')) {
      childHits++;
      if (holdChild) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('STOPPED CHILD MUST NOT RUN'));
      return;
    }

    if (lastUser.includes('DISPATCH_DELAY_CLEANUP')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        response.end(
          toolCalls({
            id: 'bg_delay_1',
            name: 'task',
            arguments: {
              kind: 'explore',
              description: 'Delay cleanup',
              prompt: 'CHILD_DELAY_CLEANUP',
              background: true,
            },
          }),
        );
        return;
      }
      stoppedTaskId = extractTaskIds(String(toolMsgs[0]!.content))[0] ?? '';
      response.end(streamed(`Dispatched ${stoppedTaskId}`));
      return;
    }

    if (lastUser.includes('HOLD_PARENT_FOR_QUEUE')) {
      if (holdParent) {
        heldParentResponses.push(response);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Parent released'));
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  const legacyTaskId = randomUUID();
  const legacyReqId = reportRequestIdFor(legacyTaskId);
  let parentId = '';
  let legacyMessage = '';

  // Phase 1: create stopped child + a running parent turn + a queued legacy report (no origin/report, pi.user).
  {
    let conv1!: ConversationsApi;
    const probe1 = defineModule(ctx => ({
      name: 'test-r2-legacy-race-1',
      start() {
        conv1 = ctx.use('conversations');
      },
    }));
    const core1 = await openCore(root, { env: server.env(), extra: [probe1] });
    parentId = await core1.root();

    await core1.conversations.submit(submitInput(parentId, 'DISPATCH_DELAY_CLEANUP'));
    await settled(core1, parentId);
    await until(() => childHits === 1, 'stopped child never hit gateway');

    // Keep parent busy with a held turn so the legacy report remains queued in pi.inbox.
    await core1.conversations.submit(submitInput(parentId, 'HOLD_PARENT_FOR_QUEUE'));
    await new Promise(resolve => setTimeout(resolve, 80));

    // Seed an already-reported legacy finished row in tasks.sqlite and a matching legacy queued submission.
    const ledger = await openTasksLedger(join(root, 'data', 'modules', 'task'), () => Date.now());
    ledger.insertQueued({
      id: legacyTaskId,
      ownerConversationId: parentId,
      childRequestId: randomUUID(),
      kind: 'explore',
      description: 'Legacy queued report',
      prompt: 'Inspect queued report',
      reportRequestId: legacyReqId,
    });
    ledger.finish(legacyTaskId, 'LEGACY_QUEUED_RESULT_BODY');
    ledger.markReported(legacyTaskId);
    const legacyRow = ledger.get(legacyTaskId)!;
    ledger.close();

    legacyMessage = renderLegacyBackgroundTaskReport(legacyRow);
    const parentHandle = await conv1.resolve(parentId);
    await parentHandle.submit(
      {
        type: 'input',
        content: legacyMessage,
        requestId: legacyReqId,
        whenBusy: 'followUp',
        onAbort: 'keep',
      },
      BACKGROUND_CONTEXT,
    );
    await parentHandle.commit(async tx => {
      const doc = await tx.doc(Admissions, parentHandle.id);
      doc.requests.push({
        requestId: legacyReqId,
        admittedAt: Date.now(),
        message: legacyMessage,
        mode: 'followUp',
      });
    }, BACKGROUND_CONTEXT);

    await core1.close();
  }

  // Mark the background child stopped + cleanup_pending = 1.
  const taskDb = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
  const ts = Date.now();
  taskDb
    .prepare(
      `UPDATE background_tasks
       SET status = 'stopped', ended_at = ?, reported_at = ?, cleanup_pending = 1
       WHERE id = ?`,
    )
    .run(ts, ts, stoppedTaskId);
  taskDb.close();

  // Phase 2: reopen with BOTH delayed cleanup (abortTask fails) AND a transient failure in reconcileLegacyReport.
  holdChild = false;
  let failAbort = true;
  let failMigration = true;
  let migrationAttempts = 0;
  let conv2!: ConversationsApi;
  let harness2!: Harness;
  let recoveredWait!: Promise<void>;

  const probe2 = defineModule(ctx => ({
    name: 'test-r2-legacy-race-2',
    start() {
      conv2 = ctx.use('conversations');
      recoveredWait = conv2.recovered();
      harness2 = ctx.harness();
      const origAbortTask = harness2.abortTask.bind(harness2);
      harness2.abortTask = (async (...args: Parameters<typeof harness2.abortTask>) => {
        if (failAbort) throw new Error('transient_abort_task_error');
        return origAbortTask(...args);
      }) as typeof harness2.abortTask;

      const origReconcile = conv2.reconcileLegacyReport.bind(conv2);
      conv2.reconcileLegacyReport = (async (...args: Parameters<typeof conv2.reconcileLegacyReport>) => {
        migrationAttempts++;
        if (failMigration) throw new Error('transient_migration_error');
        return origReconcile(...args);
      }) as typeof conv2.reconcileLegacyReport;
    },
  }));

  const core2 = await openCore(root, { env: server.env(), extra: [probe2] });
  try {
    await recoveredWait;
    await new Promise(resolve => setTimeout(resolve, 80));

    // A. While cleanup is failing (migration hasn't even run yet): snapshot and dequeue MUST already recognize report.
    const snapDelayed = await core2.conversations.snapshot({ conversationId: parentId });
    const queuedDelayed = snapDelayed.queued.find(q => q.requestId === legacyReqId);
    assert.deepEqual(queuedDelayed?.source, {
      kind: 'backgroundTask',
      taskId: legacyTaskId,
      status: 'finished',
    });
    await assert.rejects(
      () => core2.conversations.dequeue({ conversationId: parentId, requestId: legacyReqId }),
      error => errorCode(error) === 'cannot_dequeue_report',
    );

    // B. Allow cleanup to succeed, while migration still fails transiently.
    failAbort = false;
    await until(() => migrationAttempts >= 1, 'legacy migration was never attempted');

    // Admissions still has unmigrated row, yet dequeue MUST STILL refuse via on-demand ledger linkage.
    await assert.rejects(
      () => core2.conversations.dequeue({ conversationId: parentId, requestId: legacyReqId }),
      error => errorCode(error) === 'cannot_dequeue_report',
    );

    // C. Release migration fault: independent retry must upgrade Admissions in place even though reported_at is set.
    failMigration = false;
    const parentHandle2 = await conv2.resolve(parentId);
    await until(async () => {
      const stored = await harness2.snapshot(Admissions, parentHandle2.id, BACKGROUND_CONTEXT);
      const row = stored?.requests.find(r => r.requestId === legacyReqId);
      return row?.origin === 'backgroundTask' && row?.report?.taskId === legacyTaskId;
    }, 'failed legacy migration never retried and upgraded Admissions');

    holdParent = false;
    for (const res of heldParentResponses.splice(0)) {
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(streamed('Parent released'));
      }
    }
    await settled(core2, parentId);
  } finally {
    await core2.close();
  }
});

test('Review2 Finding 4 & 5: upgrade reconciles pre-upgrade forks (missing mode) and rebuilds populated persistent search index', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-bg-r2-fork-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    if (lastUser.includes('OWNER_VISIBLE_ANCHOR_99')) {
      response.end(streamed('WIVYN_REPLY_TO_OWNER_99'));
      return;
    }
    response.end(streamed('WIVYN_REPLY_TO_LEGACY_REPORT_99'));
  });
  t.after(() => server.close());

  const legacyTaskId = randomUUID();
  const legacyReqId = reportRequestIdFor(legacyTaskId);
  let mainId = '';
  let forkId = '';

  // Phase 1: simulate pre-upgrade main conversation with owner message + legacy report, pre-upgrade fork
  // (missing mode/origin/report on inherited admission), and a populated pre-upgrade FTS index (user_version = 0).
  {
    let conv1!: ConversationsApi;
    const probe1 = defineModule(ctx => ({
      name: 'test-r2-fork-search-1',
      start() {
        conv1 = ctx.use('conversations');
      },
    }));
    const core1 = await openCore(root, { env: server.env(), extra: [probe1] });
    mainId = await core1.root();

    await core1.conversations.submit(submitInput(mainId, 'OWNER_VISIBLE_ANCHOR_99'));
    await settled(core1, mainId);

    const ledger = await openTasksLedger(join(root, 'data', 'modules', 'task'), () => Date.now());
    ledger.insertQueued({
      id: legacyTaskId,
      ownerConversationId: mainId,
      childRequestId: randomUUID(),
      kind: 'explore',
      description: 'Pre-upgrade forked report',
      prompt: 'Analyze fork',
      reportRequestId: legacyReqId,
    });
    ledger.finish(legacyTaskId, 'LEGACY_FORK_SEARCH_SECRET_TOKEN_77');
    ledger.markReported(legacyTaskId);
    const legacyRow = ledger.get(legacyTaskId)!;
    ledger.close();

    const legacyText = renderLegacyBackgroundTaskReport(legacyRow);
    const mainHandle = await conv1.resolve(mainId);
    await mainHandle.submit(
      {
        type: 'input',
        content: legacyText,
        requestId: legacyReqId,
        whenBusy: 'followUp',
        onAbort: 'keep',
      },
      BACKGROUND_CONTEXT,
    );
    await mainHandle.commit(async tx => {
      const doc = await tx.doc(Admissions, mainHandle.id);
      doc.requests.push({
        requestId: legacyReqId,
        admittedAt: Date.now(),
        message: legacyText,
        mode: 'followUp',
      });
    }, BACKGROUND_CONTEXT);
    await settled(core1, mainId);

    // Fork after the legacy report (pre-upgrade fork shape: inherited admission has no mode, no origin, no report).
    const forked = await core1.conversations.fork({
      conversationId: mainId,
      requestId: legacyReqId,
      title: 'Pre-upgrade Fork',
    });
    forkId = forked.conversationId;
    const forkHandle = await conv1.resolve(forkId);
    await forkHandle.commit(async tx => {
      const doc = await tx.doc(Admissions, forkHandle.id);
      const inheritedRow = doc.requests.find(r => r.requestId === legacyReqId);
      assert.ok(inheritedRow?.inherited);
      delete inheritedRow.origin;
      delete inheritedRow.report;
      delete inheritedRow.mode;
    }, BACKGROUND_CONTEXT);

    await core1.close();

    // Populate a pre-upgrade persistent search index (user_version = 0) with the legacy report indexed as owner.
    const indexDb = new DatabaseSync(join(root, 'data', 'modules', 'memory', 'index.sqlite'));
    indexDb.exec('PRAGMA user_version = 0; DELETE FROM messages; DELETE FROM conversations;');
    indexDb
      .prepare('INSERT INTO conversations (id, title, project, last) VALUES (?, ?, NULL, ?)')
      .run(mainId, 'Main', 999);
    indexDb
      .prepare('INSERT INTO conversations (id, title, project, last) VALUES (?, ?, NULL, ?)')
      .run(forkId, 'Pre-upgrade Fork', 999);
    indexDb
      .prepare('INSERT INTO messages (text, conversation, role, at) VALUES (?, ?, ?, ?)')
      .run(legacyText, mainId, 'owner', new Date().toISOString());
    indexDb
      .prepare('INSERT INTO messages (text, conversation, role, at) VALUES (?, ?, ?, ?)')
      .run(legacyText, forkId, 'owner', new Date().toISOString());
    indexDb.close();
  }

  // Phase 2: reopen with upgraded Core.
  let conv2!: ConversationsApi;
  let memory2!: MemoryApi;
  let harness2!: Harness;
  const probe2 = defineModule(ctx => ({
    name: 'test-r2-fork-search-2',
    start() {
      conv2 = ctx.use('conversations');
      memory2 = ctx.use('memory');
      harness2 = ctx.harness();
    },
  }));
  const core2 = await openCore(root, { env: server.env(), extra: [probe2] });
  try {
    // Wait until both main and pre-upgrade fork Admissions have been upgraded.
    const mainHandle2 = await conv2.resolve(mainId);
    const forkHandle2 = await conv2.resolve(forkId);
    await until(async () => {
      const mainDoc = await harness2.snapshot(Admissions, mainHandle2.id, BACKGROUND_CONTEXT);
      const forkDoc = await harness2.snapshot(Admissions, forkHandle2.id, BACKGROUND_CONTEXT);
      const mainRow = mainDoc?.requests.find(r => r.requestId === legacyReqId);
      const forkRow = forkDoc?.requests.find(r => r.requestId === legacyReqId);
      return (
        mainRow?.origin === 'backgroundTask' &&
        mainRow.report?.taskId === legacyTaskId &&
        forkRow?.origin === 'backgroundTask' &&
        forkRow.report?.taskId === legacyTaskId
      );
    }, 'legacy report was not reconciled in both main and pre-upgrade fork');

    // Fork snapshot, messages(), and evidenceTurns() must treat the inherited report as backgroundTask.
    const forkSnap = await core2.conversations.snapshot({ conversationId: forkId });
    const forkTurn = forkSnap.turns.find(t => t.requestId === legacyReqId);
    assert.deepEqual(forkTurn?.source, { kind: 'backgroundTask', taskId: legacyTaskId, status: 'finished' });
    assert.equal(forkTurn?.placed, true);

    const forkMessages = await conv2.messages(forkId);
    assert.equal(
      forkMessages.messages.some(m => m.text.includes('LEGACY_FORK_SEARCH_SECRET_TOKEN_77')),
      false,
      'inherited legacy report must be excluded from fork messages()',
    );
    const forkEvidence = await conv2.evidenceTurns(forkId);
    assert.equal(forkEvidence.find(e => e.requestId === legacyReqId)?.owner, '');

    // Further forks of the upgraded fork must propagate backgroundTask attribution.
    const fork2 = await core2.conversations.fork({
      conversationId: forkId,
      requestId: legacyReqId,
      title: 'Second Generation Fork',
    });
    const fork2Snap = await core2.conversations.snapshot({ conversationId: fork2.conversationId });
    assert.deepEqual(fork2Snap.turns.find(t => t.requestId === legacyReqId)?.source, {
      kind: 'backgroundTask',
      taskId: legacyTaskId,
      status: 'finished',
    });

    // Persistent search index must have rebuilt and dropped the stale owner-role legacy report rows.
    const staleSearch = await memory2.search('LEGACY_FORK_SEARCH_SECRET_TOKEN_77');
    assert.equal(staleSearch.sessions.length, 0, 'legacy report must not remain searchable as owner message');
    const ownerSearch = await memory2.search('OWNER_VISIBLE_ANCHOR_99');
    assert.ok(ownerSearch.sessions.length >= 1, 'real owner message must remain searchable after rebuild');
    const replySearch = await memory2.search('WIVYN_REPLY_TO_LEGACY_REPORT_99');
    assert.ok(replySearch.sessions.length >= 1, 'Wivyn reply to report must remain searchable after rebuild');
  } finally {
    await core2.close();
  }
});

test('Review2 Finding 9: sameSubmission isolates origin comparison when all other fields including report metadata match', () => {
  const input = SubmissionSchema.parse({
    schemaVersion: 1,
    conversationId: randomUUID(),
    requestId: randomUUID(),
    message: 'Identical body',
    mode: 'followUp',
  });
  const sharedReport: InternalReportMeta = {
    taskId: 'task-origin-iso',
    status: 'finished',
    kind: 'explore',
    description: 'Origin isolation check',
  };

  // Every field including report metadata matches, ONLY origin differs (backgroundTask vs undefined).
  assert.equal(
    sameSubmission(
      { message: input.message, mode: 'followUp', origin: 'backgroundTask', report: sharedReport },
      input,
      'backgroundTask',
      sharedReport,
    ),
    true,
  );
  assert.equal(
    sameSubmission(
      { message: input.message, mode: 'followUp', origin: 'backgroundTask', report: sharedReport },
      input,
      undefined,
      sharedReport,
    ),
    false,
    'origin mismatch must reject even when report metadata is identical',
  );

  // Every field including absent report metadata matches, ONLY origin differs (pulse vs owner undefined).
  assert.equal(
    sameSubmission(
      { message: input.message, mode: 'followUp', origin: 'pulse' },
      input,
      'pulse',
      undefined,
    ),
    true,
  );
  assert.equal(
    sameSubmission(
      { message: input.message, mode: 'followUp', origin: 'pulse' },
      input,
      undefined,
      undefined,
    ),
    false,
    'pulse vs owner origin mismatch must reject with no report metadata',
  );
});
