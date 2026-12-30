import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openTasksLedger, reportRequestIdFor, toAgentStatus, toVisibleAgentStatus } from './ledger.js';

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
    agentPath: '/root/inspect_routing',
    taskName: 'inspect_routing',
    parentPlanning: false,
    delegatedTask: 'Find where task actions route.',
    delegatedRequestId: 'child-req-1',
    parentRequestId: 'parent-req-1',
    childRequestId: 'child-req-1',
    description: 'Inspect routing',
    prompt: 'Find where task actions route.',
    modelId: 'offline',
    reasoningEffort: 'medium',
  });

  assert.equal(first.status, 'pending_init');
  assert.equal(first.agentPath, '/root/inspect_routing');
  assert.equal(first.taskName, 'inspect_routing');
  assert.equal(first.modelId, 'offline');
  assert.equal(first.reasoningEffort, 'medium');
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
    agentPath: '/root/other',
    taskName: 'other',
    parentPlanning: false,
    delegatedTask: 'Overwritten',
    delegatedRequestId: 'child-req-2',
    childRequestId: 'child-req-2',
    description: 'Overwritten',
    prompt: 'Overwritten',
  });
  assert.deepEqual(duplicate, first);
  assert.equal(ledger.get('missing-id'), undefined);
});

test('V2 ledger status transitions, tree-scoped active counts, mailbox, and durability across reopen', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-subagent-ledger-v2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const clock = makeClock(10_000);
  const ledger1 = await openTasksLedger(dir, clock.now);

  const id = '22222222-2222-4222-8222-222222222222';
  ledger1.insertPending({
    id,
    ownerConversationId: 'owner-1',
    agentPath: '/root/feature_work',
    taskName: 'feature_work',
    parentPlanning: false,
    delegatedTask: 'Edit app.ts',
    delegatedRequestId: 'child-req-1',
    childRequestId: 'child-req-1',
    description: 'Implement feature',
    prompt: 'Edit app.ts',
  });

  assert.equal(ledger1.countActiveByTree('owner-1'), 1);
  assert.equal(ledger1.getByPath('owner-1', '/root/feature_work')?.id, id);

  clock.advance(100);
  assert.equal(
    ledger1.markRunning(id, { childConversationId: 'child-conv-1', childNativeId: 42 }),
    true,
  );
  assert.equal(ledger1.countActiveByTree('owner-1'), 1);

  clock.advance(200);
  ledger1.recordSubagentFileChange({
    treeId: 'owner-1',
    ownerConversationId: 'owner-1',
    agentId: id,
    agentPath: '/root/feature_work',
    turnNumber: 1,
    originRequestId: 'parent-req-1',
    toolName: 'edit',
    filePath: 'app.ts',
    parentEntryId: 12,
  });
  assert.equal(
    ledger1.completeTurnAndEnqueueMailbox({
      agentId: id,
      submissionId: 'child-req-1',
      turnNumber: 1,
      lastAgentMessage: 'Updated app.ts cleanly.',
      resultSummary: 'Updated app.ts cleanly.',
      mailboxMessageId: 'msg-final-1',
      mailboxBody: 'Updated app.ts cleanly.',
      provenanceJson: '{}',
      originRequestId: null,
    }),
    true,
  );
  assert.equal(ledger1.countActiveByTree('owner-1'), 0, 'completed agent does not consume active slot');
  assert.equal(ledger1.listPendingParentWakeMessages('owner-1').length, 1);
  ledger1.close();

  const ledger2 = await openTasksLedger(dir, clock.now);
  t.after(() => ledger2.close());

  const completed = ledger2.get(id)!;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.agentPath, '/root/feature_work');
  assert.deepEqual(toVisibleAgentStatus(ledger2, completed), {
    status: 'completed',
    last_agent_message: 'Updated app.ts cleanly.',
    changedFiles: ['app.ts'],
  });
  assert.equal(ledger2.listSharedFileChangesByRequest('owner-1', 'parent-req-1').length, 1);
});
