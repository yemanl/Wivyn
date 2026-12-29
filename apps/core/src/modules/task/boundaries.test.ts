import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ModuleError } from '../../runtime/module.js';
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
  const harness = {
    conversation: async () => handle as typeof handle | undefined,
    commit: async () => {},
    inspect: async () => ({ scheduling: 'paused', submissions: [], tasks: [] }),
  };
  const ctx = {
    has: (key: string) => key === 'processes' || (key === 'models' && Boolean(options?.models)),
    use: (key: string) =>
      key === 'processes' ? processes : key === 'models' ? options?.models : conversations,
    harness: () => harness,
  };
  const workspaces = {
    async acquire({ branch, projectCwd }: { branch: string; projectCwd: string }) {
      return {
        branch,
        workspaceHandle: `ws-${branch}`,
        mountPath: dir,
        projectCwd,
        warmStart: false,
        syncedFiles: 0,
        finalize: async () => ({ changedFiles: [], mergedFiles: [], conflictFiles: [], conflictDetails: [] }),
        resetToCheckpoint: async () => ({ workspaceHandle: `ws-${branch}`, mountPath: dir }),
        release: async () => {
          log.push('release');
        },
      };
    },
    async cleanupPersistedLease() {
      log.push('unmount');
    },
  };
  const manager = createSubagentManager({
    ctx,
    getLedger: () => ledger,
    workspaces,
    childMounts: new Map(),
    interruptDrainTimeoutMs: options?.interruptDrainTimeoutMs,
    reconcileRetryDelays: options?.reconcileRetryDelays,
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
  return { ledger, manager, log, reopen, dir, submissions, done, handle, harness, conversations, processes, workspaces };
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

test('R3 H1: recoverFinalizations and recoverApplications treat symlink, unreadable file, and deleted project as unconfirmed without throwing', async t => {
  const { ledger, dir, reopen } = await fixture(t);
  const project = join(dir, 'project');
  const deletedProject = join(dir, 'deleted-project');
  await mkdir(project, { recursive: true });
  await mkdir(deletedProject, { recursive: true });
  await writeFile(join(project, 'ok.txt'), 'accepted', { mode: 0o644 });
  await symlink(join(project, 'ok.txt'), join(project, 'link.txt'));
  const unreadablePath = join(project, 'secret.txt');
  await writeFile(unreadablePath, 'accepted', { mode: 0o644 });
  await chmod(unreadablePath, 0o000);
  t.after(() => chmod(unreadablePath, 0o644).catch(() => {}));
  await rm(deletedProject, { recursive: true, force: true });

  const row1 = ledger.insertPending({ ...initial, id: 'agent-1' });
  ledger.beginFinalization(row1, 'req-1', project, 1, [
    { relPath: 'ok.txt', action: 'write', content: Buffer.from('accepted'), mode: 0o644 },
    { relPath: 'link.txt', action: 'write', content: Buffer.from('accepted'), mode: 0o644 },
    { relPath: 'secret.txt', action: 'write', content: Buffer.from('accepted'), mode: 0o644 },
  ]);
  const row2 = ledger.insertPending({ ...initial, id: 'agent-2', childRequestId: 'c2' });
  ledger.beginFinalization(row2, 'req-2', deletedProject, 2, [
    { relPath: 'gone.txt', action: 'write', content: Buffer.from('accepted'), mode: 0o644 },
  ]);

  const branchCases = [
    { branch: 'b-link', cwd: project, relPath: 'link.txt' },
    { branch: 'b-unreadable', cwd: project, relPath: 'secret.txt' },
    { branch: 'b-deleted', cwd: deletedProject, relPath: 'gone.txt' },
  ] as const;
  for (const [idx, item] of branchCases.entries()) {
    const edits = [
      { relPath: item.relPath, action: 'write' as const, content: Buffer.from('accepted'), mode: 0o644 },
    ];
    ledger.insertStagedBranch({
      branch: item.branch,
      ownerConversationId: 'owner',
      agentId: 'agent-1',
      turnNumber: idx + 1,
      projectCwd: item.cwd,
      description: item.branch,
      edits,
      baselines: new Map(),
    });
    assert.equal(ledger.claimStagedBranchForApply(item.branch, 'owner').ok, true);
    ledger.prepareApplication(
      item.branch,
      'owner',
      JSON.stringify(['owner', idx + 1, `call-${idx}`]),
      `apply-${idx}`,
      idx + 1,
      { changedFiles: [item.relPath], mergedFiles: [] },
      edits,
    );
  }

  const db = await reopen();
  await recoverFinalizations(db);
  await recoverApplications(db);

  assert.deepEqual(db.pendingFinalizations(), []);
  assert.deepEqual(db.pendingApplications(), []);

  const [ev1] = db.listMergeEventsByRequest('owner', 'req-1');
  assert.deepEqual(ev1?.changedFiles, ['ok.txt']);
  assert.deepEqual(ev1?.conflictFiles, ['link.txt', 'secret.txt']);
  const [ev2] = db.listMergeEventsByRequest('owner', 'req-2');
  assert.deepEqual(ev2?.changedFiles, []);
  assert.deepEqual(ev2?.conflictFiles, ['gone.txt']);

  for (const item of branchCases) {
    assert.equal(db.getStagedBranch(item.branch)?.status, 'staged');
    assert.equal(db.application(item.branch, 'owner'), undefined);
  }
});

test('R3 H2a: redirect abort failure allows subsequent send_input with a new submissionId', async t => {
  const { ledger, manager, submissions, handle, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => {
      log.push('terminated');
      return { status: 'unanswered', reason: 'aborted' };
    },
  });
  const origAbort = handle.abort;
  handle.abort = async () => {
    throw new Error('abort failed');
  };
  const first = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: true,
    parentPlanning: false,
  });
  assert.equal(first.ok, false);

  handle.abort = origAbort;
  const second = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: true,
    parentPlanning: false,
  });
  assert.deepEqual(second, { ok: true, submissionId: 'three' });
  assert.equal(ledger.get('agent')?.status, 'completed');
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);
  assert.deepEqual(
    ledger.listSubmissions('agent').map(r => [r.submissionId, r.status]),
    [
      ['one', 'aborted'],
      ['two', 'aborted'],
      ['three', 'completed'],
    ],
  );
});

