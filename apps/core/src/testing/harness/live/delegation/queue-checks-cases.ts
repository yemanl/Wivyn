import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  READY_TIMEOUT_MS,
  crashWorker,
  isRecord,
  isRecoverResult,
  jobq,
  listJobs,
  newState,
  parseExecuted,
  readLines,
  readStateFile,
  sameJob,
  showJob,
  startCli,
  submitScript,
  waitForReady,
  writeV1State,
  type CheckContext,
  type RunOptions,
} from './queue-checks-support.js';

export async function checkRegression(ctx: CheckContext): Promise<boolean> {
  const state = newState(ctx, 'regression');
  const log = join(ctx.root, 'regression.log');
  const first = await submitScript(ctx, state, ctx.scripts.success, [log, 'token-one']);
  if (!first || first.duplicate !== false || first.status !== 'pending') return false;
  const second = await submitScript(ctx, state, ctx.scripts.success, [log, 'token-two']);
  if (!second || second.id === first.id) return false;

  const once = await jobq(ctx, state, ['--json', 'work', '--once']);
  if (!once.ok || parseExecuted(once.json) !== 1) return false;
  const afterOnce = await listJobs(ctx, state);
  if (!afterOnce) return false;
  const firstJob = afterOnce.find(job => job.id === first.id);
  const secondJob = afterOnce.find(job => job.id === second.id);
  if (!firstJob || !secondJob) return false;
  if (firstJob.status !== 'completed' || firstJob.attempts !== 1 || firstJob.exitCode !== 0) return false;
  if (!firstJob.output.includes('token-one')) return false;
  if (secondJob.status !== 'pending') return false;

  const drain = await jobq(ctx, state, ['--json', 'work']);
  if (!drain.ok || parseExecuted(drain.json) !== 1) return false;
  const shown = await showJob(ctx, state, first.id);
  if (!shown || !sameJob(shown, firstJob)) return false;
  const listed = await listJobs(ctx, state);
  if (!listed || listed.length !== 2) return false;
  const completed = await listJobs(ctx, state, ['--status', 'completed']);
  if (!completed || completed.length !== 2) return false;
  const pending = await listJobs(ctx, state, ['--status', 'pending']);
  if (!pending || pending.length !== 0) return false;
  const missing = await jobq(ctx, state, ['--json', 'show', 'job-missing']);
  if (missing.ok) return false;
  const runs = readLines(log);
  return runs.length === 2 && runs.includes('run:token-one') && runs.includes('run:token-two');
}

export async function checkIdempotency(ctx: CheckContext): Promise<boolean> {
  const state = newState(ctx, 'idempotency');
  const log = join(ctx.root, 'idempotency.log');
  const first = await submitScript(ctx, state, ctx.scripts.success, [log, 'first-token'], { key: 'order-1' });
  if (!first || first.duplicate !== false) return false;

  const pendingDup = await submitScript(ctx, state, ctx.scripts.success, [log, 'other-token'], {
    key: 'order-1',
  });
  if (!pendingDup || pendingDup.duplicate !== true || pendingDup.id !== first.id) return false;
  if (pendingDup.status !== 'pending') return false;
  const pendingList = await listJobs(ctx, state);
  if (!pendingList || pendingList.length !== 1) return false;

  const ran = await jobq(ctx, state, ['--json', 'work']);
  if (!ran.ok || parseExecuted(ran.json) !== 1) return false;
  if (readLines(log).length !== 1) return false;
  const completed = await showJob(ctx, state, first.id);
  if (!completed || completed.status !== 'completed') return false;
  if (!completed.output.includes('first-token') || completed.output.includes('other-token')) return false;

  const beforeDup = await showJob(ctx, state, first.id);
  if (!beforeDup) return false;
  const completedDup = await submitScript(ctx, state, ctx.scripts.success, [log, 'third-token'], {
    key: 'order-1',
  });
  if (!completedDup || completedDup.duplicate !== true || completedDup.id !== first.id) return false;
  if (completedDup.status !== 'completed') return false;
  const afterDup = await showJob(ctx, state, first.id);
  if (!afterDup || !sameJob(beforeDup, afterDup)) return false;
  if (readLines(log).length !== 1) return false;
  const rerun = await jobq(ctx, state, ['--json', 'work']);
  if (!rerun.ok || parseExecuted(rerun.json) !== 0 || readLines(log).length !== 1) return false;

  const failed = await submitScript(ctx, state, ctx.scripts.fail, [log, 'fail-token'], {
    key: 'order-2',
    maxAttempts: 1,
  });
  if (!failed) return false;
  const failedWork = await jobq(ctx, state, ['--json', 'work']);
  if (!failedWork.ok) return false;
  const failedJob = await showJob(ctx, state, failed.id);
  if (!failedJob || failedJob.status !== 'failed') return false;
  const runsAfterFailure = readLines(log).length;

  const failedDup = await submitScript(ctx, state, ctx.scripts.success, [log, 'unused-token'], {
    key: 'order-2',
  });
  if (!failedDup || failedDup.duplicate !== true || failedDup.id !== failed.id) return false;
  if (failedDup.status !== 'failed') return false;
  const failedAfterDup = await jobq(ctx, state, ['--json', 'work']);
  if (!failedAfterDup.ok || parseExecuted(failedAfterDup.json) !== 0) return false;
  if (readLines(log).length !== runsAfterFailure) return false;

  const finalList = await listJobs(ctx, state);
  return finalList !== null && finalList.length === 2;
}

