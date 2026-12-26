import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTasksLedger, reportRequestIdFor } from './ledger.js';

function makeClock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
      return current;
    },
  };
}

test('insertQueued is idempotent on id and derives a deterministic UUIDv5 reportRequestId', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(1_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  const first = ledger.insertQueued({
    id: '11111111-1111-4111-8111-111111111111',
    ownerConversationId: 'owner-1',
    parentRequestId: 'parent-req-1',
    childRequestId: 'child-req-1',
    kind: 'explore',
    description: 'Inspect routing',
    prompt: 'Find where task actions route.',
  });

  assert.equal(first.status, 'queued');
  assert.equal(first.ownerConversationId, 'owner-1');
  assert.equal(first.parentRequestId, 'parent-req-1');
  assert.equal(first.childConversationId, null);
  assert.equal(first.childNativeId, null);
  assert.equal(first.cleanupPending, false);
  assert.equal(first.createdAt, 1_000);
  assert.equal(first.startedAt, null);
  assert.equal(first.endedAt, null);
  assert.equal(first.reportedAt, null);
  assert.equal(first.reportRequestId, reportRequestIdFor(first.id));
  assert.match(
    first.reportRequestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );

  clock.advance(500);
  const duplicate = ledger.insertQueued({
    id: first.id,
    ownerConversationId: 'owner-2',
    parentRequestId: 'parent-req-2',
    childRequestId: 'child-req-2',
    kind: 'general',
    description: 'Overwritten description',
    prompt: 'Overwritten prompt',
  });

  assert.deepEqual(duplicate, first);
  assert.deepEqual(ledger.get(first.id), first);
  assert.equal(ledger.get('missing-id'), undefined);
});

test('lifecycle transitions queued -> running -> finished and markReported work cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(10_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  const id = '22222222-2222-4222-8222-222222222222';
  ledger.insertQueued({
    id,
    ownerConversationId: 'owner-1',
    childRequestId: 'child-req-1',
    kind: 'explore',
    description: 'Check ledger',
    prompt: 'Read ledger files.',
  });

  // Cannot markReported while queued.
  assert.equal(ledger.markReported(id), false);

  assert.equal(ledger.setChild(id, 'child-conv-1', 42), true);
  assert.equal(ledger.get(id)?.childConversationId, 'child-conv-1');
  assert.equal(ledger.get(id)?.childNativeId, 42);

  clock.advance(250);
  assert.equal(ledger.markRunning(id, { childConversationId: 'child-conv-1', childNativeId: 42 }), true);
  assert.equal(ledger.markRunning(id), false, 'running -> running does not re-win');
  assert.equal(ledger.markReported(id), false, 'cannot markReported while running');

  const running = ledger.get(id)!;
  assert.equal(running.status, 'running');
  assert.equal(running.startedAt, 10_250);
  assert.equal(running.endedAt, null);

  clock.advance(750);
  assert.equal(ledger.finish(id, 'Found 3 files.'), true);

  const finished = ledger.get(id)!;
  assert.equal(finished.status, 'finished');
  assert.equal(finished.resultSummary, 'Found 3 files.');
  assert.equal(finished.error, null);
  assert.equal(finished.endedAt, 11_000);
  assert.equal(finished.reportedAt, null);

  clock.advance(100);
  assert.equal(ledger.markReported(id), true);
  assert.equal(ledger.markReported(id), false, 'second markReported is a no-op');
  assert.equal(ledger.get(id)?.reportedAt, 11_100);
});

