import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Conversation } from '@earendil-works/pi-durable';
import type { ModuleContext } from '../../runtime/module.js';
import { abortPiSubmissionsForRecords, confirmWithdrawals } from './background-control.js';
import { openTasksLedger } from './ledger.js';
import { createMailboxController, createMailboxWaiters } from './mailbox.js';
import { resolveCandidate } from '../proactivity/policy.js';
import type { ProactivityStore } from '../proactivity/store.js';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-delivery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = await openTasksLedger(dir, Date.now);
  t.after(() => ledger.close());
  const treeId = randomUUID();
  const id = randomUUID();
  const origin = randomUUID();
  const followup = randomUUID();
  const requestId = randomUUID();
  ledger.insertPending({
    id,
    treeId,
    ownerConversationId: treeId,
    agentPath: '/root/worker',
    taskName: 'worker',
    parentRequestId: origin,
    childRequestId: requestId,
    delegatedRequestId: requestId,
    delegatedTask: 'work',
    description: 'work',
    prompt: 'work',
  });
  ledger.markRunning(id);
  const writes: string[] = [];
  const wakes: string[] = [];
  const handle = {
    id: 1,
    async submit(input: { entry: { model: { content: string }[] } }) {
      writes.push(input.entry.model[0]!.content);
    },
    async commit(fn: (tx: unknown) => unknown) {
      return fn({ submissionByRequest: async () => undefined });
    },
    async admit(_tx: unknown, input: { entry: { model: { content: string }[] } }) {
      writes.push(input.entry.model[0]!.content);
    },
  } as unknown as Conversation;
  const ctx = {
    use: () => ({
      resolve: async () => handle,
      turns: async () => [{ requestId: origin, status: 'cancelled' }],
      submission: async () => undefined,
      admitInternalReport: async ({ message }: { message: string }) => {
        wakes.push(message);
      },
    }),
    now: Date.now,
    harness: () => ({ snapshot: async () => ({}) }),
  } as unknown as ModuleContext;
  const controller = createMailboxController({
    ctx,
    getLedger: () => ledger,
    modelsReady: () => true,
    isStopped: () => false,
    waiters: createMailboxWaiters(),
  });
  t.after(controller.clearTimers);
  function progress(recipient: string, body: string, wake = false) {
    ledger.enqueueMailboxMessage({
      treeId,
      messageId: randomUUID(),
      recipientAgentId: recipient,
      recipientPath: recipient === id ? '/root/worker' : '/root',
      senderAgentId: recipient === id ? treeId : id,
      senderPath: recipient === id ? '/root' : '/root/worker',
      body,
      kind: wake ? 'FINAL_ANSWER' : 'MESSAGE',
      wakeParent: wake,
      triggerTurn: false,
      subagentTurnNumber: 1,
      provenanceJson: '{}',
    });
  }
  function queue() {
    const submissionId = randomUUID();
    ledger.enqueueFollowup({
      treeId,
      agentId: id,
      parentRequestId: followup,
      submissionId,
      batchId: randomUUID(),
      effectiveMessage: 'joined task',
      mailboxInput: {
        treeId,
        messageId: randomUUID(),
        recipientAgentId: id,
        recipientPath: '/root/worker',
        senderAgentId: treeId,
        senderPath: '/root',
        body: 'joined task',
        kind: 'NEW_TASK',
        wakeParent: false,
        triggerTurn: true,
        originRequestId: followup,
        provenanceJson: '{}',
        submissionId,
      },
    });
    return submissionId;
  }
  return {
    ledger,
    controller,
    handle,
    writes,
    wakes,
    treeId,
    id,
    origin,
    followup,
    progress,
    queue,
    requestId,
  };
}

test('three full progress messages cannot starve an idle completion or race a passive drain', async t => {
  const { controller, ledger, handle, treeId, progress, writes, wakes } = await fixture(t);
  for (const c of ['a', 'b', 'c']) progress(treeId, c.repeat(4000));
  progress(treeId, 'completion', true);
  await Promise.all([
    controller.flushParentWake(treeId),
    controller.drainMailboxToActiveConversation(treeId, treeId, handle),
    controller.flushParentWake(treeId),
  ]);
  assert.equal(wakes.length, 1);
  assert.match(wakes[0]!, /completion/);
  assert.ok(writes.length);
  for (const c of ['a', 'b', 'c'])
    assert.equal([...writes, ...wakes].join('').split(c.repeat(4000)).length, 2);
  assert.equal(ledger.hasUndeliveredMailbox(treeId, treeId), false);
});