test('R3 H2b: drain timeout settles when old turn finishes and allows subsequent send_input with a new submissionId', async t => {
  const { ledger, manager, submissions } = await fixture(t, { interruptDrainTimeoutMs: 40 });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });

  let finishOldTurn!: () => void;
  let oldTurnDone = false;
  const oldTurnPromise = new Promise<{ status: 'unanswered'; reason: string }>(resolve => {
    finishOldTurn = () => {
      oldTurnDone = true;
      resolve({ status: 'unanswered', reason: 'aborted' });
    };
  });
  submissions.set('one', {
    status: async () => (oldTurnDone ? { status: 'unanswered', reason: 'aborted' } : { status: 'running' }),
    wait: (callCtx?: { abortSignal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const sig = callCtx?.abortSignal;
        if (sig?.aborted) {
          reject(sig.reason ?? new Error('aborted'));
          return;
        }
        const onAbort = () => reject(sig?.reason ?? new Error('aborted'));
        sig?.addEventListener('abort', onAbort, { once: true });
        void oldTurnPromise.then(val => {
          sig?.removeEventListener('abort', onAbort);
          resolve(val);
        });
      }),
  });

  const timedOut = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: true,
    parentPlanning: false,
  });
  assert.equal(timedOut.ok, false);

  // Old turn finishes draining shortly after the timeout.
  finishOldTurn();
  await until(() => ledger.get('agent')?.status === 'errored');
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'aborted');

  // Subsequent send_input with a brand-new submissionId must succeed cleanly.
  const retry = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.deepEqual(retry, { ok: true, submissionId: 'three' });
  assert.equal(ledger.get('agent')?.status, 'completed');
});

test('R3 H2c: resetToCheckpoint failure on idle errored/interrupted agent does not strand submitting record', async t => {
  const { ledger, manager, dir, workspaces, conversations } = await fixture(t);
  let failReset = false;
  let resetCalls = 0;
  const origAcquire = workspaces.acquire;
  workspaces.acquire = async args => {
    const lease = await origAcquire(args);
    return {
      ...lease,
      resetToCheckpoint: async () => {
        resetCalls++;
        if (failReset) throw new Error('reset failed');
        return { workspaceHandle: lease.workspaceHandle, mountPath: lease.mountPath };
      },
    };
  };

  ledger.insertPending({ ...initial, workspaceProjectCwd: dir });
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'turn 1 done');

  // Turn 2 acquires an active lease, then fails during launch so agent becomes idle `errored`.
  const origAppend = conversations.appendChildRequest;
  conversations.appendChildRequest = async () => {
    throw new Error('turn 2 launch error');
  };
  const failedTurn = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'fail-me',
    submissionId: 'turn-2',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(failedTurn.ok, false);
  assert.equal(ledger.get('agent')?.status, 'errored');
  conversations.appendChildRequest = origAppend;

  // Turn 3 fails in resetToCheckpoint() before launch; must settle 'turn-3' as failed.
  failReset = true;
  const resetErr = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'retry-1',
    submissionId: 'turn-3',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(resetErr.ok, false);
  assert.equal(ledger.getSubmission('agent', 'turn-3')?.status, 'failed');
  assert.equal(ledger.getPendingSubmittingSubmission('agent'), undefined);

  // Turn 4 with a NEW submissionId retries resetToCheckpoint() and succeeds.
  failReset = false;
  const beforeCalls = resetCalls;
  const recovered = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'retry-2',
    submissionId: 'turn-4',
    interrupt: false,
    parentPlanning: false,
  });
  assert.deepEqual(recovered, { ok: true, submissionId: 'turn-4' });
  assert.equal(resetCalls, beforeCalls + 1);
  assert.equal(ledger.get('agent')?.status, 'completed');
});