test('terminal states are immutable and conditional transitions have single-winner semantics', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(20_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  // 1. Winner is finish: later fail/stop/finish/markRunning/setChild/insertQueued cannot mutate it.
  const finishedId = '33333333-3333-4333-8333-333333333331';
  ledger.insertQueued({
    id: finishedId,
    ownerConversationId: 'owner-1',
    childRequestId: 'cr-1',
    kind: 'explore',
    description: 'Finish first',
    prompt: 'p',
  });
  ledger.markRunning(finishedId, { childConversationId: 'cc-1', childNativeId: 7 });
  clock.advance(100);
  assert.equal(ledger.finish(finishedId, 'Done'), true);

  clock.advance(100);
  assert.equal(ledger.finish(finishedId, 'Overwritten'), false);
  assert.equal(ledger.fail(finishedId, 'Late error'), false);
  assert.equal(ledger.stop(finishedId), false);
  assert.equal(ledger.markRunning(finishedId, { childConversationId: 'cc-x', childNativeId: 99 }), false);
  assert.equal(ledger.setChild(finishedId, 'cc-x', 99), false);

  const afterFinished = ledger.get(finishedId)!;
  assert.equal(afterFinished.status, 'finished');
  assert.equal(afterFinished.resultSummary, 'Done');
  assert.equal(afterFinished.error, null);
  assert.equal(afterFinished.childConversationId, 'cc-1');
  assert.equal(afterFinished.childNativeId, 7);
  assert.equal(afterFinished.endedAt, 20_100);
  assert.equal(afterFinished.cleanupPending, false);

  // 2. Winner is fail: later finish/stop/fail lose.
  const failedId = '33333333-3333-4333-8333-333333333332';
  ledger.insertQueued({
    id: failedId,
    ownerConversationId: 'owner-1',
    childRequestId: 'cr-2',
    kind: 'general',
    description: 'Fail first',
    prompt: 'p',
  });
  assert.equal(ledger.fail(failedId, 'interrupted_before_start'), true);
  assert.equal(ledger.finish(failedId, 'Too late'), false);
  assert.equal(ledger.stop(failedId), false);
  assert.equal(ledger.fail(failedId, 'Second error'), false);
  assert.equal(ledger.get(failedId)?.status, 'failed');
  assert.equal(ledger.get(failedId)?.error, 'interrupted_before_start');

  // markReported with note preserves existing error and sets reportedAt.
  assert.equal(ledger.markReported(failedId, { note: 'conversation_archived' }), true);
  assert.equal(ledger.get(failedId)?.error, 'interrupted_before_start');
  assert.notEqual(ledger.get(failedId)?.reportedAt, null);

  // markReported with note on a finished row records note when error was null without changing status/summary.
  assert.equal(ledger.markReported(finishedId, { note: 'conversation_archived' }), true);
  assert.equal(ledger.get(finishedId)?.status, 'finished');
  assert.equal(ledger.get(finishedId)?.resultSummary, 'Done');
  assert.equal(ledger.get(finishedId)?.error, 'conversation_archived');

  // 3. Winner is stop (directly from queued): sets reportedAt + cleanupPending, blocks finish/fail/stop/markRunning.
  const stoppedId = '33333333-3333-4333-8333-333333333333';
  ledger.insertQueued({
    id: stoppedId,
    ownerConversationId: 'owner-1',
    childRequestId: 'cr-3',
    kind: 'explore',
    description: 'Stop while queued',
    prompt: 'p',
  });
  clock.advance(50);
  assert.equal(ledger.stop(stoppedId), true);
  assert.equal(ledger.stop(stoppedId), false);
  assert.equal(ledger.finish(stoppedId, 'Too late'), false);
  assert.equal(ledger.fail(stoppedId, 'Too late'), false);
  assert.equal(ledger.markRunning(stoppedId), false);
  assert.equal(ledger.setChild(stoppedId, 'cc-3', 13), false);
  assert.equal(ledger.markReported(stoppedId), false);

  const stopped = ledger.get(stoppedId)!;
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.endedAt, 20_250);
  assert.equal(stopped.reportedAt, 20_250);
  assert.equal(stopped.cleanupPending, true);

  assert.equal(ledger.clearCleanupPending(stoppedId), true);
  assert.equal(ledger.clearCleanupPending(stoppedId), false);
  assert.equal(ledger.get(stoppedId)?.cleanupPending, false);

  assert.equal(ledger.setCleanupPending(stoppedId), true);
  assert.equal(ledger.setCleanupPending(stoppedId), false);
  assert.equal(ledger.get(stoppedId)?.cleanupPending, true);
});

