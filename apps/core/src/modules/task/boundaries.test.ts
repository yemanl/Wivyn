import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { until } from '../../testing/core.js';
import { createSubagentManager, type SubagentManagerDeps } from './background.js';
import { openTasksLedger, reportRequestIdFor } from './ledger.js';

const initial = {
  id: 'agent',
  ownerConversationId: 'owner',
  agentPath: '/root/work',
  taskName: 'work',
  delegatedTask: 'one',
  delegatedRequestId: 'one',
  childRequestId: 'one',
  description: 'work',
  prompt: 'one',
};
const next = {
  agentId: 'agent',
  submissionId: 'two',
  message: 'two',
  parentRequestId: 'request',
  kind: 'follow_up' as const,
  status: 'queued' as const,
};

async function fixture(
  t: TestContext,
  options?: {
    interruptDrainTimeoutMs?: number;
    reconcileRetryDelays?: readonly number[];
    models?: { readiness: () => string; onChange: (fn: () => void) => void };
  },
) {
  const dir = await mkdtemp(join(tmpdir(), 'subagent-boundary-'));
  let ledger = await openTasksLedger(dir, Date.now);
  const log: string[] = [];
  const submissions = new Map<string, unknown>();
  const done = {
    status: async () => ({ status: 'done' }),
    wait: async () => ({ status: 'done' }),
  };
  const handle = {
    id: 2,
    async abort() {
      log.push('abort');
    },
    async submit({ requestId }: { requestId: string }) {
      log.push(requestId);
      submissions.set(requestId, done);
      return done;
    },
  };
  const conversations = {
    findBackgroundChild: async () => undefined,
    submission: async (_: string, id: string) => submissions.get(id),
    recovered: async () => true,
    ensureRecovered: async () => true,
    onRecovered: () => () => {},
    requestResult: async () => ({ status: 'answered', finalAnswer: 'ok' }),
    appendChildRequest: async () => {},
    admitInternalReport: async () => {},
    resolve: async () => ({
      id: 1,
      entries: async () => ({ items: [] }),
    }),
  };
  const processes = {
    async killForChild() {
      log.push('drain');
    },
  };
  const harness = {
    conversation: async () => handle as typeof handle | undefined,
    commit: async () => {},
    snapshot: async () => undefined,
    inspect: async () => ({ scheduling: 'running', submissions: [], tasks: [] }),
  };
  const ctx = {
    has: (key: string) => key === 'processes' || (key === 'models' && Boolean(options?.models)),
    use: (key: string) =>
      key === 'processes' ? processes : key === 'models' ? options?.models : conversations,
    harness: () => harness,
    now: Date.now,
  };
  const manager = createSubagentManager({
    ctx,
    getLedger: () => ledger,
    interruptDrainTimeoutMs: options?.interruptDrainTimeoutMs,
    reconcileRetryDelays: options?.reconcileRetryDelays,
    coalesceMs: 0,
  } as unknown as SubagentManagerDeps);
  manager.start();
  t.after(async () => {
    await manager.stop();
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  });
  const reopen = async () => {
    ledger.close();
    ledger = await openTasksLedger(dir, Date.now);
    return ledger;
  };
  return {
    ledger,
    manager,
    log,
    reopen,
    dir,
    submissions,
    done,
    handle,
    harness,
    conversations,
    processes,
  };
}

for (const accepted of [false, true]) {
  test('FIFO restart after promotion, Pi acceptance = ' + accepted, async t => {
    const f = await fixture(t);
    const { ledger, manager, log } = f;
    ledger.insertPending(initial);
    ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
    ledger.enqueueSubmission(next);
    ledger.enqueueSubmission({ ...next, submissionId: 'three' });
    ledger.completeTurnAndEnqueueMailbox({
      agentId: 'agent',
      submissionId: 'one',
      turnNumber: 1,
      lastAgentMessage: 'done',
      resultSummary: 'done',
      mailboxMessageId: 'msg-1',
      mailboxBody: 'first',
      provenanceJson: '{}',
      originRequestId: 'request',
      keepRunning: true,
    });
    if (accepted) await f.handle.submit({ requestId: 'two' });
    const db = await f.reopen();
    assert.equal(db.get('agent')?.reportRequestId, reportRequestIdFor('agent', 2));
    assert.equal(db.getSubmission('agent', 'two')?.status, 'submitting');
    manager.ready();
    await until(() => db.get('agent')?.status === 'completed');
    assert.deepEqual(log, ['two', 'drain', 'three', 'drain']);
    assert.deepEqual(
      db.listSubmissions('agent').map(r => [r.status, r.turnNumber]),
      [
        ['completed', 1],
        ['completed', 2],
        ['completed', 3],
      ],
    );
  });
}

test('interrupt_agent transitions to interrupted without emitting FINAL_ANSWER', async t => {
  const f = await fixture(t);
  const { ledger, manager } = f;
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });

  f.submissions.set('one', f.done);
  const res = await manager.interruptAgent({
    treeId: 'owner',
    ownerConversationId: 'owner',
    callerPath: '/root',
    target: 'work',
  });
  assert.equal(res.ok, true);
  if (res.ok) assert.deepEqual(res.previousStatus, { status: 'running' });
  assert.equal(ledger.get('agent')?.status, 'interrupted');
  assert.equal(ledger.listPendingParentWakeMessages('owner').length, 0);
});