test('R3 M1: unknown_conversation during pre-launch and launch-failure lookup settles turn cleanly', async t => {
  // Part A: Launch-failure catch path when both appendChildRequest and catch-block submission() throw unknown_conversation.
  const f1 = await fixture(t);
  f1.ledger.insertPending(initial);
  f1.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f1.ledger.complete('agent', 'done');
  let lookupCount = 0;
  f1.conversations.submission = async () => {
    lookupCount++;
    if (lookupCount === 1) return undefined;
    throw new ModuleError('unknown_conversation');
  };
  f1.conversations.appendChildRequest = async () => {
    throw new ModuleError('unknown_conversation');
  };

  const res1 = await f1.manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res1.ok, false);
  assert.equal(f1.ledger.get('agent')?.status, 'errored');
  assert.equal(f1.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.equal(f1.ledger.getPendingSubmittingSubmission('agent'), undefined);
  assert.equal(f1.ledger.listOutboxByAgent('agent').at(-1)?.status, 'errored');

  // Part B: Pre-launch lookup throwing unknown_conversation on idle agent settles submitting row.
  const f2 = await fixture(t);
  f2.ledger.insertPending(initial);
  f2.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f2.ledger.complete('agent', 'done');
  f2.conversations.submission = async () => {
    throw new ModuleError('unknown_conversation');
  };
  const res2 = await f2.manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res2.ok, false);
  assert.equal(f2.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.equal(f2.ledger.getPendingSubmittingSubmission('agent'), undefined);

  // Part C: Pre-launch lookup throwing unknown_conversation on running interrupt settles redirect and dead turn.
  const f3 = await fixture(t);
  f3.ledger.insertPending(initial);
  f3.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f3.conversations.submission = async () => {
    throw new ModuleError('unknown_conversation');
  };
  const res3 = await f3.manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: true,
    parentPlanning: false,
  });
  assert.equal(res3.ok, false);
  assert.equal(f3.ledger.get('agent')?.status, 'errored');
  assert.equal(f3.ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(f3.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.equal(f3.ledger.listOutboxByAgent('agent').at(-1)?.status, 'errored');
});

test('R3 L1: close_agent and resume_agent hide consumed stagedBranch metadata', async t => {
  const { ledger, manager, dir } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done', { stagedBranch: 'branch', changedFiles: ['one'] });
  ledger.insertStagedBranch({
    branch: 'branch',
    ownerConversationId: 'owner',
    agentId: 'agent',
    turnNumber: 1,
    projectCwd: dir,
    description: 'edit',
    edits: [{ relPath: 'one', action: 'write', mode: 0o644, content: Buffer.from('x') }],
    baselines: new Map(),
  });

  // While still staged, resume_agent exposes stagedBranch.
  const whileStaged = await manager.resumeAgent({
    ownerConversationId: 'owner',
    id: 'agent',
    parentPlanning: false,
  });
  assert.equal(whileStaged.ok, true);
  assert.equal(whileStaged.status.status, 'completed');
  assert.equal(whileStaged.status.stagedBranch, 'branch');

  // Once consumed (discarded or applied), resume_agent and close_agent must NOT expose stagedBranch.
  assert.equal(ledger.discardStagedBranch('branch', 'owner').ok, true);

  const openResume = await manager.resumeAgent({
    ownerConversationId: 'owner',
    id: 'agent',
    parentPlanning: false,
  });
  assert.equal(openResume.ok, true);
  assert.equal(openResume.status.status, 'completed');
  assert.equal('stagedBranch' in openResume.status, false);

  const closed = await manager.closeAgent('owner', 'agent');
  assert.equal(closed.ok, true);
  assert.equal(closed.previousStatus.status, 'completed');
  assert.equal('stagedBranch' in closed.previousStatus, false);

  const reopenedResume = await manager.resumeAgent({
    ownerConversationId: 'owner',
    id: 'agent',
    parentPlanning: false,
  });
  assert.equal(reopenedResume.ok, true);
  assert.equal(reopenedResume.status.status, 'completed');
  assert.equal('stagedBranch' in reopenedResume.status, false);
});

