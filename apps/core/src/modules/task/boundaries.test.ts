import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { until } from '../../testing/core.js';
import { createSubagentManager, type SubagentManagerDeps } from './background.js';
import { openTasksLedger, reportRequestIdFor } from './ledger.js';
import { recoverApplications, recoverFinalizations } from './storage-recovery.js';
import { collectFinalStatuses } from './wait.js';

const initial = {
  id: 'agent',
  ownerConversationId: 'owner',
  childRequestId: 'one',
  role: 'worker' as const,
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

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'subagent-boundary-'));
  let ledger = await openTasksLedger(dir, Date.now);
  const log: string[] = [];
  const submissions = new Map<string, unknown>();
  const done = {
    status: async () => ({ status: 'done' }),
    wait: async () => ({ status: 'done' }),
  };
  const handle = {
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
  };
  const processes = {
    async killForChild() {
      log.push('drain');
    },
  };
  const ctx = {
    has: (key: string) => key === 'processes',
    use: (key: string) => (key === 'processes' ? processes : conversations),
    harness: () => ({
      conversation: async () => handle,
      inspect: async () => ({ scheduling: 'paused', submissions: [], tasks: [] }),
    }),
  };
  const workspaces = {
    async cleanupPersistedLease() {
      log.push('unmount');
    },
  };
  const manager = createSubagentManager({
    ctx,
    getLedger: () => ledger,
    workspaces,
    childMounts: new Map(),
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
  return { ledger, manager, log, reopen, dir, submissions, done, handle, conversations, processes };
}

for (const accepted of [false, true]) {
  test('FIFO restart after promotion, Pi acceptance = ' + accepted, async t => {
    const f = await fixture(t);
    const { ledger, manager, log } = f;
    ledger.insertPending(initial);
    ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
    ledger.enqueueSubmission(next);
    ledger.enqueueSubmission({ ...next, submissionId: 'three' });
    ledger.completeTurnAndEnqueueReport({
      agentId: 'agent',
      submissionId: 'one',
      turnNumber: 1,
      lastAgentMessage: 'done',
      resultSummary: 'done',
      renderedReport: 'first',
      keepRunning: true,
    });
    if (accepted) await f.handle.submit({ requestId: 'two' });
    const db = await f.reopen();
    assert.equal(db.get('agent')?.reportRequestId, reportRequestIdFor('agent', 2));
    assert.equal(db.getSubmission('agent', 'two')?.status, 'submitting');
    manager.ready();
    await until(() => db.get('agent')?.status === 'completed');
    assert.deepEqual(log, ['two', 'three']);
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

test('failed queued launch drains processes, preserves failed cleanup, aborts tail and reports separately', async t => {
  const f = await fixture(t);
  const { ledger, manager, log } = f;
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.enqueueSubmission(next);
  ledger.enqueueSubmission({ ...next, submissionId: 'three' });
  f.submissions.set('one', f.done);
  f.conversations.appendChildRequest = async () => {
    throw new Error('launch failed');
  };
  f.processes.killForChild = async () => {
    log.push('timeout');
    throw new Error('timeout');
  };
  manager.ready();
  await until(() => ledger.get('agent')?.status === 'errored');
  assert.deepEqual(log, ['timeout']);
  assert.equal(ledger.get('agent')?.cleanupPending, true);
  assert.deepEqual(
    ledger.listSubmissions('agent').map(r => r.status),
    ['completed', 'failed', 'aborted'],
  );
  assert.deepEqual(
    ledger.listOutboxByAgent('agent').map(r => [r.turnNumber, r.status]),
    [
      [1, 'completed'],
      [2, 'errored'],
    ],
  );
  f.processes.killForChild = async () => {
    log.push('drained');
  };
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.cleanupPending, false);
  assert.deepEqual(log, ['timeout', 'drained']);
});

test('redirect abort failure retains obligation until original Pi submission drains', async t => {
  const { ledger, manager, submissions, handle, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => {
      log.push('terminated');
      return { status: 'unanswered' };
    },
  });
  const args = {
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: true,
    parentPlanning: false,
  };
  const abort = handle.abort;
  handle.abort = async () => {
    throw new Error('abort failed');
  };
  assert.equal((await manager.sendInput(args)).ok, false);
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  assert.equal(ledger.getSubmission('agent', 'one')?.status, 'active');
  handle.abort = abort;
  assert.equal((await manager.sendInput(args)).ok, true);
  assert.deepEqual(log, ['abort', 'terminated', 'drain', 'two']);
  assert.deepEqual(
    ledger.listSubmissions('agent').map(r => r.status),
    ['aborted', 'completed'],
  );
});

test('lost idle leases are released, accepted idle submissions fail before resume, failed initialization stays closed', async t => {
  const { ledger, manager, log, dir, submissions, done } = await fixture(t);
  for (const id of ['agent', 'idle', 'init']) {
    ledger.insertPending({
      ...initial,
      id,
      workspaceProjectCwd: dir,
      workspaceBranch: id,
      workspaceHandle: id,
      workspaceHomeDir: dir,
    });
    if (id === 'init') {
      ledger.failInit(id, 'create failed', true);
      continue;
    }
    ledger.markRunning(id, { childConversationId: id, childNativeId: id === 'agent' ? 2 : 3 });
    ledger.complete(id, 'done');
  }
  ledger.enqueueSubmission({ ...next, status: 'submitting' });
  submissions.set('two', done);
  assert.equal(ledger.countOpenByOwner('owner'), 3);
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.status, 'errored');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.equal(ledger.get('idle')?.status, 'completed');
  assert.deepEqual(ledger.persistedLeases(), []);
  assert.equal(log.filter(s => s === 'unmount').length, 3);
  assert.equal(ledger.countOpenByOwner('owner'), 2);
  assert.equal(ledger.reopen('init'), undefined);
});

test('live staged claims survive readiness, consumed waits hide branches and applied edits recover with identity', async t => {
  const { ledger, manager, dir, reopen } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done', { stagedBranch: 'branch', changedFiles: ['one'] });
  const edits = [{ action: 'write' as const, relPath: 'one', mode: 0o644, content: Buffer.from('new') }];
  ledger.insertStagedBranch({
    branch: 'branch',
    ownerConversationId: 'owner',
    agentId: 'agent',
    turnNumber: 1,
    projectCwd: dir,
    description: 'edit',
    edits,
    baselines: new Map(),
  });
  assert.equal(ledger.claimStagedBranchForApply('branch', 'owner').ok, true);
  manager.ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ledger.discardStagedBranch('branch', 'owner').ok, false);
  const id = JSON.stringify(['owner', 1, 'call']);
  ledger.prepareApplication(
    'branch',
    'owner',
    id,
    'apply-request',
    12,
    { changedFiles: ['one'], mergedFiles: [] },
    edits,
  );
  assert.throws(() => ledger.completeStagedBranchApply('branch', 'owner', 'other'));
  await writeFile(join(dir, 'one'), 'new', { mode: 0o644 });
  const db = await reopen();
  await recoverApplications(db);
  assert.equal(db.application('branch', 'owner')?.applied, true);
  assert.throws(() => db.completeStagedBranchApply('branch', 'owner', id));
  assert.deepEqual(
    db.listMergeEventsByRequest('owner', 'apply-request').map(e => [e.applicationCallId, e.changedFiles]),
    [['call', ['one']]],
  );
  assert.equal(collectFinalStatuses(db, 'owner', ['agent']).records[0]?.workspaceReport, null);
  assert.equal(db.get('agent')?.workspaceReport?.stagedBranch, 'branch');
});

test('post-checkpoint recovery records only confirmed host edits', async t => {
  const { ledger, dir, reopen } = await fixture(t);
  const row = ledger.insertPending(initial);
  ledger.beginFinalization(
    row,
    'owner-request',
    dir,
    1,
    ['one', 'two'].map(relPath => ({
      relPath,
      action: 'write',
      content: Buffer.from('accepted'),
      mode: 0o644,
    })),
  );
  await writeFile(join(dir, 'one'), 'accepted', { mode: 0o644 });
  const db = await reopen();
  await recoverFinalizations(db);
  assert.deepEqual(db.pendingFinalizations(), []);
  const [event] = db.listMergeEventsByRequest('owner', 'owner-request');
  assert.deepEqual(event?.changedFiles, ['one']);
  assert.deepEqual(event?.conflictFiles, ['two']);
});