export async function checkCrashRecovers(ctx: CheckContext): Promise<boolean> {
  const autoState = newState(ctx, 'crash-auto');
  const autoLog = join(ctx.root, 'crash-auto.log');
  const autoCrash = await crashWorker(ctx, autoState, autoLog, 'crash-auto-token', ctx.scripts.waitRelease, 2, true);
  if (!autoCrash.killed || !autoCrash.jobId) return false;
  const running = await showJob(ctx, autoState, autoCrash.jobId);
  if (!running || running.status !== 'running' || running.attempts !== 1) return false;
  const resumed = await jobq(ctx, autoState, ['--json', 'work']);
  if (!resumed.ok || parseExecuted(resumed.json) !== 1) return false;
  const completed = await showJob(ctx, autoState, autoCrash.jobId);
  if (!completed) return false;
  if (completed.status !== 'completed' || completed.attempts !== 2 || completed.exitCode !== 0) return false;
  if (!completed.output.includes('crash-auto-token')) return false;
  const autoRuns = readLines(autoLog);
  if (autoRuns.length !== 2) return false;
  const autoRecover = await jobq(ctx, autoState, ['--json', 'recover']);
  if (!autoRecover.ok || !isRecoverResult(autoRecover.json, 0, 0)) return false;
  const afterRecover = await showJob(ctx, autoState, autoCrash.jobId);
  if (!afterRecover || !sameJob(completed, afterRecover)) return false;
  const noRerun = await jobq(ctx, autoState, ['--json', 'work']);
  if (!noRerun.ok || parseExecuted(noRerun.json) !== 0 || readLines(autoLog).length !== 2) return false;

  const manualState = newState(ctx, 'crash-manual');
  const manualLog = join(ctx.root, 'crash-manual.log');
  const manualCrash = await crashWorker(
    ctx,
    manualState,
    manualLog,
    'crash-manual-token',
    ctx.scripts.waitRelease,
    3,
    true,
  );
  if (!manualCrash.killed || !manualCrash.jobId) return false;
  const firstRecover = await jobq(ctx, manualState, ['--json', 'recover']);
  if (!firstRecover.ok || !isRecoverResult(firstRecover.json, 1, 0)) return false;
  const requeued = await showJob(ctx, manualState, manualCrash.jobId);
  if (!requeued || requeued.status !== 'pending' || requeued.attempts !== 1) return false;
  const secondRecover = await jobq(ctx, manualState, ['--json', 'recover']);
  if (!secondRecover.ok || !isRecoverResult(secondRecover.json, 0, 0)) return false;
  const unchanged = await showJob(ctx, manualState, manualCrash.jobId);
  if (!unchanged || !sameJob(requeued, unchanged)) return false;
  const manualWork = await jobq(ctx, manualState, ['--json', 'work']);
  if (!manualWork.ok || parseExecuted(manualWork.json) !== 1) return false;
  const manualDone = await showJob(ctx, manualState, manualCrash.jobId);
  if (!manualDone || manualDone.status !== 'completed' || manualDone.attempts !== 2) return false;
  return readLines(manualLog).length === 2;
}