test('R3 confirm H1: fresh send_input replays a recovered interrupt redirect instead of superseding it', async t => {
  const { ledger, manager, submissions, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => ({ status: 'unanswered', reason: 'aborted' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.status, 'interrupted');
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');

  const fresh = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(fresh.ok, true);
  assert.ok(log.includes('two'), 'recovered redirect must be replayed');
  assert.notEqual(ledger.getSubmission('agent', 'two')?.error, 'superseded_by_new_submission');
  assert.notEqual(ledger.getSubmission('agent', 'two')?.status, 'aborted');
});

test('R3 confirm M1: indeterminate submission lookup does not fail a possibly accepted launch', async t => {
  const f1 = await fixture(t);
  f1.ledger.insertPending(initial);
  f1.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f1.ledger.complete('agent', 'done');
  let lookupCount = 0;
  f1.conversations.submission = async () => {
    lookupCount++;
    if (lookupCount === 1) return undefined;
    throw new Error('transient lookup failure');
  };
  f1.conversations.appendChildRequest = async () => {
    throw new Error('ack lost');
  };
  const res = await f1.manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res.ok, false);
  assert.notEqual(f1.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.notEqual(f1.ledger.get('agent')?.status, 'errored');
});

test('R3 confirm M2: recovery drops a redirect pointer that references a terminal submission', async t => {
  const { ledger, manager } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  ledger.settleSubmission('agent', 'two', 'aborted', { error: 'crash between writes' });
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  ledger.settleRedirectSubmission('agent', 'two', 'aborted');
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);

  // Seed the inconsistent state again and let recovery clear it.
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'four',
    message: 'four',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  ledger.settleSubmission('agent', 'four', 'failed', { error: 'crash between writes' });
  await manager.prepareRecovery();
  manager.ready();
  await until(() => ledger.get('agent')?.redirectSubmissionId === null);
  assert.equal(ledger.getSubmission('agent', 'four')?.status, 'failed');
});

test('R3 confirm2 H1: transient lookup failure while replaying a recovered redirect keeps the redirect', async t => {
  const { ledger, manager, submissions, conversations, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => ({ status: 'unanswered', reason: 'aborted' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.status, 'interrupted');

  const orig = conversations.submission;
  let failOnce = true;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two' && failOnce) {
      failOnce = false;
      throw new Error('transient');
    }
    return orig(c, id);
  };
  const fresh = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(fresh.ok, false);
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');
  assert.equal(log.includes('three'), false);

  const retry = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(retry.ok, true);
  assert.ok(log.includes('two'));
  assert.notEqual(ledger.getSubmission('agent', 'two')?.status, 'failed');
});

test('R3 confirm2 M2: pre-resume recovery drops a terminal redirect pointer without interrupting the original turn', async t => {
  const { ledger, manager, submissions, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => ({ status: 'done' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  ledger.settleSubmission('agent', 'two', 'failed', { error: 'crash between writes' });
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(ledger.get('agent')?.status, 'running');
  assert.equal(ledger.getSubmission('agent', 'one')?.status, 'active');
  assert.equal(log.includes('abort'), false);
});

test('M11.5 H1a: transient original-submission lookup during recovered redirect replay preserves redirect and blocks fresh input', async t => {
  const { ledger, manager, submissions, conversations, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => ({ status: 'unanswered', reason: 'aborted' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.status, 'interrupted');

  const orig = conversations.submission;
  let failOriginalLookupOnce = true;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'one' && failOriginalLookupOnce) {
      failOriginalLookupOnce = false;
      throw new Error('transient original lookup');
    }
    return orig(c, id);
  };
  const fresh = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(fresh.ok, false);
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');
  assert.equal(log.includes('three'), false);

  const retry = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(retry.ok, true);
  assert.ok(log.includes('two'));
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'completed');
});

test('M11.5 H1b: transient original-submission status() failure during recovered redirect replay preserves redirect and blocks fresh input', async t => {
  const { ledger, manager, submissions, log } = await fixture(t);
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  let failStatusOnce = false;
  submissions.set('one', {
    status: async () => {
      if (failStatusOnce) {
        failStatusOnce = false;
        throw new Error('transient status error');
      }
      return { status: 'unanswered', reason: 'aborted' };
    },
    wait: async () => ({ status: 'unanswered', reason: 'aborted' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  await manager.prepareRecovery();
  assert.equal(ledger.get('agent')?.status, 'interrupted');

  failStatusOnce = true;
  const fresh = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(fresh.ok, false);
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');
  assert.equal(log.includes('three'), false);

  const retry = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(retry.ok, true);
  assert.ok(log.includes('two'));
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'completed');
});

for (const fault of ['none', 'lookup', 'status', 'unfinished']) {
  test(`M11.5 restart with an unadmitted interrupt and original turn (${fault})`, async t => {
    const { ledger, manager, reopen, submissions, conversations, log, done } = await fixture(t);
    ledger.insertPending(initial);
    ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
    ledger.enqueueSubmission({ ...next, kind: 'interrupt', status: 'submitting' });
    const db = await reopen();

    const lookup = conversations.submission;
    let firstAttempt = true;
    conversations.submission = async (c, id) => {
      if (firstAttempt && fault === 'lookup' && id === 'one') throw new Error('temporary lookup');
      return lookup(c, id);
    };
    submissions.set('one', {
      status: async () => {
        if (firstAttempt && fault === 'status') throw new Error('temporary status');
        return fault === 'unfinished' ? { status: 'running' } : done.status();
      },
      wait: async () => ({ status: 'unanswered', reason: 'aborted' }),
    });
    const statuses = () => db.listSubmissions('agent').map(row => row.status);
    if (fault === 'lookup' || fault === 'status') {
      await assert.rejects(manager.prepareRecovery(), /temporary/);
      assert.deepEqual(statuses(), ['active', 'submitting']);
      assert.equal(db.get('agent')?.redirectSubmissionId, 'two');
      firstAttempt = false;
    }
    await manager.prepareRecovery();
    manager.ready();
    await until(() => db.get('agent')?.status === 'completed');
    assert.deepEqual(statuses(), fault === 'unfinished' ? ['aborted', 'completed'] : ['completed', 'aborted']);
    assert.equal(db.get('agent')?.redirectSubmissionId, null);
    assert.deepEqual(log.filter(id => id === 'two'), fault === 'unfinished' ? ['two'] : []);
  });
}

test('M11.5 watcher retries a queued follow-up after a transient conversation handle failure', async t => {
  const { ledger, manager, submissions, harness, log } = await fixture(t, { reconcileRetryDelays: [5] });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.enqueueSubmission(next);
  submissions.set('one', {
    status: async () => ({ status: 'running' }),
    wait: async () => ({ status: 'done' }),
  });
  const conversation = harness.conversation;
  let failed = false;
  harness.conversation = async () => {
    if (!failed && ledger.getSubmission('agent', 'two')?.status === 'submitting') {
      failed = true;
      throw new Error('temporary handle lookup');
    }
    return conversation();
  };
  manager.ready();
  await until(() => ledger.get('agent')?.status === 'completed');
  assert.equal(failed, true);
  assert.deepEqual(log, ['two']);
  assert.deepEqual(ledger.listSubmissions('agent').map(row => row.status), ['completed', 'completed']);
});

test('M11.5 H2a: transient redirect lookup during turn finalization retries with retained outcome instead of executing failed interrupt', async t => {
  const { ledger, manager, submissions, conversations, handle, log } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });

  let oneDone = false;
  let finishOne!: () => void;
  const oneWait = new Promise<{ status: 'done' }>(resolve => {
    finishOne = () => {
      oneDone = true;
      resolve({ status: 'done' });
    };
  });
  submissions.set('one', {
    status: async () => (oneDone ? { status: 'done' } : { status: 'running' }),
    wait: () => oneWait,
  });

  manager.ready();
  await until(() => ledger.get('agent')?.status === 'running');
  // Let initial reconciliation attach the watcher to 'one'.
  await new Promise(resolve => setTimeout(resolve, 25));

  const origAbort = handle.abort;
  handle.abort = async () => {
    throw new Error('abort failed');
  };
  const interrupted = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: true,
    parentPlanning: false,
  });
  assert.equal(interrupted.ok, false);
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');
  handle.abort = origAbort;

  const origLookup = conversations.submission;
  let failRedirectLookupOnce = true;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two' && failRedirectLookupOnce) {
      failRedirectLookupOnce = false;
      throw new Error('transient redirect lookup');
    }
    return origLookup(c, id);
  };

  finishOne();
  await until(() => ledger.get('agent')?.status === 'completed');
  assert.equal(ledger.getSubmission('agent', 'one')?.status, 'completed');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'aborted');
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(log.includes('two'), false);
});

