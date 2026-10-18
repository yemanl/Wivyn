import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProactiveClient, TaskLifecycle, TaskSummary } from '@wivyn/contracts';
import { createTaskAdmissions } from './admission-recovery.js';
const attempt: Parameters<ProactiveClient['admit']>[0] = { taskId: 'fresh-task', requestId: 'fresh-request', conversationId: 'original-chat-b', content: 'Exact original instructions', retryOf: 'old-task', capabilities: [], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600000 } };
test('unknown admission retains immutable reviewed IDs/origin/retryOf through subscription remount; explicit retry converges', async () => {
  let sends = 0; let release!: () => void; const inputs: unknown[] = [];
  const session = createTaskAdmissions({ admit: async value => { sends++; inputs.push(value); if (sends === 1) { await new Promise<void>(r => { release = r; }); throw new Error('runtime_unavailable'); } return {} as TaskSummary; }, task: async () => { throw new Error('not_found'); } });
  const pending = session.confirm(attempt); const unsubscribe = session.subscribe(() => {}); unsubscribe();
  assert.equal(session.busy(attempt.conversationId), true); await session.confirm(attempt); assert.equal(sends, 1);
  release(); await assert.rejects(pending); assert.equal(session.get(attempt.conversationId), attempt);
  await assert.rejects(session.confirm({ ...attempt, taskId: 'replacement' }), /unresolved_admission/); assert.equal(sends, 1);
  await session.confirm(attempt); assert.deepEqual(inputs, [attempt, attempt]); assert.equal(session.get(attempt.conversationId), undefined); assert.equal(session.accepted(attempt), true);
});
test('definite refusal needs authoritative absence; failed reconciliation keeps original review', async () => {
  let unavailable = true;
  const session = createTaskAdmissions({ admit: async () => { throw new Error('policy_denied'); }, task: async () => { throw new Error(unavailable ? 'runtime_unavailable' : 'not_found'); } });
  await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), attempt);
  unavailable = false; await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), undefined); assert.equal(session.accepted(attempt), false);
});
test('an authoritative existing task after a refusal does not replace the unresolved original admission', async () => {
  const session = createTaskAdmissions({ admit: async () => { throw new Error('conflict'); }, task: async () => ({} as TaskLifecycle) });
  await assert.rejects(session.confirm(attempt)); assert.equal(session.get(attempt.conversationId), attempt);
});

test('production custody: an ACK alone never clears; only exact current matched proof permits acknowledgement', async () => {
  const events: string[] = []; let disposition: 'matched' | 'absent' = 'absent';
  const confirmations = {
    summaries: async () => [], read: async () => attempt,
    reconcile: async (input: typeof attempt) => { events.push('compare'); return { input, disposition }; },
    acknowledge: async () => { events.push('acknowledge'); }, retry: async () => {}, release: async () => {},
  };
  const session = createTaskAdmissions({ confirmations, admit: async () => { events.push('admit'); return {} as TaskSummary; }, task: async () => { throw new Error('must_not_use_detail_as_proof'); } });
  await assert.rejects(session.confirm(attempt), /runtime_unavailable/); assert.deepEqual(events, ['admit', 'compare']); assert.equal(session.get(attempt.conversationId), attempt);
  disposition = 'matched'; await session.confirm(attempt); assert.deepEqual(events, ['admit', 'compare', 'admit', 'compare', 'acknowledge']); assert.equal(session.get(attempt.conversationId), undefined);
});
test('production custody: panel/connection lifetime change fences a delayed successful admit before cleanup', async () => {
  let release!: () => void; let reads = 0, acknowledgements = 0;
  const session = createTaskAdmissions({
    confirmations: { summaries: async () => [], read: async () => attempt, reconcile: async input => { reads++; return { input, disposition: 'matched' }; }, acknowledge: async () => { acknowledgements++; }, retry: async () => {}, release: async () => {} },
    admit: async () => { await new Promise<void>(r => { release = r; }); return {} as TaskSummary; }, task: async () => { throw new Error(); },
  });
  const pending = session.confirm(attempt); session.connection(false); release(); await assert.rejects(pending, /runtime_unavailable/);
  assert.equal(reads, 0); assert.equal(acknowledgements, 0); assert.equal(session.get(attempt.conversationId), attempt);
});
test('guarded owner release retires the old in-window confirmation so another review must choose fresh identities', async () => {
  const session = createTaskAdmissions({ admit: async () => { throw new Error('runtime_unavailable'); }, task: async () => { throw new Error('not_found'); } });
  await assert.rejects(session.confirm(attempt)); session.resolve({ ...attempt, capabilities: [...attempt.capabilities] }, false);
  assert.equal(session.get(attempt.conversationId), undefined); assert.equal(session.released(attempt), true); assert.equal(session.accepted(attempt), false);
});

test('shared admission session retires exact cleanup across panel loss while preserving unrelated and newer attempts', async () => {
  const { createConfirmationRecovery } = await import('./confirmation-recovery.js');
  for (const kind of ['acknowledge', 'release'] as const) for (const replaced of [false, true]) {
    const other = { ...attempt, conversationId: 'other', taskId: 'other-task', requestId: 'other-request' };
    const newer = { ...attempt, taskId: 'newer-task', requestId: 'newer-request' };
    let entries = [attempt, other]; let finish!: () => void;
    const confirmations = {
      summaries: async () => entries.map(({ conversationId, taskId, requestId }) => ({ conversationId, taskId, requestId })),
      read: async () => attempt, reconcile: async (input: typeof attempt) => ({ input, disposition: kind === 'acknowledge' ? 'matched' as const : 'absent' as const }),
      async acknowledge() { await new Promise<void>(resolve => { finish = resolve; }); entries = entries.filter(e => e !== attempt); },
      async release() { await new Promise<void>(resolve => { finish = resolve; }); entries = entries.filter(e => e !== attempt); }, retry: async () => {},
    };
    const admissions = createTaskAdmissions({ confirmations, admit: async () => { throw new Error('runtime_unavailable'); }, task: async () => { throw new Error(); } });
    await assert.rejects(admissions.confirm(attempt)); await assert.rejects(admissions.confirm(other));
    const recovery = createConfirmationRecovery(confirmations, outcome => admissions.resolve(outcome.input, outcome.admitted));
    await recovery.refresh(); await recovery.inspect(recovery.state().summaries[0]!); const pending = recovery[kind]();
    recovery.connection(false); admissions.connection(false);
    if (replaced) {
      admissions.resolve(attempt, false); await assert.rejects(admissions.confirm(newer)); entries.push(newer);
    }
    recovery.connection(true); admissions.connection(true); await recovery.refresh();
    finish(); await pending; await recovery.refresh();
    assert.equal(admissions.get(attempt.conversationId), replaced ? newer : undefined);
    assert.equal(admissions.get(other.conversationId), other);
    assert.equal(entries.includes(attempt), false); assert.equal(entries.includes(other), true);
    if (!replaced) assert.equal(kind === 'acknowledge' ? admissions.accepted(attempt) : admissions.released(attempt), true);
  }
});