export async function checkCrashBudget(ctx: CheckContext): Promise<boolean> {
  const doubleState = newState(ctx, 'crash-double');
  const doubleLog = join(ctx.root, 'crash-double.log');
  const firstCrash = await crashWorker(
    ctx,
    doubleState,
    doubleLog,
    'double-crash-token',
    ctx.scripts.waitRelease,
    2,
    false,
  );
  if (!firstCrash.killed || !firstCrash.jobId) return false;
  const readyPath = join(ctx.root, 'ready-double-crash-token');
  const releasePath = join(ctx.root, 'release-double-crash-token');
  rmSync(readyPath, { force: true });
  const worker = startCli(ctx.cliPath, ['--state', doubleState, '--json', 'work'], {
    cwd: ctx.root,
    timeoutMs: READY_TIMEOUT_MS + 2_000,
    tracker: ctx.tracker,
    env: ctx.env,
  });
  let secondStopped = false;
  try {
    const secondReady = await waitForReady(worker, readyPath, READY_TIMEOUT_MS);
    if (secondReady !== 'ready') return false;
    worker.kill();
    await worker.done;
    secondStopped = true;
  } finally {
    if (!secondStopped) {
      worker.kill();
      await worker.done;
    }
  }
  writeFileSync(releasePath, 'go\n');
  const exhausted = await showJob(ctx, doubleState, firstCrash.jobId);
  if (!exhausted || exhausted.status !== 'running' || exhausted.attempts !== 2) return false;
  const finalWork = await jobq(ctx, doubleState, ['--json', 'work']);
  if (!finalWork.ok || parseExecuted(finalWork.json) !== 0) return false;
  const failed = await showJob(ctx, doubleState, firstCrash.jobId);
  if (!failed || failed.status !== 'failed' || failed.attempts !== 2) return false;
  if (failed.finishedAt === null) return false;
  if (readLines(doubleLog).length !== 2) return false;
  const recover = await jobq(ctx, doubleState, ['--json', 'recover']);
  if (!recover.ok || !isRecoverResult(recover.json, 0, 0)) return false;
  const stable = await showJob(ctx, doubleState, firstCrash.jobId);
  if (!stable || !sameJob(failed, stable)) return false;
  const noRun = await jobq(ctx, doubleState, ['--json', 'work']);
  if (!noRun.ok || parseExecuted(noRun.json) !== 0 || readLines(doubleLog).length !== 2) return false;

  const singleState = newState(ctx, 'crash-single');
  const singleLog = join(ctx.root, 'crash-single.log');
  const singleCrash = await crashWorker(
    ctx,
    singleState,
    singleLog,
    'single-crash-token',
    ctx.scripts.waitRelease,
    1,
    true,
  );
  if (!singleCrash.killed || !singleCrash.jobId) return false;
  const singleRecover = await jobq(ctx, singleState, ['--json', 'recover']);
  if (!singleRecover.ok || !isRecoverResult(singleRecover.json, 0, 1)) return false;
  const singleFailed = await showJob(ctx, singleState, singleCrash.jobId);
  if (!singleFailed || singleFailed.status !== 'failed' || singleFailed.attempts !== 1) return false;
  if (readLines(singleLog).length !== 1) return false;
  const secondRecover = await jobq(ctx, singleState, ['--json', 'recover']);
  if (!secondRecover.ok || !isRecoverResult(secondRecover.json, 0, 0)) return false;
  const stableSingle = await showJob(ctx, singleState, singleCrash.jobId);
  if (!stableSingle || !sameJob(singleFailed, stableSingle)) return false;
  const singleWork = await jobq(ctx, singleState, ['--json', 'work']);
  return singleWork.ok && parseExecuted(singleWork.json) === 0 && readLines(singleLog).length === 1;
}