test('M11.5 H2b: transient original-child status() failure during reconciliation retries and does not strand queued input', async t => {
  const { ledger, manager, submissions, log } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  let statusCalls = 0;
  submissions.set('one', {
    status: async () => {
      statusCalls++;
      if (statusCalls === 1) throw new Error('transient status error');
      return { status: 'done' };
    },
    wait: async () => ({ status: 'done' }),
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });

  manager.ready();
  await until(() => statusCalls >= 1);
  const ordinary = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'three',
    submissionId: 'three',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(ordinary.ok, true);

  await until(
    () =>
      ledger.get('agent')?.status === 'completed' &&
      ledger.getSubmission('agent', 'three')?.status === 'completed',
  );
  assert.equal(ledger.getSubmission('agent', 'one')?.status, 'completed');
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'aborted');
  assert.equal(ledger.getSubmission('agent', 'three')?.status, 'completed');
  assert.equal(log.includes('two'), false);
  assert.ok(log.includes('three'));
});

test('M11.5 H3: project-bound agent with lost lease and stale terminal redirect recovers with durable error report in both recovery paths', async t => {
  // Path 1: prepareRecovery()
  const f1 = await fixture(t);
  f1.ledger.insertPending({
    ...initial,
    workspaceProjectCwd: f1.dir,
    workspaceBranch: 'b1',
    workspaceHandle: 'h1',
    workspaceHomeDir: f1.dir,
  });
  f1.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f1.ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  f1.ledger.settleSubmission('agent', 'two', 'failed', { error: 'crash between writes' });

  await f1.manager.prepareRecovery();
  assert.equal(f1.ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(f1.ledger.get('agent')?.status, 'errored');
  assert.equal(f1.ledger.getSubmission('agent', 'one')?.status, 'failed');
  assert.equal(f1.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.ok(f1.log.includes('unmount'));
  assert.ok(f1.ledger.listOutboxByAgent('agent').some(r => r.status === 'errored'));

  // Path 2: reconcileAll() defense-in-depth
  const f2 = await fixture(t);
  f2.ledger.insertPending({
    ...initial,
    workspaceProjectCwd: f2.dir,
    workspaceBranch: 'b2',
    workspaceHandle: 'h2',
    workspaceHomeDir: f2.dir,
  });
  f2.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f2.ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  f2.ledger.settleSubmission('agent', 'two', 'failed', { error: 'crash between writes' });

  f2.manager.ready();
  await until(() => f2.ledger.get('agent')?.status === 'errored');
  assert.equal(f2.ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(f2.ledger.getSubmission('agent', 'one')?.status, 'failed');
  assert.ok(f2.log.includes('unmount'));
  assert.ok(f2.ledger.listOutboxByAgent('agent').some(r => r.status === 'errored'));
});

test('M11.5 M1a: temporary cleanup failure on an unrelated agent reschedules reconciliation until uncertain submission resolves', async t => {
  const { ledger, manager, conversations, processes } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done');

  ledger.insertPending({ ...initial, id: 'other', childRequestId: 'other-one' });
  ledger.markRunning('other', { childConversationId: 'other-child', childNativeId: 3 });
  ledger.shutdown('other', { cleanupPending: true });

  let cleanupFailsRemaining = 2;
  const origKill = processes.killForChild;
  processes.killForChild = async () => {
    if (cleanupFailsRemaining > 0) {
      cleanupFailsRemaining--;
      throw new Error('temporary cleanup failure');
    }
    await origKill();
  };

  let failAppendOnce = true;
  const origAppend = conversations.appendChildRequest;
  conversations.appendChildRequest = async () => {
    if (failAppendOnce) {
      failAppendOnce = false;
      throw new Error('ack lost');
    }
    await origAppend();
  };

  const origLookup = conversations.submission;
  let lookupCalls = 0;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two') {
      lookupCalls++;
      if (lookupCalls === 2) throw new Error('transient verification lookup');
    }
    return origLookup(c, id);
  };

  const res = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res.ok, false);
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');

  await until(
    () =>
      ledger.get('other')?.cleanupPending === false &&
      ledger.get('agent')?.status === 'completed' &&
      ledger.getSubmission('agent', 'two')?.status === 'completed',
  );
  assert.equal(cleanupFailsRemaining, 0);
});

