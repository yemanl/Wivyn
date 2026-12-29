import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTasksLedger, reportRequestIdFor, toAgentStatus } from './ledger.js';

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

test('insertPending is idempotent and derives deterministic UUIDv5 reportRequestIds per turn', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-subagent-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(1_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  const first = ledger.insertPending({
    id: '11111111-1111-4111-8111-111111111111',
    ownerConversationId: 'owner-1',
    parentRequestId: 'parent-req-1',
    childRequestId: 'child-req-1',
    role: 'explorer',
    nickname: 'atlas',
    description: 'Inspect routing',
    prompt: 'Find where task actions route.',
    modelId: 'offline',
    thinkingLevel: 'medium',
  });

  assert.equal(first.status, 'pending_init');
  assert.equal(first.role, 'explorer');
  assert.equal(first.nickname, 'atlas');
  assert.equal(first.mode, 'apply');
  assert.equal(first.modelId, 'offline');
  assert.equal(first.thinkingLevel, 'medium');
  assert.equal(first.turnCount, 1);
  assert.equal(first.cleanupPending, false);
  assert.equal(first.createdAt, 1_000);
  assert.equal(first.startedAt, null);
  assert.equal(first.endedAt, null);
  assert.equal(first.reportedAt, null);
  assert.equal(first.reportRequestId, reportRequestIdFor(first.id, 1));
  assert.match(
    first.reportRequestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(toAgentStatus(first), { status: 'pending_init' });

  clock.advance(500);
  const duplicate = ledger.insertPending({
    id: first.id,
    ownerConversationId: 'owner-2',
    childRequestId: 'child-req-2',
    role: 'worker',
    nickname: 'beacon',
    description: 'Overwritten',
    prompt: 'Overwritten',
  });
  assert.deepEqual(duplicate, first);
  assert.equal(ledger.get('missing-id'), undefined);
});

test('full Codex status machine transitions, workspace reports, multi-turn report lookup, and open slot counts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-subagent-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(10_000);
  const ledger = await openTasksLedger(dir, clock.now);
  t.after(() => ledger.close());

  const id = '22222222-2222-4222-8222-222222222222';
  const r1 = ledger.insertPending({
    id,
    ownerConversationId: 'owner-1',
    childRequestId: 'child-req-1',
    role: 'worker',
    nickname: 'cobalt',
    description: 'Implement feature',
    prompt: 'Edit app.ts',
  });
  const turn1ReportId = r1.reportRequestId;

  assert.equal(ledger.countOpenByOwner('owner-1'), 1);
  assert.equal(ledger.markReported(id), false, 'cannot markReported while pending_init');

  clock.advance(100);
  assert.equal(ledger.markRunning(id, { childConversationId: 'child-conv-1', childNativeId: 42 }), true);
  assert.equal(ledger.markRunning(id), false);
  assert.deepEqual(toAgentStatus(ledger.get(id)!), { status: 'running' });

  clock.advance(200);
  assert.equal(
    ledger.complete(id, 'Updated app.ts cleanly.', {
      changedFiles: ['app.ts'],
      mergedFiles: ['app.ts'],
    }),
    true,
  );
  const completed = ledger.get(id)!;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.lastIdleStatus, 'completed');
  assert.equal(ledger.countOpenByOwner('owner-1'), 1, 'completed agent remains open until shutdown');
  assert.deepEqual(toAgentStatus(completed), {
    status: 'completed',
    last_agent_message: 'Updated app.ts cleanly.',
    changedFiles: ['app.ts'],
    mergedFiles: ['app.ts'],
  });
  assert.equal(ledger.markReported(id), true);
  assert.equal(ledger.markReported(id), false);

  // Follow-up turn via startNewTurn
  clock.advance(300);
  const turn2 = ledger.startNewTurn(id, { childRequestId: 'child-req-2', prompt: 'Follow-up work' });
  assert.ok(turn2);
  assert.equal(turn2.status, 'running');
  assert.equal(turn2.turnCount, 2);
  assert.equal(turn2.reportedAt, null);
  assert.notEqual(turn2.reportRequestId, turn1ReportId);
  // Both turn 1 and turn 2 report IDs resolve to the same agent!
  assert.equal(ledger.getByReportRequestId(turn1ReportId)?.id, id);
  assert.equal(ledger.getByReportRequestId(turn2.reportRequestId)?.id, id);

  // Interrupt running turn
  clock.advance(100);
  assert.equal(ledger.markInterrupted(id), true);
  assert.deepEqual(toAgentStatus(ledger.get(id)!), { status: 'interrupted' });
  assert.equal(ledger.countOpenByOwner('owner-1'), 1, 'interrupted agent remains open');

  // Restart turn after interrupt and error
  const turn3 = ledger.startNewTurn(id, { childRequestId: 'child-req-3', prompt: 'Redirected' });
  assert.ok(turn3 && turn3.turnCount === 3);
  assert.equal(ledger.fail(id, 'provider_error'), true);
  assert.deepEqual(toAgentStatus(ledger.get(id)!), { status: 'errored', message: 'provider_error' });
  assert.equal(ledger.countOpenByOwner('owner-1'), 1, 'errored agent remains open until shutdown');

  // H9: Shutdown with cleanupPending keeps slot occupied and blocks reopen until cleanup completes.
  assert.equal(ledger.shutdown(id, { cleanupPending: true }), true);
  assert.equal(ledger.shutdown(id), false, 'shutdown is idempotent');
  assert.equal(ledger.countOpenByOwner('owner-1'), 1, 'pending cleanup must keep slot occupied');
  assert.equal(ledger.get(id)?.cleanupPending, true);
  assert.equal(ledger.reopen(id), undefined, 'reopen must refuse while cleanup_pending = 1');
  assert.equal(ledger.clearCleanupPending(id), true);
  assert.equal(ledger.countOpenByOwner('owner-1'), 0, 'slot is released once cleanup finishes');
  assert.deepEqual(toAgentStatus(ledger.get(id)!), { status: 'shutdown' });

  const reopened = ledger.reopen(id);
  assert.ok(reopened);
  assert.equal(reopened.status, 'errored');
  assert.equal(ledger.countOpenByOwner('owner-1'), 1);
});