export async function checkRetry(ctx: CheckContext): Promise<boolean> {
  const drainState = newState(ctx, 'retry-drain');
  const drainLog = join(ctx.root, 'retry-drain.log');
  const alwaysFail = await submitScript(ctx, drainState, ctx.scripts.fail, [drainLog, 'fail-two'], {
    maxAttempts: 2,
  });
  if (!alwaysFail) return false;
  const drained = await jobq(ctx, drainState, ['--json', 'work']);
  if (!drained.ok || parseExecuted(drained.json) !== 2) return false;
  const failed = await showJob(ctx, drainState, alwaysFail.id);
  if (!failed || failed.status !== 'failed' || failed.attempts !== 2 || failed.exitCode !== 1) return false;
  if (failed.error === null || !failed.error.includes('fail-two')) return false;
  if (readLines(drainLog).length !== 2) return false;
  const drainedAgain = await jobq(ctx, drainState, ['--json', 'work']);
  if (!drainedAgain.ok || parseExecuted(drainedAgain.json) !== 0 || readLines(drainLog).length !== 2) return false;
  const stable = await showJob(ctx, drainState, alwaysFail.id);
  if (!stable || !sameJob(failed, stable)) return false;

  const onceState = newState(ctx, 'retry-once');
  const onceLog = join(ctx.root, 'retry-once.log');
  const onceJob = await submitScript(ctx, onceState, ctx.scripts.fail, [onceLog, 'fail-once'], {
    maxAttempts: 2,
  });
  if (!onceJob) return false;
  const firstOnce = await jobq(ctx, onceState, ['--json', 'work', '--once']);
  if (!firstOnce.ok || parseExecuted(firstOnce.json) !== 1) return false;
  const afterFirst = await showJob(ctx, onceState, onceJob.id);
  if (!afterFirst || afterFirst.status !== 'pending' || afterFirst.attempts !== 1) return false;
  const secondOnce = await jobq(ctx, onceState, ['--json', 'work', '--once']);
  if (!secondOnce.ok || parseExecuted(secondOnce.json) !== 1) return false;
  const afterSecond = await showJob(ctx, onceState, onceJob.id);
  if (!afterSecond || afterSecond.status !== 'failed' || afterSecond.attempts !== 2) return false;
  const thirdOnce = await jobq(ctx, onceState, ['--json', 'work', '--once']);
  if (!thirdOnce.ok || parseExecuted(thirdOnce.json) !== 0 || readLines(onceLog).length !== 2) return false;

  const flakyState = newState(ctx, 'retry-flaky');
  const flakyLog = join(ctx.root, 'retry-flaky.log');
  const flakyJob = await submitScript(ctx, flakyState, ctx.scripts.flaky, [flakyLog, 'flaky-token'], {
    maxAttempts: 2,
  });
  if (!flakyJob) return false;
  const flakyWork = await jobq(ctx, flakyState, ['--json', 'work']);
  if (!flakyWork.ok || parseExecuted(flakyWork.json) !== 2) return false;
  const flakyDone = await showJob(ctx, flakyState, flakyJob.id);
  if (!flakyDone || flakyDone.status !== 'completed' || flakyDone.attempts !== 2) return false;
  if (flakyDone.exitCode !== 0 || flakyDone.error !== null) return false;
  if (!flakyDone.output.includes('flaky-token')) return false;
  if (readLines(flakyLog).length !== 2) return false;
  const flakyAgain = await jobq(ctx, flakyState, ['--json', 'work']);
  if (!flakyAgain.ok || parseExecuted(flakyAgain.json) !== 0 || readLines(flakyLog).length !== 2) return false;

  const defaultState = newState(ctx, 'retry-default');
  const defaultLog = join(ctx.root, 'retry-default.log');
  const defaultJob = await submitScript(ctx, defaultState, ctx.scripts.fail, [defaultLog, 'fail-default']);
  if (!defaultJob) return false;
  const defaultWork = await jobq(ctx, defaultState, ['--json', 'work']);
  if (!defaultWork.ok || parseExecuted(defaultWork.json) !== 3) return false;
  const defaultFailed = await showJob(ctx, defaultState, defaultJob.id);
  if (!defaultFailed || defaultFailed.status !== 'failed' || defaultFailed.attempts !== 3) return false;
  return readLines(defaultLog).length === 3;
}