test('M11.5 M1b: retry backoff resets after resolution across independent consecutive incidents', async t => {
  const { ledger, manager, conversations } = await fixture(t, {
    reconcileRetryDelays: [20, 600, 2_000],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done');

  const origAppend = conversations.appendChildRequest;
  const origLookup = conversations.submission;

  const triggerUncertainSubmission = async (subId: string) => {
    let failAppend = true;
    let lookupCount = 0;
    conversations.appendChildRequest = async () => {
      if (failAppend) {
        failAppend = false;
        throw new Error('ack lost');
      }
      await origAppend();
    };
    conversations.submission = async (c: string, id: string) => {
      if (id === subId) {
        lookupCount++;
        if (lookupCount === 2) throw new Error('transient verification lookup');
      }
      return origLookup(c, id);
    };
    const res = await manager.sendInput({
      ownerConversationId: 'owner',
      target: 'agent',
      message: subId,
      submissionId: subId,
      interrupt: false,
      parentPlanning: false,
    });
    assert.equal(res.ok, false);
  };

  await triggerUncertainSubmission('two');
  await until(() => ledger.getSubmission('agent', 'two')?.status === 'completed');

  const startMs = Date.now();
  await triggerUncertainSubmission('three');
  await until(() => ledger.getSubmission('agent', 'three')?.status === 'completed');
  const elapsedMs = Date.now() - startMs;
  assert.ok(elapsedMs < 350, `expected reset backoff (~20ms), took ${elapsedMs}ms`);
});

test('M11.5 M2: consecutive transient lookup failures on a reserved submission resume launch on confirmed absence', async t => {
  const { ledger, manager, conversations, log } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done');

  let failAppendOnce = true;
  const origAppend = conversations.appendChildRequest;
  conversations.appendChildRequest = async () => {
    if (failAppendOnce) {
      failAppendOnce = false;
      throw new Error('ack lost');
    }
    await origAppend();
  };

  const origLookup = conversations.submission;
  let lookupCalls = 0;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two') {
      lookupCalls++;
      // Call 1: initial pre-launch lookup -> undefined.
      // Call 2: initial admission verification -> transient failure.
      // Call 3: first retry pre-launch lookup -> transient failure.
      // Call 4+: confirmed absence -> resumes reserved launch.
      if (lookupCalls === 2 || lookupCalls === 3) {
        throw new Error(`transient-${lookupCalls}`);
      }
    }
    return origLookup(c, id);
  };

  const res = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res.ok, false);
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');

  await until(
    () =>
      ledger.get('agent')?.status === 'completed' &&
      ledger.getSubmission('agent', 'two')?.status === 'completed',
  );
  assert.ok(lookupCalls >= 4);
  assert.ok(log.includes('two'));
});