test('waiting child consumes a generation-time queued task once and retains both origins', async t => {
  const { controller, ledger, handle, treeId, id, writes, queue, followup, origin, requestId, wakes } =
    await fixture(t);
  const submission = queue();
  await controller.drainMailboxToActiveConversation(treeId, id, handle);
  await controller.drainMailboxToActiveConversation(treeId, id, handle);
  assert.deepEqual(writes, ['joined task']);
  assert.equal(ledger.getSubmission(id, submission)?.status, 'completed');
  assert.deepEqual(ledger.listPendingQueuedSubmissions(id), []);
  assert.deepEqual(ledger.turnOrigins(id, 1), [origin, followup]);
  ledger.recordSubagentFileChange({
    treeId,
    ownerConversationId: treeId,
    agentId: id,
    agentPath: '/root/worker',
    turnNumber: 1,
    originRequestId: origin,
    toolName: 'write',
    filePath: 'edited',
    parentEntryId: 42,
  });
  assert.equal(ledger.listSharedFileChangesByRequest(treeId, followup).length, 1);
  ledger.completeTurnAndEnqueueMailbox({
    agentId: id,
    submissionId: requestId,
    turnNumber: 1,
    lastAgentMessage: 'finished',
    resultSummary: 'finished',
    mailboxMessageId: randomUUID(),
    mailboxBody: 'finished',
    provenanceJson: '{}',
    originRequestId: origin,
  });
  await controller.flushParentWake(treeId);
  assert.equal(wakes.length, 1);
});

test('withdrawal failure keeps the individual queued steer available for retry', async t => {
  const { ledger, queue, id } = await fixture(t);
  const submission = queue();
  ledger.markSubmissionPiSubmitted(id, submission);
  ledger.setInterruptPending(id);
  let attempts = 0;
  const ctx = {
    use: () => ({
      submission: async () => ({
        abort: async () => {
          if (++attempts === 1) throw new Error('withdrawal failed');
        },
        status: async () => ({ status: attempts < 2 ? 'queued' : 'unanswered' }),
      }),
    }),
  } as unknown as ModuleContext;
  const withdraw = () => abortPiSubmissionsForRecords(ctx, 'child', ledger.cancellationRecords(id));
  await assert.rejects(withdraw(), /withdrawal failed/);
  await assert.rejects(confirmWithdrawals(ctx, 'child', ledger.cancellationRecords(id)), /not settled/);
  assert.equal(ledger.getSubmission(id, submission)?.status, 'queued');
  await withdraw();
  await confirmWithdrawals(ctx, 'child', ledger.cancellationRecords(id));
  assert.equal(attempts, 2);
});

test('coalesced task outreach suppresses mixed owner and routine contributors via requestId', () => {
  const store = {
    routes: (key: string) =>
      key === 'task:routine-task'
        ? [{ sourceKind: 'routine' as const, automationId: 'auto-1', topic: 'ops' }]
        : [],
  } as unknown as ProactivityStore;
  const ctx = {
    has: (name: string) => name === 'task',
    use: () => ({
      getTask: (_convId: string, id: string) =>
        id === 'owner-task'
          ? { id, outreachOrigin: 'owner' }
          : id === 'routine-task'
            ? { id, outreachOrigin: 'routine:auto-1' }
            : undefined,
      taskRouteKeys: ({ agentId }: { agentId: string }) => [agentId],
      taskContributorsForReport: (_convId: string, reqId: string) =>
        (reqId === 'coalesced-req' ? ['owner-task', 'routine-task'] : ['owner-task'])
          .map(agentId => ({ agentId, turnNumber: 1 })),
    }),
  } as unknown as ModuleContext;
  const base = {
    dedupKey: 'task:owner-task',
    sourceKind: 'task' as const,
    sourceId: 'owner-task',
    urgency: 'normal' as const,
    title: 'Background task completed',
    body: 'done',
    conversationId: 'conv-1',
    requestId: 'coalesced-req',
  };
  assert.equal(resolveCandidate(store, ctx, base).unresolvedOrigin, true);
  assert.equal(
    resolveCandidate(store, ctx, { ...base, requestId: 'single-req', contributorTaskIds: ['routine-task'] })
      .unresolvedOrigin,
    true,
  );
  assert.equal(
    resolveCandidate(store, ctx, { ...base, requestId: 'single-req' }).unresolvedOrigin,
    undefined,
  );
});