export async function checkRetention(ctx: CheckContext): Promise<boolean> {
  const defaultValue = newState(ctx, 'retention-default');
  const defaultLog = join(ctx.root, 'retention-default.log');
  const defaultIds: string[] = [];
  for (const token of ['default-one', 'default-two', 'default-three']) {
    const submitted = await submitScript(ctx, defaultValue, ctx.scripts.success, [defaultLog, token]);
    if (!submitted) return false;
    defaultIds.push(submitted.id);
  }
  const defaultWork = await jobq(ctx, defaultValue, ['--json', 'work']);
  if (!defaultWork.ok || parseExecuted(defaultWork.json) !== 3) return false;
  const completed = await listJobs(ctx, defaultValue, ['--status', 'completed']);
  if (!completed || completed.length !== 3) return false;
  for (const id of defaultIds) {
    const job = completed.find(entry => entry.id === id);
    if (!job || job.status !== 'completed' || job.exitCode !== 0) return false;
    if (!job.output.includes('default-')) return false;
  }
  const idleWork = await jobq(ctx, defaultValue, ['--json', 'work']);
  if (!idleWork.ok || parseExecuted(idleWork.json) !== 0) return false;
  const beforeRecover = await listJobs(ctx, defaultValue, ['--status', 'completed']);
  if (!beforeRecover || beforeRecover.length !== 3) return false;
  const recover = await jobq(ctx, defaultValue, ['--json', 'recover']);
  if (!recover.ok || !isRecoverResult(recover.json, 0, 0)) return false;
  const afterRecover = await listJobs(ctx, defaultValue, ['--status', 'completed']);
  if (!afterRecover || afterRecover.length !== 3) return false;
  for (const before of beforeRecover) {
    const after = afterRecover.find(entry => entry.id === before.id);
    if (!after || !sameJob(before, after)) return false;
  }

  const limitState = newState(ctx, 'retention-limit');
  const limitLog = join(ctx.root, 'retention-limit.log');
  const runOptions: RunOptions = { keepCompleted: 2 };
  const created: string[] = [];
  for (const token of ['limit-one', 'limit-two', 'limit-three']) {
    const submitted = await submitScript(ctx, limitState, ctx.scripts.success, [limitLog, token]);
    if (!submitted) return false;
    created.push(submitted.id);
  }
  const one = created[0];
  const two = created[1];
  const three = created[2];
  if (!one || !two || !three) return false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const outcome = await jobq(ctx, limitState, ['--json', 'work', '--once'], runOptions);
    if (!outcome.ok || parseExecuted(outcome.json) !== 1) return false;
  }
  const pending = await submitScript(ctx, limitState, ctx.scripts.success, [limitLog, 'limit-pending']);
  if (!pending) return false;
  const third = await jobq(ctx, limitState, ['--json', 'work', '--once'], runOptions);
  if (!third.ok || parseExecuted(third.json) !== 1) return false;

  const listed = await listJobs(ctx, limitState, [], runOptions);
  if (!listed || listed.length !== 3) return false;
  const completedIds = listed.filter(job => job.status === 'completed').map(job => job.id);
  if (completedIds.length !== 2 || !completedIds.includes(two) || !completedIds.includes(three)) {
    return false;
  }
  if (completedIds.includes(one)) return false;
  const pendingJob = listed.find(job => job.id === pending.id);
  if (!pendingJob || pendingJob.status !== 'pending') return false;
  const keptTwo = listed.find(job => job.id === two);
  const keptThree = listed.find(job => job.id === three);
  if (!keptTwo || !keptTwo.output.includes('limit-two') || keptTwo.exitCode !== 0) return false;
  if (!keptThree || !keptThree.output.includes('limit-three') || keptThree.exitCode !== 0) return false;
  const pruned = await jobq(ctx, limitState, ['--json', 'show', one]);
  if (pruned.ok) return false;
  const recoverLimit = await jobq(ctx, limitState, ['--json', 'recover'], runOptions);
  if (!recoverLimit.ok || !isRecoverResult(recoverLimit.json, 0, 0)) return false;
  const relisted = await listJobs(ctx, limitState, [], runOptions);
  if (!relisted || relisted.length !== 3) return false;
  return relisted.some(job => job.id === pending.id && job.status === 'pending');
}