test('M11.5 M3: in-flight reconciliation suspended across manager.stop() does not submit to Pi after shutdown begins', async t => {
  const { ledger, manager, conversations, log } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  ledger.complete('agent', 'done');

  let failAppendOnce = true;
  const origAppend = conversations.appendChildRequest;
  conversations.appendChildRequest = async () => {
    if (failAppendOnce) {
      failAppendOnce = false;
      throw new Error('ack lost');
    }
    await origAppend();
  };

  let retryLookupStarted = false;
  let releaseRetryLookup!: () => void;
  const retryLookupGate = new Promise<void>(resolve => {
    releaseRetryLookup = resolve;
  });

  const origLookup = conversations.submission;
  let lookupCalls = 0;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two') {
      lookupCalls++;
      if (lookupCalls === 2) throw new Error('transient verification lookup');
      if (lookupCalls === 3) {
        retryLookupStarted = true;
        await retryLookupGate;
        return undefined;
      }
    }
    return origLookup(c, id);
  };

  const res = await manager.sendInput({
    ownerConversationId: 'owner',
    target: 'agent',
    message: 'two',
    submissionId: 'two',
    interrupt: false,
    parentPlanning: false,
  });
  assert.equal(res.ok, false);
  await until(() => retryLookupStarted);

  const stopPromise = manager.stop();
  releaseRetryLookup();
  await stopPromise;

  assert.equal(log.includes('two'), false);
  assert.equal(ledger.getSubmission('agent', 'two')?.status, 'submitting');
});

test('M11.5 R1 M1: Step 2.5 keep_redirect falls through to Step 3 so admitted redirect is activated and watched', async t => {
  const { ledger, manager, submissions, conversations } = await fixture(t, {
    reconcileRetryDelays: [20, 40, 80],
  });
  ledger.insertPending(initial);
  ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });

  let oneDone = false;
  let finishOne!: () => void;
  const oneWait = new Promise<{ status: 'done' }>(resolve => {
    finishOne = () => {
      oneDone = true;
      resolve({ status: 'done' });
    };
  });
  submissions.set('one', {
    status: async () => (oneDone ? { status: 'done' } : { status: 'running' }),
    wait: () => oneWait,
  });

  manager.ready();
  await until(() => ledger.get('agent')?.status === 'running');
  // Let initial reconciliation attach the watcher to turn 1 ('one').
  await new Promise(resolve => setTimeout(resolve, 25));

  // Redirect 'two' is recorded as submitting AND already present in Pi (still running).
  let twoDone = false;
  let twoStatusCalls = 0;
  let finishTwo!: () => void;
  const twoWait = new Promise<{ status: 'done' }>(resolve => {
    finishTwo = () => {
      twoDone = true;
      resolve({ status: 'done' });
    };
  });
  submissions.set('two', {
    status: async () => {
      twoStatusCalls++;
      return twoDone ? { status: 'done' } : { status: 'running' };
    },
    wait: () => twoWait,
  });
  ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  assert.equal(ledger.get('agent')?.redirectSubmissionId, 'two');

  // First lookup for 'two' (during turn 1's watcher finalization) fails transiently;
  // second lookup (during Step 2.5 retry) succeeds and finds 'two' in Pi (keep_redirect).
  const origLookup = conversations.submission;
  let failRedirectLookupOnce = true;
  conversations.submission = async (c: string, id: string) => {
    if (id === 'two' && failRedirectLookupOnce) {
      failRedirectLookupOnce = false;
      throw new Error('transient redirect lookup');
    }
    return origLookup(c, id);
  };

  finishOne();
  await until(
    () =>
      ledger.get('agent')?.childRequestId === 'two' &&
      ledger.get('agent')?.redirectSubmissionId === null &&
      ledger.getSubmission('agent', 'two')?.status === 'active' &&
      twoStatusCalls >= 1,
    'admitted redirect was stranded in submitting after Step 2.5 keep_redirect',
  );

  // Completing 'two' settles the turn via the watcher attached by Step 3.
  finishTwo();
  await until(
    () =>
      ledger.get('agent')?.status === 'completed' &&
      ledger.getSubmission('agent', 'two')?.status === 'completed',
  );
  assert.equal(ledger.get('agent')?.redirectSubmissionId, null);
  assert.equal(ledger.getSubmission('agent', 'one')?.status, 'aborted');
  assert.deepEqual(ledger.listAgentsWithPendingWork(), []);
});

