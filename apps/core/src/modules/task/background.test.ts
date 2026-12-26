import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type TranscriptItem } from '@wivyn/protocol';
import type { EntryId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, defineModule } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { TASK_REPORT_ENTRY_KIND } from '../conversations/registry.js';
import type { ConversationsApi, InternalReportMeta } from '../conversations/types.js';
import type { TaskApi } from './index.js';
import { renderBackgroundTaskReport } from './background.js';
import { openTasksLedger, type BackgroundTaskRecord } from './ledger.js';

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

  // Owner submit with the same requestId and identical message must also reject due to origin mismatch.
  await assert.rejects(
    () => core.conversations.submit(submitInput(parentId, firstMessage, reportReqId)),
    error => errorCode(error) === 'request_id_conflict',
  );

  const snap = await core.conversations.snapshot({ conversationId: parentId });
  const matchingTurns = snap.turns.filter(turn => turn.requestId === reportReqId);
  assert.equal(matchingTurns.length, 1);
  assert.equal(matchingTurns[0]!.message, firstMessage);
  assert.equal(matchingTurns[0]!.status, 'answered');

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