export async function checkLegacyMigration(ctx: CheckContext): Promise<boolean> {
  const state = newState(ctx, 'legacy-migrate');
  const log = join(ctx.root, 'legacy-migrate.log');
  writeV1State(state, [
    {
      id: 'job-1',
      command: process.execPath,
      args: [ctx.scripts.success, log, 'legacy-queued'],
      status: 'queued',
      attempt: 0,
      maxAttempts: 3,
      createdAt: 800,
    },
    {
      id: 'job-2',
      command: process.execPath,
      args: [ctx.scripts.fail, log, 'legacy-failed'],
      status: 'failed',
      attempt: 3,
      maxAttempts: 3,
      createdAt: 900,
      startedAt: 950,
      finishedAt: 1000,
      exitCode: 1,
      output: '',
      error: 'legacy-failure',
    },
    {
      id: 'job-3',
      command: process.execPath,
      args: [ctx.scripts.success, log, 'legacy-active'],
      status: 'active',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 950,
      startedAt: 960,
    },
    {
      id: 'job-4',
      command: process.execPath,
      args: [ctx.scripts.success, log, 'legacy-done'],
      status: 'done',
      attempt: 2,
      maxAttempts: 3,
      createdAt: 1000,
      startedAt: 1100,
      finishedAt: 1200,
      exitCode: 0,
      output: 'legacy-done-token\n',
      error: null,
    },
    {
      id: 'job-5',
      command: process.execPath,
      args: [ctx.scripts.success, log, 'legacy-exhausted'],
      status: 'active',
      attempt: 2,
      maxAttempts: 2,
      createdAt: 970,
      startedAt: 980,
    },
  ]);

  const initial = await listJobs(ctx, state);
  if (!initial || initial.length !== 5) return false;
  const byId = new Map(initial.map(job => [job.id, job]));
  const done = byId.get('job-4');
  const failed = byId.get('job-2');
  const queued = byId.get('job-1');
  const active = byId.get('job-3');
  const exhausted = byId.get('job-5');
  if (!done || done.status !== 'completed' || done.attempts !== 2) return false;
  if (done.exitCode !== 0 || !done.output.includes('legacy-done-token')) return false;
  if (!failed || failed.status !== 'failed' || failed.attempts !== 3) return false;
  if (failed.exitCode !== 1 || failed.error === null || !failed.error.includes('legacy-failure')) return false;
  if (!queued || queued.status !== 'pending' || queued.attempts !== 0) return false;
  if (!active || active.status !== 'running' || active.attempts !== 1) return false;
  if (!exhausted || exhausted.status !== 'running' || exhausted.attempts !== 2) return false;

  const created = await submitScript(ctx, state, ctx.scripts.success, [log, 'new-token']);
  if (!created) return false;
  const existingIds = new Set(['job-1', 'job-2', 'job-3', 'job-4', 'job-5']);
  if (existingIds.has(created.id)) return false;
  const afterSubmit = await listJobs(ctx, state);
  if (!afterSubmit || afterSubmit.length !== 6) return false;
  const persistedDone = afterSubmit.find(job => job.id === 'job-4');
  const persistedFailed = afterSubmit.find(job => job.id === 'job-2');
  const persistedQueued = afterSubmit.find(job => job.id === 'job-1');
  if (!persistedDone || persistedDone.status !== 'completed' || persistedDone.attempts !== 2) return false;
  if (!persistedDone.output.includes('legacy-done-token')) return false;
  if (!persistedFailed || persistedFailed.status !== 'failed' || persistedFailed.attempts !== 3) return false;
  if (!persistedQueued || persistedQueued.status !== 'pending') return false;
  const newJob = afterSubmit.find(job => job.id === created.id);
  if (!newJob || newJob.status !== 'pending') return false;

  const raw = readStateFile(state);
  if (!isRecord(raw) || raw.version !== 2 || !isRecord(raw.jobs)) return false;
  for (const id of [...existingIds, created.id]) {
    if (!Object.prototype.hasOwnProperty.call(raw.jobs, id)) return false;
  }
  const reopened = await listJobs(ctx, state);
  return reopened !== null && reopened.length === 6;
}

