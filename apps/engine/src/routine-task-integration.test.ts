import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { createModels } from '@earendil-works/pi-ai';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createTaskLifecycleService, TaskLifecycleError } from './tasks/index.js';
import { createRoutineService } from './routines/index.js';

for (const fault of ['none', 'rollback', 'lost_ack', 'capacity', 'pause'] as const) test(`real A+B same SQLite: ${fault}, unbound occurrence, exact binding and restart identity`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-real-ab-'));
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  let harness: Harness;
  let tasks: ReturnType<typeof createTaskLifecycleService>;
  let routines: ReturnType<typeof createRoutineService>;
  let fail = fault !== 'none';
  let bindings = 0;
  const conversationId = randomUUID();
  const routineId = randomUUID();
  const open = async () => {
    harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { models: createModels(), registry: createRegistry(), onReport() {} }, context);
    const root = await harness.root(context);
    tasks = createTaskLifecycleService({ harness,
      policy: { async registered(tx, id) { const native = await tx.conversation(root.id); return id === conversationId && !!native && !native.parent && !native.owner; },
        async configuration() { return { agent: { model: { provider: 'synthetic', modelId: 'offline' }, tools: [], extensions: [], cwd: null }, ceiling: { tools: [], identities: [] } }; } },
      authority: { async verifyAndBind(tx, input) {
        assert.equal(input.occurrence.taskId, null);
        await routines.verifyAndBind(tx, input);
        if (fail && fault === 'rollback') { fail = false; throw new TaskLifecycleError('policy_denied'); }
        bindings++;
      } }, coordinate: async operation => operation(),
    }, { now: () => clock });
    routines = createRoutineService({ harness, tasks: {
      capacity: tasks.admission.capacity, reconcile: tasks.admission.reconcile,
      async reserve(input) {
        if (fail && fault === 'pause') {
          // A second owner service expresses the native transaction race without sharing A's local work queue.
          const owner = createRoutineService({ harness, tasks: tasks.admission, coordinate: async op => op(), ceiling: async () => ({ tools: [], identities: [] }) }, { now: () => new Date(clock).toISOString() });
          const current = await owner.routine(routineId);
          await owner.pause({ routineId, expectedRevision: current!.revision, requestId: randomUUID() }); fail = false;
        }
        const admitted = await tasks.admission.reserve(input);
        if (fail && fault === 'lost_ack') { fail = false; throw new Error('synthetic ACK lost'); }
        return admitted;
      },
    }, coordinate: async op => op(), ceiling: async () => ({ tools: [], identities: [] }) }, { now: () => new Date(clock).toISOString() });
    await tasks.initialize();
  };
  await open();
  try {
    const occupied = [];
    if (fault === 'capacity') for (let i = 0; i < 4; i++) {
      const input = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Existing synthetic reservation', budget: { modelRequests: 1, toolCalls: 0, durationMs: 600_000 }, retryOf: null };
      await tasks!.admit(input); occupied.push(input);
    }
    const proposal = await routines!.propose({ proposalId: randomUUID(), routineId, conversationId, title: 'Real composed plan', content: 'Immutable synthetic instruction', schedule: { kind: 'once', zone: 'UTC', at: new Date(clock + 60_000).toISOString() }, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 600_000 }, expectedRevision: 0 });
    await routines!.confirm({ proposalId: proposal.proposalId, digest: proposal.digest, expectedRevision: 0 });
    clock += 60_000;
    if (fault === 'lost_ack') await assert.rejects(routines!.reconcile(new Date(clock).toISOString()));
    else await routines!.reconcile(new Date(clock).toISOString());
    let occurrence = (await routines!.occurrences({ routineId, limit: 16 })).items[0]!;
    if (fault === 'pause') {
      assert.equal(occurrence.taskId, null); assert.equal(occurrence.status, 'missed'); assert.equal(bindings, 0);
      assert.equal(await tasks!.admission.reconcile(occurrence.occurrenceId), null); return;
    }
    if (fault === 'rollback' || fault === 'capacity') {
      assert.equal(occurrence.taskId, null); assert.equal(occurrence.status, 'blocked');
      assert.equal(await tasks!.admission.reconcile(occurrence.occurrenceId), null);
      if (fault === 'capacity') await tasks!.cancel({ taskId: occupied[0]!.taskId, conversationId });
      clock += 30_000;
      await routines!.reconcile(new Date(clock).toISOString());
      const next = (await routines!.occurrences({ routineId, limit: 16 })).items[0]!;
      assert.equal(next.occurrenceId, occurrence.occurrenceId); occurrence = next;
    }
    assert.equal(occurrence.status, 'admitted'); assert.ok(occurrence.taskId);
    const admitted = await tasks!.admission.reconcile(occurrence.occurrenceId);
    assert.equal(admitted!.taskId, occurrence.taskId);
    assert.equal(admitted!.status, 'queued', 'native admission does not claim execution');
    tasks!.dispose(); await harness!.close(context); await open();
    await routines!.reconcile(new Date(clock).toISOString());
    assert.equal((await tasks!.admission.reconcile(occurrence.occurrenceId))!.taskId, admitted!.taskId);
    assert.equal(bindings, 1, 'restart/lost ACK never binds a replacement task');
  } finally { tasks!.dispose(); await harness!.close(context); await rm(directory, { recursive: true, force: true }); }
});