test('M11.5 R1 L1: Step 3 settles missing child conversation handle only after conversation recovery completes', async t => {
  // Part A: While models are not ready (conversation recovery not confirmed), do NOT settle missing handle.
  let modelReadiness = 'starting';
  const modelListeners: Array<() => void> = [];
  const f1 = await fixture(t, {
    reconcileRetryDelays: [20, 20],
    models: {
      readiness: () => modelReadiness,
      onChange: fn => {
        modelListeners.push(fn);
      },
    },
  });
  f1.ledger.insertPending(initial);
  f1.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f1.ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  f1.ledger.markInterrupted('agent');

  let conversationCalls = 0;
  f1.harness.conversation = async () => {
    conversationCalls++;
    return undefined;
  };
  let recovered = false;
  f1.conversations.ensureRecovered = async () => recovered;

  f1.manager.ready();
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(f1.ledger.get('agent')?.status, 'interrupted');
  assert.equal(f1.ledger.get('agent')?.redirectSubmissionId, 'two');
  assert.equal(f1.ledger.getSubmission('agent', 'two')?.status, 'submitting');

  // Even when models become ready, if ensureRecovered() returns false, still do NOT settle.
  modelReadiness = 'ready';
  for (const fn of modelListeners) fn();
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(f1.ledger.get('agent')?.status, 'interrupted');
  assert.equal(f1.ledger.get('agent')?.redirectSubmissionId, 'two');

  // Once conversation recovery completes and handle is still missing, settle cleanly and stop retrying.
  recovered = true;
  await until(
    () =>
      f1.ledger.get('agent')?.status === 'errored' &&
      f1.ledger.get('agent')?.redirectSubmissionId === null &&
      f1.ledger.getSubmission('agent', 'two')?.status === 'failed',
    'missing child handle did not settle after conversation recovery completed',
  );
  assert.equal(f1.ledger.listOutboxByAgent('agent').at(-1)?.status, 'errored');

  // Verify no unbounded retry loop continues after settlement.
  await new Promise(resolve => setTimeout(resolve, 30));
  const callsAfterSettlement = conversationCalls;
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(conversationCalls, callsAfterSettlement, 'reconcile retry loop kept polling after settlement');

  // Part B: Running agent with pending redirect and permanently missing handle settles both turns cleanly.
  const f2 = await fixture(t, { reconcileRetryDelays: [20, 20] });
  f2.ledger.insertPending(initial);
  f2.ledger.markRunning('agent', { childConversationId: 'child', childNativeId: 2 });
  f2.ledger.enqueueSubmission({
    agentId: 'agent',
    submissionId: 'two',
    message: 'two',
    parentRequestId: 'request',
    kind: 'interrupt',
    status: 'submitting',
  });
  f2.harness.conversation = async () => undefined;

  f2.manager.ready();
  await until(
    () =>
      f2.ledger.get('agent')?.status === 'errored' &&
      f2.ledger.get('agent')?.redirectSubmissionId === null,
    'running agent with pending redirect and missing handle did not settle',
  );
  assert.equal(f2.ledger.getSubmission('agent', 'one')?.status, 'aborted');
  assert.equal(f2.ledger.getSubmission('agent', 'two')?.status, 'failed');
  assert.equal(f2.ledger.listOutboxByAgent('agent').at(-1)?.status, 'errored');
});