test('list filters (listByOwner, listUnsettled, listUnreported, listCleanupPending) return expected subsets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(30_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  const make = (id: string, owner: string) => {
    clock.advance(10);
    return ledger.insertQueued({
      id,
      ownerConversationId: owner,
      childRequestId: `cr-${id}`,
      kind: 'explore',
      description: `Task ${id}`,
      prompt: `Prompt ${id}`,
    });
  };

  make('t-queued', 'owner-a');
  make('t-running', 'owner-a');
  ledger.markRunning('t-running', { childConversationId: 'cc-run', childNativeId: 2 });

  make('t-finished-unreported', 'owner-a');
  ledger.markRunning('t-finished-unreported', { childConversationId: 'cc-fin', childNativeId: 3 });
  clock.advance(10);
  ledger.finish('t-finished-unreported', 'ok');

  make('t-failed-unreported', 'owner-b');
  clock.advance(10);
  ledger.fail('t-failed-unreported', 'boom');

  make('t-finished-reported', 'owner-a');
  clock.advance(10);
  ledger.finish('t-finished-reported', 'done');
  ledger.markReported('t-finished-reported');

  make('t-stopped-pending', 'owner-b');
  clock.advance(10);
  ledger.stop('t-stopped-pending');

  make('t-stopped-cleaned', 'owner-b');
  clock.advance(10);
  ledger.stop('t-stopped-cleaned');
  ledger.clearCleanupPending('t-stopped-cleaned');

  assert.deepEqual(
    ledger.listByOwner('owner-a').map(r => r.id),
    ['t-finished-reported', 't-finished-unreported', 't-running', 't-queued'],
  );
  assert.deepEqual(
    ledger.listByOwner('owner-a', { limit: 2 }).map(r => r.id),
    ['t-finished-reported', 't-finished-unreported'],
  );
  assert.deepEqual(
    ledger.listByOwner('owner-b').map(r => r.id),
    ['t-stopped-cleaned', 't-stopped-pending', 't-failed-unreported'],
  );
  assert.deepEqual(
    ledger.listUnsettled().map(r => r.id),
    ['t-queued', 't-running'],
  );
  assert.deepEqual(
    ledger.listUnreported().map(r => r.id),
    ['t-finished-unreported', 't-failed-unreported'],
  );
  assert.deepEqual(
    ledger.listCleanupPending().map(r => r.id),
    ['t-stopped-pending'],
  );
});

test('ledger persists all rows and flags across close and reopen of the same directory', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(50_000);
  const firstOpen = await openTasksLedger(dir, clock.now);

  firstOpen.insertQueued({
    id: 'persist-running',
    ownerConversationId: 'owner-1',
    parentRequestId: 'pr-1',
    childRequestId: 'cr-1',
    kind: 'general',
    description: 'Long job',
    prompt: 'Do work',
  });
  clock.advance(100);
  firstOpen.markRunning('persist-running', { childConversationId: 'child-1', childNativeId: 11 });

  firstOpen.insertQueued({
    id: 'persist-stopped',
    ownerConversationId: 'owner-1',
    childRequestId: 'cr-2',
    kind: 'explore',
    description: 'Stopped job',
    prompt: 'Search',
  });
  clock.advance(100);
  firstOpen.stop('persist-stopped');

  firstOpen.insertQueued({
    id: 'persist-finished',
    ownerConversationId: 'owner-1',
    childRequestId: 'cr-3',
    kind: 'explore',
    description: 'Finished job',
    prompt: 'Summarize',
  });
  clock.advance(100);
  firstOpen.finish('persist-finished', 'Summary text');

  firstOpen.close();
  // Closing twice is safe.
  firstOpen.close();

  const reopened = await openTasksLedger(dir, clock.now);
  t.after(() => reopened.close());

  const running = reopened.get('persist-running');
  assert.equal(running?.status, 'running');
  assert.equal(running?.parentRequestId, 'pr-1');
  assert.equal(running?.childConversationId, 'child-1');
  assert.equal(running?.childNativeId, 11);
  assert.equal(running?.startedAt, 50_100);

  const stopped = reopened.get('persist-stopped');
  assert.equal(stopped?.status, 'stopped');
  assert.equal(stopped?.cleanupPending, true);
  assert.equal(stopped?.reportedAt, 50_200);

  const finished = reopened.get('persist-finished');
  assert.equal(finished?.status, 'finished');
  assert.equal(finished?.resultSummary, 'Summary text');
  assert.equal(finished?.reportedAt, null);

  assert.deepEqual(
    reopened.listUnsettled().map(r => r.id),
    ['persist-running'],
  );
  assert.deepEqual(
    reopened.listCleanupPending().map(r => r.id),
    ['persist-stopped'],
  );
  assert.deepEqual(
    reopened.listUnreported().map(r => r.id),
    ['persist-finished'],
  );

  // Terminal immutability still holds after reopen.
  assert.equal(reopened.fail('persist-finished', 'after restart'), false);
  assert.equal(reopened.get('persist-finished')?.status, 'finished');
});