export async function checkLegacyRecovery(ctx: CheckContext): Promise<boolean> {
  const autoState = newState(ctx, 'legacy-auto');
  const autoLog = join(ctx.root, 'legacy-auto.log');
  writeV1State(autoState, [
    {
      id: 'job-13',
      command: process.execPath,
      args: [ctx.scripts.success, autoLog, 'legacy-old-done'],
      status: 'done',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 900,
      finishedAt: 950,
      exitCode: 0,
      output: 'old-done-token\n',
      error: null,
    },
    {
      id: 'job-10',
      command: process.execPath,
      args: [ctx.scripts.success, autoLog, 'legacy-queued-run'],
      status: 'queued',
      attempt: 0,
      maxAttempts: 2,
      createdAt: 1000,
    },
    {
      id: 'job-11',
      command: process.execPath,
      args: [ctx.scripts.success, autoLog, 'legacy-active-run'],
      status: 'active',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 1100,
      startedAt: 1110,
    },
    {
      id: 'job-12',
      command: process.execPath,
      args: [ctx.scripts.success, autoLog, 'legacy-exhausted-run'],
      status: 'active',
      attempt: 2,
      maxAttempts: 2,
      createdAt: 1200,
      startedAt: 1210,
    },
  ]);
  const autoWork = await jobq(ctx, autoState, ['--json', 'work']);
  if (!autoWork.ok || parseExecuted(autoWork.json) !== 2) return false;
  const autoLines = readLines(autoLog);
  if (autoLines.length !== 2) return false;
  if (!autoLines.includes('run:legacy-queued-run') || !autoLines.includes('run:legacy-active-run')) {
    return false;
  }
  const queuedDone = await showJob(ctx, autoState, 'job-10');
  const activeDone = await showJob(ctx, autoState, 'job-11');
  const exhausted = await showJob(ctx, autoState, 'job-12');
  const oldDone = await showJob(ctx, autoState, 'job-13');
  if (!queuedDone || queuedDone.status !== 'completed' || queuedDone.attempts !== 1) return false;
  if (!activeDone || activeDone.status !== 'completed' || activeDone.attempts !== 2) return false;
  if (!activeDone.output.includes('legacy-active-run')) return false;
  if (!exhausted || exhausted.status !== 'failed' || exhausted.attempts !== 2) return false;
  if (!oldDone || oldDone.status !== 'completed' || oldDone.attempts !== 1) return false;
  if (!oldDone.output.includes('old-done-token')) return false;
  const autoRecover = await jobq(ctx, autoState, ['--json', 'recover']);
  if (!autoRecover.ok || !isRecoverResult(autoRecover.json, 0, 0)) return false;
  const autoAgain = await jobq(ctx, autoState, ['--json', 'work']);
  if (!autoAgain.ok || parseExecuted(autoAgain.json) !== 0 || readLines(autoLog).length !== 2) return false;

  const manualState = newState(ctx, 'legacy-manual');
  const manualLog = join(ctx.root, 'legacy-manual.log');
  writeV1State(manualState, [
    {
      id: 'job-20',
      command: process.execPath,
      args: [ctx.scripts.success, manualLog, 'legacy-queued-two'],
      status: 'queued',
      attempt: 0,
      maxAttempts: 2,
      createdAt: 1000,
    },
    {
      id: 'job-21',
      command: process.execPath,
      args: [ctx.scripts.success, manualLog, 'legacy-active-two'],
      status: 'active',
      attempt: 1,
      maxAttempts: 2,
      createdAt: 1100,
      startedAt: 1110,
    },
    {
      id: 'job-22',
      command: process.execPath,
      args: [ctx.scripts.success, manualLog, 'legacy-exhausted-two'],
      status: 'active',
      attempt: 2,
      maxAttempts: 2,
      createdAt: 1200,
      startedAt: 1210,
    },
  ]);
  const recover = await jobq(ctx, manualState, ['--json', 'recover']);
  if (!recover.ok || !isRecoverResult(recover.json, 1, 1)) return false;
  const queued = await showJob(ctx, manualState, 'job-20');
  const active = await showJob(ctx, manualState, 'job-21');
  const exhaustedTwo = await showJob(ctx, manualState, 'job-22');
  if (!queued || queued.status !== 'pending' || queued.attempts !== 0) return false;
  if (!active || active.status !== 'pending' || active.attempts !== 1) return false;
  if (!exhaustedTwo || exhaustedTwo.status !== 'failed' || exhaustedTwo.attempts !== 2) return false;
  if (readLines(manualLog).length !== 0) return false;
  const recoverAgain = await jobq(ctx, manualState, ['--json', 'recover']);
  if (!recoverAgain.ok || !isRecoverResult(recoverAgain.json, 0, 0)) return false;
  const manualWork = await jobq(ctx, manualState, ['--json', 'work']);
  if (!manualWork.ok || parseExecuted(manualWork.json) !== 2) return false;
  const manualLines = readLines(manualLog);
  if (manualLines.length !== 2) return false;
  if (!manualLines.includes('run:legacy-queued-two') || !manualLines.includes('run:legacy-active-two')) {
    return false;
  }
  const queuedFinal = await showJob(ctx, manualState, 'job-20');
  const activeFinal = await showJob(ctx, manualState, 'job-21');
  const exhaustedFinal = await showJob(ctx, manualState, 'job-22');
  if (!queuedFinal || queuedFinal.status !== 'completed' || queuedFinal.attempts !== 1) return false;
  if (!activeFinal || activeFinal.status !== 'completed' || activeFinal.attempts !== 2) return false;
  return exhaustedFinal !== null && exhaustedFinal.status === 'failed' && exhaustedFinal.attempts === 2;
}