test('queries, briefing cursors, and SQLite durability across close/reopen', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-subagent-ledger-reopen-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(50_000);
  const ledger1 = await openTasksLedger(dir, clock.now);
  ledger1.insertPending({
    id: 'a1',
    ownerConversationId: 'owner-1',
    childRequestId: 'r1',
    role: 'explorer',
    nickname: 'atlas',
    description: 'First',
    prompt: 'P1',
  });
  ledger1.markRunning('a1');
  clock.advance(10);
  ledger1.insertPending({
    id: 'a2',
    ownerConversationId: 'owner-1',
    childRequestId: 'r2',
    role: 'default',
    nickname: 'beacon',
    description: 'Second',
    prompt: 'P2',
  });
  ledger1.complete('a2', 'Done 2');
  clock.advance(10);
  ledger1.insertPending({
    id: 'a3',
    ownerConversationId: 'owner-1',
    childRequestId: 'r3',
    role: 'worker',
    nickname: 'cobalt',
    description: 'Third',
    prompt: 'P3',
  });
  ledger1.shutdown('a3', { cleanupPending: true });
  ledger1.close();

  const ledger2 = await openTasksLedger(dir, clock.now);
  t.after(() => ledger2.close());

  assert.equal(ledger2.countOpenByOwner('owner-1'), 3, 'cleanup_pending shutdown row holds slot until cleaned up');
  assert.equal(ledger2.clearCleanupPending('a3'), true);
  assert.equal(ledger2.countOpenByOwner('owner-1'), 2);
  assert.deepEqual(ledger2.usedNicknamesByOwner('owner-1').sort(), ['atlas', 'beacon', 'cobalt']);
  assert.deepEqual(ledger2.listUnsettled().map(r => r.id), ['a1']);
  assert.deepEqual(ledger2.listUnreported().map(r => r.id), ['a2']);
  assert.deepEqual(ledger2.listCleanupPending().map(r => r.id), []);

  const activeOrUnreported = ledger2.listActiveOrUnreportedByOwner('owner-1');
  assert.equal(activeOrUnreported.total, 2);
  assert.deepEqual(activeOrUnreported.tasks.map(r => r.id), ['a1', 'a2']);

  const activeBriefing = ledger2.listTasksForBriefing({ onlyActive: true, order: 'asc' });
  assert.deepEqual(activeBriefing.map(r => r.id), ['a1']);
});
