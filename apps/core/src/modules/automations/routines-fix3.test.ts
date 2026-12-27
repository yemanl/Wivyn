import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { ModuleError, type Reply } from '@wivyn/protocol';
import { serveChannel } from '../../runtime/channel.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import { gateway, openCore, streamed, toolCalls } from '../../testing/core.js';
import { automationsModule } from './index.js';
import { openAutomationsStore } from './store.js';

function localTime(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeMockConversations(overrides?: {
  submission?: (convId: string, reqId: string) => Promise<{ status: () => Promise<unknown>; wait: () => Promise<unknown> } | undefined>;
  requestResult?: (convId: string, reqId: string) => Promise<unknown>;
}) {
  return defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'root-conv',
      inputState: async () => ({ root: true }),
      list: async () => [],
      isWorking: () => false,
      onWorking: () => () => {},
      recovered: () => Promise.resolve(),
      ...(overrides?.submission ? { submission: overrides.submission } : {}),
      ...(overrides?.requestResult ? { requestResult: overrides.requestResult } : {}),
    },
  }));
}

async function until(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

test('F1 (real Pi Durable): automation_run_now rejects same-conversation and transitive conversation cycles without deadlock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f1-'));
  type GatewayBody = { messages: Array<{ role: string; content: unknown }> };
  let routineBId = '';
  let routineDId = '';
  let routineEId = '';
  const observedToolErrors: string[] = [];

  const model = await gateway((body: GatewayBody, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    const userText = body.messages
      .filter(m => m.role === 'user')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');

    // Routine D runs in C2: unlock automation_run_now via tool_search, then attempt cycle back into C1 via routine E.
    if (userText.includes('ROUTINE_D_IN_C2')) {
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'call_d_search',
            name: 'tool_search',
            arguments: { query: 'automation_run_now' },
          }),
        );
        return;
      }
      if (toolMsgs.length === 1) {
        response.end(
          toolCalls({
            id: 'call_d_to_e',
            name: 'automation_run_now',
            arguments: { id: routineEId },
          }),
        );
        return;
      }
      const toolOut =
        typeof toolMsgs[1]!.content === 'string' ? toolMsgs[1]!.content : JSON.stringify(toolMsgs[1]!.content);
      observedToolErrors.push(`D->E:${toolOut}`);
      response.end(streamed('D_FINISHED_CLEANLY'));
      return;
    }

    // Routine A runs in C1: unlock automation_run_now, call B (same conv C1 -> rejected), call D (C2 -> succeeds, D->E rejected).
    if (toolMsgs.length === 0) {
      response.end(
        toolCalls({
          id: 'call_a_search',
          name: 'tool_search',
          arguments: { query: 'automation_run_now' },
        }),
      );
      return;
    }
    if (toolMsgs.length === 1) {
      response.end(
        toolCalls({
          id: 'call_a_to_b',
          name: 'automation_run_now',
          arguments: { id: routineBId },
        }),
      );
      return;
    }
    if (toolMsgs.length === 2) {
      const toolOut =
        typeof toolMsgs[1]!.content === 'string' ? toolMsgs[1]!.content : JSON.stringify(toolMsgs[1]!.content);
      observedToolErrors.push(`A->B:${toolOut}`);
      response.end(
        toolCalls({
          id: 'call_a_to_d',
          name: 'automation_run_now',
          arguments: { id: routineDId },
        }),
      );
      return;
    }
    response.end(streamed('A_FINISHED_CLEANLY'));
  });

  const core = await openCore(root, { env: model.env() });
  try {
    const convC1 = randomUUID() as Parameters<typeof core.conversations.create>[0]['conversationId'];
    const convC2 = randomUUID() as Parameters<typeof core.conversations.create>[0]['conversationId'];
    await core.conversations.create({ conversationId: convC1 });
    await core.conversations.create({ conversationId: convC2 });

    const routineA = await core.automations.create({
      name: 'Routine A',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'ROUTINE_A_IN_C1',
      conversationId: convC1,
      respectQuietHours: false,
    });
    const routineB = await core.automations.create({
      name: 'Routine B',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'ROUTINE_B_IN_C1',
      conversationId: convC1,
      respectQuietHours: false,
    });
    const routineD = await core.automations.create({
      name: 'Routine D',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'ROUTINE_D_IN_C2',
      conversationId: convC2,
      respectQuietHours: false,
    });
    const routineE = await core.automations.create({
      name: 'Routine E',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'ROUTINE_E_IN_C1',
      conversationId: convC1,
      respectQuietHours: false,
    });

    routineBId = routineB.id;
    routineDId = routineD.id;
    routineEId = routineE.id;

    const runA = await core.automations.runNow({ id: routineA.id });
    assert.equal(runA.status, 'succeeded');
    assert.equal(runA.summary, 'A_FINISHED_CLEANLY');

    assert.ok(observedToolErrors.some(e => e.startsWith('A->B:') && e.includes('automation_conversation_busy')));
    assert.ok(observedToolErrors.some(e => e.startsWith('D->E:') && e.includes('automation_conversation_busy')));

    const runsB = await core.automations.runs({ automationId: routineB.id });
    const runsD = await core.automations.runs({ automationId: routineD.id });
    const runsE = await core.automations.runs({ automationId: routineE.id });
    assert.equal(runsB.runs.length, 0, 'routine B must not have an admitted or orphan run');
    assert.equal(runsD.runs.length, 1);
    assert.equal(runsD.runs[0]!.status, 'succeeded');
    assert.equal(runsE.runs.length, 0, 'routine E must not have an admitted or orphan run');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F2: pre-M4 migrated disabled routines backfill manual reason and enforce all stop boundaries while disabled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f2-'));
  let now = localTime(2026, 11, 25, 10, 0);
  const dbDir = join(root, 'data', 'modules', 'automations');
  await mkdir(dbDir, { recursive: true });

  // Build authentic pre-M4 schema with 3 disabled routines (enabled = 0, no disabled_reason column).
  const rawDb = new DatabaseSync(join(dbDir, 'automations.sqlite'));
  rawDb.exec(`
    CREATE TABLE standing_orders (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL,
      boundaries TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE automations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL,
      schedule_kind TEXT NOT NULL,
      cron_expr TEXT,
      interval_minutes INTEGER,
      run_at INTEGER,
      script_path TEXT,
      prompt TEXT,
      cwd TEXT,
      conversation_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
      idle_only INTEGER NOT NULL DEFAULT 0,
      active_hours_start_minute INTEGER,
      active_hours_end_minute INTEGER,
      last_run_at INTEGER,
      next_run_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      reason TEXT,
      summary TEXT,
      stdout TEXT,
      conversation_id TEXT,
      staged_branch TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      error TEXT
    );
  `);
  for (const id of ['legacy-first', 'legacy-max', 'legacy-exp']) {
    rawDb
      .prepare(
        `INSERT INTO automations VALUES (
          ?, ?, '', 'agent', 'interval', NULL, 60, NULL, NULL, 'Check', NULL, NULL,
          0, 0, 0, NULL, NULL, NULL, NULL, ?, ?
        )`,
      )
      .run(id, id, now - 60_000, now - 60_000);
  }
  rawDb.close();

  let ctx!: ModuleContext;
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => ({ summary: 'ok' }),
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const all = api.list({ includeDisabled: true });
    for (const id of ['legacy-first', 'legacy-max', 'legacy-exp']) {
      const rec = all.find(a => a.id === id)!;
      assert.equal(rec.enabled, false);
      assert.equal(rec.disabledReason, 'manual', `${id} must backfill disabledReason = manual`);
    }

    // 1. Add until.first_success while keeping disabled
    api.update({ id: 'legacy-first', enabled: false, until: { kind: 'first_success' } });
    const r1 = await api.runNow('legacy-first');
    assert.equal(r1.status, 'succeeded');
    assert.equal(api.list({ includeDisabled: true }).find(a => a.id === 'legacy-first')!.disabledReason, 'until_first_success');
    await assert.rejects(
      () => api.runNow('legacy-first'),
      err => err instanceof ModuleError && err.code === 'automation_stopped_by_until',
    );

    // 2. Add maxRuns: 1 while keeping disabled
    api.update({ id: 'legacy-max', enabled: false, maxRuns: 1 });
    const r2 = await api.runNow('legacy-max');
    assert.equal(r2.status, 'succeeded');
    assert.equal(api.list({ includeDisabled: true }).find(a => a.id === 'legacy-max')!.disabledReason, 'max_runs_reached');
    await assert.rejects(
      () => api.runNow('legacy-max'),
      err => err instanceof ModuleError && err.code === 'automation_max_runs_reached',
    );

    // 3. Add expiresAt while keeping disabled, then pass expiry
    api.update({ id: 'legacy-exp', enabled: false, expiresAt: new Date(now + 10_000).toISOString() });
    now += 20_000;
    await assert.rejects(
      () => api.runNow('legacy-exp'),
      err => err instanceof ModuleError && err.code === 'automation_expired',
    );
    assert.equal(api.list({ includeDisabled: true }).find(a => a.id === 'legacy-exp')!.disabledReason, 'expired');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F3: deferred events are atomically disposed on until.event and manual disable and never execute after re-enable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f3-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  const gates = new Map<string, () => void>();
  const started: string[] = [];

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          const eid = event?.eventId ?? 'none';
          started.push(eid);
          await new Promise<void>(resolve => {
            gates.set(eid, resolve);
          });
          return { summary: `done-${eid}` };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    // Case A: until.event stop while A runs and B is deferred, followed by re-enable before A settles.
    const rUntil = api.create({
      name: 'Until-Stop-Routine',
      mode: 'agent',
      prompt: 'Handle',
      trigger: { kind: 'event', source: 'hook', eventTypes: ['work'] },
      until: { kind: 'event', source: 'hook', eventTypes: ['stop'] },
      respectQuietHours: false,
    });

    const pA = api.ingestEvent(
      { source: 'hook', type: 'work', eventId: 'evt-A', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await until(() => gates.has('evt-A'), 'evt-A started');

    const pB = api.ingestEvent(
      { source: 'hook', type: 'work', eventId: 'evt-B', occurredAtMs: now + 1, payload: {} },
      { wait: true },
    );
    await until(() => api.deferredStorageStats().totalCount === 1, 'evt-B deferred');

    // Stop event disables routine and atomically disposes evt-B preserving original stop reason!
    const stopRes = await api.ingestEvent({
      source: 'hook',
      type: 'stop',
      eventId: 'evt-stop',
      occurredAtMs: now + 2,
      payload: {},
    });
    assert.equal(stopRes.decisions.length, 1);
    assert.equal(stopRes.decisions[0]!.reason, 'until_event_matched: hook:stop');
    assert.equal(api.deferredStorageStats().totalCount, 0);

    // Waiter for B resolves immediately with dropped decision preserving original stop reason!
    const resB = await pB;
    assert.equal(resB.runs.length, 0);
    assert.equal(resB.decisions.length, 1);
    assert.equal(resB.decisions[0]!.decision, 'dropped');
    assert.equal(resB.decisions[0]!.reason, 'until_event_matched: hook:stop');

    // Re-enable BEFORE A settles -> starts new lifecycle!
    api.update({ id: rUntil.id, enabled: true });
    gates.get('evt-A')!();
    const resA = await pA;
    assert.equal(resA.runs[0]!.status, 'succeeded');
    await new Promise(r => setTimeout(r, 60));
    assert.deepEqual(started, ['evt-A'], 'evt-B must never execute after re-enablement');

    // Case B: manual disable while A2 runs and B2 is deferred, followed by re-enable before A2 settles.
    const rManual = api.create({
      name: 'Manual-Stop-Routine',
      mode: 'agent',
      prompt: 'Handle',
      trigger: { kind: 'event', source: 'hook2', eventTypes: ['work'] },
      respectQuietHours: false,
    });
    const pA2 = api.ingestEvent(
      { source: 'hook2', type: 'work', eventId: 'evt-A2', occurredAtMs: now + 10, payload: {} },
      { wait: true },
    );
    await until(() => gates.has('evt-A2'), 'evt-A2 started');
    const pB2 = api.ingestEvent(
      { source: 'hook2', type: 'work', eventId: 'evt-B2', occurredAtMs: now + 11, payload: {} },
      { wait: true },
    );
    await until(() => api.deferredStorageStats().totalCount === 1, 'evt-B2 deferred');

    api.update({ id: rManual.id, enabled: false });
    const resB2 = await pB2;
    assert.equal(resB2.runs.length, 0);
    assert.equal(resB2.decisions[0]!.decision, 'dropped');
    assert.equal(resB2.decisions[0]!.reason, 'manual');

    api.update({ id: rManual.id, enabled: true });
    gates.get('evt-A2')!();
    await pA2;
    await new Promise(r => setTimeout(r, 60));
    assert.deepEqual(started, ['evt-A', 'evt-A2'], 'evt-B2 must never execute after manual disable + re-enable');
  } finally {
    for (const release of gates.values()) release();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F4: overlapping drains process a deferred row exactly once with no duplicate_event audit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f4-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let gateCount = 0;
  let releaseGate!: () => void;
  const gatePromise = new Promise<void>(r => {
    releaseGate = r;
  });
  let gateEntered!: () => void;
  const entered = new Promise<void>(r => {
    gateEntered = r;
  });
  let executed = 0;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        isIdle: async () => {
          gateCount += 1;
          if (gateCount === 1) {
            gateEntered();
            await gatePromise;
          }
          return true;
        },
        agentHandler: async () => {
          executed += 1;
          return { summary: 'ran-once' };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'Overlap-Drain',
      mode: 'agent',
      prompt: 'Run',
      idleOnly: true,
      trigger: { kind: 'event', source: 'hook', eventTypes: ['ping'] },
      respectQuietHours: false,
    });

    // Seed a deferred row directly via store-level SQL so we can fire 5 overlapping drainDue() calls cleanly.
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    const payloadId = randomUUID();
    db.prepare(
      `INSERT INTO automation_deferred_payloads
       (id, source, event_type, event_id, subject, occurred_at, payload_json, metadata_json, payload_preview, byte_size, created_at)
       VALUES (?, 'hook', 'ping', 'evt-overlap-1', NULL, ?, '{}', NULL, '{}', 64, ?)`,
    ).run(payloadId, now, now);
    db.prepare(
      `INSERT INTO automation_deferred_events
       (id, automation_id, source, event_type, event_id, subject, occurred_at, payload_json, metadata_json, payload_preview, enqueued_at, lifecycle_gen, payload_id, byte_size)
       VALUES (?, ?, 'hook', 'ping', 'evt-overlap-1', NULL, ?, '{}', NULL, NULL, ?, 1, ?, 64)`,
    ).run(randomUUID(), auto.id, now, now, payloadId);
    db.close();

    // Launch 5 overlapping drainDue calls simultaneously while the first pauses inside isIdle!
    const drains = [api.drainDue(), api.drainDue(), api.drainDue(), api.drainDue(), api.drainDue()];
    await entered;
    releaseGate();
    await Promise.all(drains);
    await until(() => executed === 1, 'deferred event executed once');
    await new Promise(r => setTimeout(r, 60));

    const decisions = api.eventDecisions({ automationId: auto.id });
    assert.equal(decisions.length, 1, `expected exactly 1 decision, got ${JSON.stringify(decisions)}`);
    assert.equal(decisions[0]!.decision, 'allowed');
    assert.equal(executed, 1);
  } finally {
    releaseGate();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F5: new arrivals enqueue behind deferred backlog (FIFO) and transient gate errors schedule retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f5-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseA!: () => void;
  const gateA = new Promise<void>(r => {
    releaseA = r;
  });
  let aStarted!: () => void;
  const aStartedP = new Promise<void>(r => {
    aStarted = r;
  });
  let failGateOnce = false;
  let gateFailedCount = 0;
  const executedOrder: string[] = [];

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        isIdle: async () => {
          if (failGateOnce) {
            failGateOnce = false;
            gateFailedCount += 1;
            throw new Error('transient_gate_failure');
          }
          return true;
        },
        agentHandler: async ({ event }) => {
          const eid = event?.eventId ?? 'none';
          executedOrder.push(eid);
          if (eid === 'evt-A') {
            aStarted();
            await gateA;
          }
          return { summary: `ok-${eid}` };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    api.create({
      name: 'FIFO-Budget',
      mode: 'agent',
      prompt: 'Handle',
      idleOnly: true,
      maxRuns: 2,
      trigger: { kind: 'event', source: 'hook', eventTypes: ['job'] },
      respectQuietHours: false,
    });

    // A executes; B is deferred while A runs.
    const pA = api.ingestEvent(
      { source: 'hook', type: 'job', eventId: 'evt-A', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await aStartedP;
    const pB = api.ingestEvent(
      { source: 'hook', type: 'job', eventId: 'evt-B', occurredAtMs: now + 1, payload: {} },
      { wait: true },
    );
    await until(() => api.deferredStorageStats().totalCount === 1, 'evt-B queued');

    // Inject transient gate failure when A settles and tries to drain B.
    failGateOnce = true;
    releaseA();
    await pA;
    await until(() => gateFailedCount === 1, 'B first drain hit transient gate failure');

    // Gate has now recovered; C arrives immediately — must NOT overtake B!
    const resC = await api.ingestEvent(
      { source: 'hook', type: 'job', eventId: 'evt-C', occurredAtMs: now + 2, payload: {} },
      { wait: true },
    );
    const resB = await pB;

    assert.equal(resB.runs[0]!.status, 'succeeded');
    assert.equal(resC.runs.length, 0);
    assert.equal(resC.decisions[0]!.decision, 'dropped');
    assert.equal(resC.decisions[0]!.reason, 'max_runs_reached');
    assert.deepEqual(executedOrder, ['evt-A', 'evt-B'], 'B must execute before C');

    // Also verify retry timer drains a deferred event after transient failure even without a new arrival!
    const auto2 = api.create({
      name: 'Retry-Timer-Only',
      mode: 'agent',
      prompt: 'Handle',
      idleOnly: true,
      trigger: { kind: 'event', source: 'hook2', eventTypes: ['job'] },
      respectQuietHours: false,
    });
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    const pid = randomUUID();
    db.prepare(
      `INSERT INTO automation_deferred_payloads
       (id, source, event_type, event_id, subject, occurred_at, payload_json, metadata_json, payload_preview, byte_size, created_at)
       VALUES (?, 'hook2', 'job', 'evt-retry-auto', NULL, ?, '{}', NULL, '{}', 64, ?)`,
    ).run(pid, now, now);
    db.prepare(
      `INSERT INTO automation_deferred_events
       (id, automation_id, source, event_type, event_id, subject, occurred_at, payload_json, metadata_json, payload_preview, enqueued_at, lifecycle_gen, payload_id, byte_size)
       VALUES (?, ?, 'hook2', 'job', 'evt-retry-auto', NULL, ?, '{}', NULL, NULL, ?, 1, ?, 64)`,
    ).run(randomUUID(), auto2.id, now, now, pid);
    db.close();

    failGateOnce = true;
    await api.drainDue(); // first drain fails transiently and schedules automatic retry timer!
    await until(() => executedOrder.includes('evt-retry-auto'), 'retry timer drained deferred event automatically');
  } finally {
    releaseA();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F6: deleting a routine immediately settles deferred wait:true callers and safely completes in-flight run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f6-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseA!: () => void;
  const gateA = new Promise<void>(r => {
    releaseA = r;
  });
  let aStarted!: () => void;
  const aStartedP = new Promise<void>(r => {
    aStarted = r;
  });

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => {
          aStarted();
          await gateA;
          return { summary: 'finished-after-delete' };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'Delete-Me',
      mode: 'agent',
      prompt: 'Run',
      trigger: { kind: 'event', source: 'hook', eventTypes: ['go'] },
      respectQuietHours: false,
    });

    const pA = api.ingestEvent(
      { source: 'hook', type: 'go', eventId: 'evt-del-A', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await aStartedP;

    const pB = api.ingestEvent(
      { source: 'hook', type: 'go', eventId: 'evt-del-B', occurredAtMs: now + 1, payload: {} },
      { wait: true },
    );
    await until(() => api.deferredStorageStats().totalCount === 1, 'evt-del-B deferred');

    // Delete routine while A is still running and B is waiting!
    assert.equal(api.remove(auto.id), true);

    // B's wait:true must resolve immediately with explicit cancelledCount: 1 (never hang!).
    const resB = await Promise.race([
      pB,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('deferred waiter hung after delete')), 2_000)),
    ]);
    assert.equal(resB.cancelledCount, 1);
    assert.equal(resB.decisions.length, 0);
    assert.equal(resB.runs.length, 0);
    assert.equal(api.deferredStorageStats().totalCount, 0);
    assert.equal(api.deferredStorageStats().payloadCount, 0);

    // Release A: must complete cleanly without throwing unknown_automation_run!
    releaseA();
    const resA = await pA;
    assert.equal(resA.runs[0]!.status, 'succeeded');
  } finally {
    releaseA();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F7: deferred serialization preserves empty string subject, metadata, and primitive payload fields across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f7-'));
  const now = localTime(2026, 11, 25, 10, 0);
  const receivedEvents: Array<{ eventId: string; subject: string | null | undefined; metadata: Record<string, string> | undefined; payload: Record<string, unknown> }> = [];

  // Phase 1: create routine filtering on subject === "", metadata.tag === "", payload.empty === "", payload.zero === 0, payload.flag === false
  let ctx1!: ModuleContext;
  const host1 = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          if (event) {
            receivedEvents.push({
              eventId: event.eventId,
              subject: event.subject,
              metadata: event.metadata,
              payload: event.payload,
            });
          }
          return { summary: 'matched' };
        },
      }),
      defineModule(c => {
        ctx1 = c;
        return { name: 'probe1' };
      }),
    ],
  });

  const api1 = ctx1.use('automations');
  const auto = api1.create({
    name: 'Empty-Subject-Filter',
    mode: 'agent',
    prompt: 'Handle',
    trigger: {
      kind: 'event',
      source: 'hook',
      eventTypes: ['item'],
      filter: {
        mode: 'all',
        rules: [
          { field: 'subject', op: 'eq', value: '' },
          { field: 'metadata.tag', op: 'eq', value: '' },
          { field: 'payload.empty', op: 'eq', value: '' },
          { field: 'payload.zero', op: 'eq', value: 0 },
          { field: 'payload.flag', op: 'eq', value: false },
        ],
      },
    },
    respectQuietHours: false,
  });

  // Immediate event succeeds and preserves subject === ""
  const imm = await api1.ingestEvent(
    {
      source: 'hook',
      type: 'item',
      eventId: 'evt-imm-empty',
      subject: '',
      occurredAtMs: now,
      payload: { empty: '', zero: 0, flag: false },
      metadata: { tag: '' },
    },
    { wait: true },
  );
  assert.equal(imm.decisions[0]!.decision, 'allowed');
  assert.equal(imm.decisions[0]!.subject, '');
  assert.equal(imm.runs[0]!.status, 'succeeded');

  // Seed an unwatched running run so the next identical event is durably deferred across restart.
  const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
  db.prepare(
    `INSERT INTO automation_runs (id, automation_id, status, conversation_id, started_at, request_id, mode)
     VALUES ('run-blocker', ?, 'running', 'conv-b', ?, 'req-b', 'agent')`,
  ).run(auto.id, now);
  db.close();

  const def = await api1.ingestEvent(
    {
      source: 'hook',
      type: 'item',
      eventId: 'evt-def-empty',
      subject: '',
      occurredAtMs: now + 1,
      payload: { empty: '', zero: 0, flag: false },
      metadata: { tag: '' },
    },
    { wait: false },
  );
  assert.equal(def.deferredCount, 1);
  await host1.close();

  // Phase 2: full restart — blocker reconciles as interrupted_before_start, deferred event drains & matches identically!
  let ctx2!: ModuleContext;
  const host2 = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now + 5_000,
    modules: [
      makeMockConversations({
        submission: async () => undefined,
      }),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          if (event) {
            receivedEvents.push({
              eventId: event.eventId,
              subject: event.subject,
              metadata: event.metadata,
              payload: event.payload,
            });
          }
          return { summary: 'matched-after-restart' };
        },
      }),
      defineModule(c => {
        ctx2 = c;
        return { name: 'probe2' };
      }),
    ],
  });

  try {
    const api2 = ctx2.use('automations');
    await until(() => receivedEvents.some(e => e.eventId === 'evt-def-empty'), 'deferred empty-subject event executed');
    const afterEvent = receivedEvents.find(e => e.eventId === 'evt-def-empty')!;
    assert.equal(afterEvent.subject, '');
    assert.deepEqual(afterEvent.metadata, { tag: '' });
    assert.deepEqual(afterEvent.payload, { empty: '', zero: 0, flag: false });
    const dec = api2.eventDecisions({ automationId: auto.id }).find(d => d.eventId === 'evt-def-empty')!;
    assert.equal(dec.decision, 'allowed');
    assert.equal(dec.subject, '');
  } finally {
    await host2.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F8: post-gate trigger kind or source change still evaluates newly applicable until.event and commits stop + audit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f8-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let gateHook: (() => Promise<void>) | null = null;
  let ranCount = 0;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        isIdle: async () => {
          if (gateHook) await gateHook();
          return true;
        },
        agentHandler: async () => {
          ranCount += 1;
          return { summary: 'should-not-run' };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'PostGate-Until-Change',
      mode: 'agent',
      prompt: 'Run',
      idleOnly: true,
      trigger: { kind: 'event', source: 'hook', eventTypes: ['stop.now'] },
      respectQuietHours: false,
    });

    gateHook = async () => {
      // While blocked in isIdle, change trigger to schedule AND add until.event matching the blocked event!
      api.update({
        id: auto.id,
        trigger: { kind: 'schedule' },
        scheduleKind: 'interval',
        intervalMinutes: 60,
        until: { kind: 'event', source: 'hook', eventTypes: ['stop.now'] },
      });
    };

    const res = await api.ingestEvent(
      { source: 'hook', type: 'stop.now', eventId: 'evt-f8-1', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    assert.equal(ranCount, 0);
    assert.equal(res.decisions.length, 1);
    assert.equal(res.decisions[0]!.decision, 'dropped');
    assert.equal(res.decisions[0]!.reason, 'until_event_matched: hook:stop.now');

    const latest = api.list({ includeDisabled: true }).find(a => a.id === auto.id)!;
    assert.equal(latest.enabled, false);
    assert.equal(latest.disabledReason, 'until_event_matched: hook:stop.now');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F9: long scheduled execution does not block subsequent ticks, expiry sweeps, deferred drains, or reconciliation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f9-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseSlow!: () => void;
  const slowGate = new Promise<void>(r => {
    releaseSlow = r;
  });
  let slowStarted!: () => void;
  const slowStartedP = new Promise<void>(r => {
    slowStarted = r;
  });
  const ranIds: string[] = [];

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ automation }) => {
          ranIds.push(automation.name);
          if (automation.name === 'Slow-Sched') {
            slowStarted();
            await slowGate;
          }
          return { summary: `ok-${automation.name}` };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    api.create({
      name: 'Slow-Sched',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 1,
      prompt: 'Slow',
      respectQuietHours: false,
    });
    const fast = api.create({
      name: 'Fast-Sched',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 5,
      prompt: 'Fast',
      respectQuietHours: false,
    });
    const expiring = api.create({
      name: 'Expiring-Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Expire',
      expiresAt: new Date(now + 4 * 60_000).toISOString(),
      respectQuietHours: false,
    });

    // Tick 1 at +2 min: launches Slow-Sched (which stays blocked in agentHandler!).
    now += 2 * 60_000;
    const tick1 = api.drainDue();
    await slowStartedP;

    // Advance to +6 min while Slow-Sched is STILL unsettled: Fast-Sched is due AND Expiring-Routine expired!
    now += 4 * 60_000;
    const tick2Runs = await Promise.race([
      api.drainDue(),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Tick 2 blocked behind Slow-Sched!')), 2_000)),
    ]);

    assert.equal(tick2Runs.length, 1);
    assert.equal(tick2Runs[0]!.automationId, fast.id);
    assert.equal(tick2Runs[0]!.status, 'succeeded');
    assert.equal(api.list({ includeDisabled: true }).find(a => a.id === expiring.id)!.disabledReason, 'expired');

    // Release Slow-Sched -> Tick 1 completes cleanly.
    releaseSlow();
    const tick1Runs = await tick1;
    assert.equal(tick1Runs.length, 1);
    assert.equal(tick1Runs[0]!.status, 'succeeded');
  } finally {
    releaseSlow();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F10: shutdown rejects uncommitted in-flight ingestion with retryable automations_stopping and webhook returns 503', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f10-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseGate!: () => void;
  const gateP = new Promise<void>(r => {
    releaseGate = r;
  });
  let enteredGate!: () => void;
  const enteredP = new Promise<void>(r => {
    enteredGate = r;
  });

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        webhookConfig: { enabled: true, host: '127.0.0.1', port: 0, routes: { hook: { defaultEventType: 'ping' } } },
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        isIdle: async () => {
          enteredGate();
          await gateP;
          return true;
        },
        agentHandler: async () => ({ summary: 'ok' }),
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  const api = ctx.use('automations');
  api.create({
    name: 'Shutdown-Gate',
    mode: 'agent',
    prompt: 'Handle',
    idleOnly: true,
    trigger: { kind: 'event', source: 'webhook', eventTypes: ['ping'] },
    respectQuietHours: false,
  });

  await until(() => api.webhookAddress() !== null, 'webhook bound');
  const addr = api.webhookAddress()!;

  // Send real HTTP webhook request that pauses inside isIdle (uncommitted!).
  const fetchPromise = fetch(`http://${addr.host}:${addr.port}/hooks/hook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-wivyn-event-id': 'evt-shutdown-http' },
    body: JSON.stringify({ hello: 'world' }),
  });

  // Also test direct ingestEvent paused inside isIdle.
  await enteredP;
  const directErrorPromise = api
    .ingestEvent(
      { source: 'webhook', type: 'ping', eventId: 'evt-shutdown-direct', occurredAtMs: now, payload: {} },
      { wait: false },
    )
    .then(
      () => null,
      err => err,
    );

  // Stop runtime while both are uncommitted, then release gate!
  const stopPromise = host.close();
  await new Promise(r => setTimeout(r, 30));
  releaseGate();

  const [httpRes, directErr] = await Promise.all([fetchPromise, directErrorPromise, stopPromise]);
  assert.equal(httpRes.status, 503, 'webhook must reject uncommitted shutdown ingestion with 503, never 202');
  const body = (await httpRes.json()) as { error: string; retryable: boolean };
  assert.equal(body.error, 'automations_stopping');
  assert.equal(body.retryable, true);

  assert.ok(directErr instanceof ModuleError && directErr.code === 'automations_stopping');

  // Verify SQLite has zero decisions and zero deferred rows for uncommitted events.
  const store = await openAutomationsStore(join(root, 'data', 'modules', 'automations'), () => now, join(root, 'home'));
  try {
    assert.equal(store.listEventDecisions().length, 0);
    assert.equal(store.countDeferredEvents(), 0);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F11: deferred storage shares fan-out payloads, enforces per-routine & global byte ceilings with retryable backpressure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f11-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  const gates = new Map<string, () => void>();
  const started: string[] = [];

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        webhookConfig: { enabled: true, host: '127.0.0.1', port: 0, routes: { hook: { defaultEventType: 'big' } } },
        deferredLimits: {
          maxEventsPerAutomation: 100,
          maxBytesPerAutomation: 6_500,
          maxBytesTotal: 14_000,
        },
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ automation, event }) => {
          const key = `${automation.name}:${event?.eventId}`;
          started.push(key);
          if (event?.eventId === 'evt-block') {
            await new Promise<void>(resolve => {
              gates.set(automation.name, resolve);
            });
          }
          return { summary: `ok-${key}` };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const r1 = api.create({
      name: 'R1',
      mode: 'agent',
      prompt: 'Run',
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['big', 'r1only'] },
      respectQuietHours: false,
    });
    const r2 = api.create({
      name: 'R2',
      mode: 'agent',
      prompt: 'Run',
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['big', 'r2only'] },
      respectQuietHours: false,
    });
    const r3 = api.create({
      name: 'R3',
      mode: 'agent',
      prompt: 'Run',
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['big', 'r3only'] },
      respectQuietHours: false,
    });

    // Block all 3 routines with active runs.
    await api.ingestEvent(
      { source: 'webhook', type: 'big', eventId: 'evt-block', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    await until(() => gates.size === 3, 'all 3 routines running');

    // Fan-out a ~3,000-byte event across all 3 routines -> stored ONCE in automation_deferred_payloads!
    const sharedPayload = { blob: 'x'.repeat(2_800) };
    const fanOut = await api.ingestEvent(
      { source: 'webhook', type: 'big', eventId: 'evt-shared-3k', occurredAtMs: now + 1, payload: sharedPayload },
      { wait: false },
    );
    assert.equal(fanOut.deferredCount, 3);
    const stats1 = api.deferredStorageStats();
    assert.equal(stats1.totalCount, 3);
    assert.equal(stats1.payloadCount, 1, 'fan-out payload must be stored once and referenced by all 3 routines');
    assert.ok(stats1.totalBytes < 6_500, `shared storage bytes (${stats1.totalBytes}) must not multiply 3x`);

    // Per-routine byte ceiling: a second 3k event on R1 exceeds maxBytesPerAutomation (5,000) -> retryable error + HTTP 503!
    await until(() => api.webhookAddress() !== null, 'webhook bound');
    const addr = api.webhookAddress()!;
    const res503 = await fetch(`http://${addr.host}:${addr.port}/hooks/hook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-wivyn-event-type': 'r1only',
        'x-wivyn-event-id': 'evt-r1-over-per-auto',
      },
      body: JSON.stringify({ blob: 'y'.repeat(2_800) }),
    });
    assert.equal(res503.status, 503);
    const errBody = (await res503.json()) as { error: string; retryable: boolean };
    assert.equal(errBody.error, 'automation_deferred_queue_full');
    assert.equal(errBody.retryable, true);

    // Already accepted work is intact! Release all 3 blockers and verify evt-shared-3k executes on all 3 & GCs payloads.
    for (const release of gates.values()) release();
    await until(
      () =>
        started.includes('R1:evt-shared-3k') &&
        started.includes('R2:evt-shared-3k') &&
        started.includes('R3:evt-shared-3k'),
      'all 3 routines drained shared deferred event',
    );
    await until(() => api.deferredStorageStats().totalCount === 0, 'deferred queue empty');
    assert.equal(api.deferredStorageStats().payloadCount, 0, 'shared payload must GC after last reference drains');

    // Global aggregate byte ceiling across distinct routines: block all 3 again via SQL running rows.
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    for (const [idx, r] of [r1, r2, r3].entries()) {
      db.prepare(
        `INSERT INTO automation_runs (id, automation_id, status, started_at, mode)
         VALUES (?, ?, 'running', ?, 'agent')`,
      ).run(`run-cap-${idx}`, r.id, now + 100);
    }
    db.close();

    // 4k on R1 + 4k on R2 = ~8.5k (< 10k global cap); 4k on R3 exceeds 10k global cap!
    await api.ingestEvent({ source: 'webhook', type: 'r1only', eventId: 'g1', occurredAtMs: now + 101, payload: { b: 'a'.repeat(3_900) } });
    await api.ingestEvent({ source: 'webhook', type: 'r2only', eventId: 'g2', occurredAtMs: now + 102, payload: { b: 'b'.repeat(3_900) } });
    await assert.rejects(
      () =>
        api.ingestEvent({
          source: 'webhook',
          type: 'r3only',
          eventId: 'g3',
          occurredAtMs: now + 103,
          payload: { b: 'c'.repeat(3_900) },
        }),
      err => err instanceof ModuleError && err.code === 'automation_deferred_queue_full',
    );
    assert.equal(api.deferredStorageStats().totalCount, 2, 'previously accepted work preserved after backpressure');
  } finally {
    for (const release of gates.values()) release();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F12: manual runNow returns automation_busy while maxRuns:1 first run is active, then automation_max_runs_reached after settlement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f12-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseRun!: () => void;
  const runGate = new Promise<void>(r => {
    releaseRun = r;
  });
  let started!: () => void;
  const startedP = new Promise<void>(r => {
    started = r;
  });

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => {
          started();
          await runGate;
          return { summary: 'first-done' };
        },
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  try {
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'One-Shot',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Run once',
      maxRuns: 1,
      respectQuietHours: false,
    });

    const first = api.runNow(auto.id);
    await startedP;

    // While first execution is still running (runCount === 0): MUST return automation_busy per ADR-0033 §7!
    await assert.rejects(
      () => api.runNow(auto.id),
      err => err instanceof ModuleError && err.code === 'automation_busy',
    );

    releaseRun();
    const settled = await first;
    assert.equal(settled.status, 'succeeded');

    // After settlement (runCount === 1 >= maxRuns): MUST return automation_max_runs_reached!
    await assert.rejects(
      () => api.runNow(auto.id),
      err => err instanceof ModuleError && err.code === 'automation_max_runs_reached',
    );
  } finally {
    releaseRun();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('F13: automations.runs pagination reports total and truncated consistently for record-limit and filtered queries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-f13-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => ({ summary: 'ok' }),
      }),
      defineModule(c => {
        ctx = c;
        return { name: 'probe' };
      }),
    ],
  });

  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const channel = serveChannel(
    { input: clientToServer, output: serverToClient },
    call => host.call({ module: call.module, method: call.method, input: call.input }),
    () => host.close(),
  );
  const pending = new Map<string, (reply: Reply) => void>();
  let buf = '';
  serverToClient.on('data', chunk => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Reply;
        if ('ok' in msg && pending.has(msg.id)) {
          pending.get(msg.id)?.(msg);
          pending.delete(msg.id);
        }
      }
      nl = buf.indexOf('\n');
    }
  });
  const rpc = (method: string, input: Record<string, unknown>) =>
    new Promise<Reply>(resolve => {
      const id = randomUUID();
      const [mod, meth] = method.split('.');
      pending.set(id, resolve);
      clientToServer.write(`${JSON.stringify({ id, module: mod, method: meth, input })}\n`);
    });

  try {
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'Paginated',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Run',
      respectQuietHours: false,
    });

    // Seed 100 small runs (70 succeeded, 30 failed) directly.
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    const insert = db.prepare(
      `INSERT INTO automation_runs (id, automation_id, status, started_at, finished_at, summary, mode)
       VALUES (?, ?, ?, ?, ?, 'small', 'agent')`,
    );
    for (let i = 0; i < 100; i += 1) {
      const status = i < 70 ? 'succeeded' : 'failed';
      insert.run(`run-pg-${i}`, auto.id, status, now + i * 1000, now + i * 1000 + 10);
    }
    db.close();

    // Page 1 (limit 25, offset 0): truncated must be true, total must be 100!
    const p1 = await rpc('automations.runs', { automationId: auto.id, limit: 25, offset: 0 });
    assert.equal(p1.ok, true);
    const r1 = p1.value as { runs: unknown[]; total?: number; truncated?: boolean };
    assert.equal(r1.runs.length, 25);
    assert.equal(r1.total, 100);
    assert.equal(r1.truncated, true);

    // Page 4 (limit 25, offset 75 — exact last page): truncated must be omitted, total must be 100!
    const p4 = await rpc('automations.runs', { automationId: auto.id, limit: 25, offset: 75 });
    assert.equal(p4.ok, true);
    const r4 = p4.value as { runs: unknown[]; total?: number; truncated?: boolean };
    assert.equal(r4.runs.length, 25);
    assert.equal(r4.total, 100);
    assert.equal(r4.truncated, undefined);

    // Filtered query (status: 'failed', limit 10): total must be 30, truncated must be true!
    const pf = await rpc('automations.runs', { automationId: auto.id, status: 'failed', limit: 10, offset: 0 });
    assert.equal(pf.ok, true);
    const rf = pf.value as { runs: unknown[]; total?: number; truncated?: boolean };
    assert.equal(rf.runs.length, 10);
    assert.equal(rf.total, 30);
    assert.equal(rf.truncated, true);

    // Tool automation_runs also reports total & truncated consistently!
    const runsTool = ctx.tool('automation_runs')!;
    const toolRes = await runsTool.execute({ automationId: auto.id, limit: 25 }, {} as never, {} as never);
    const firstOut = toolRes.output?.[0] as { text: string } | undefined;
    assert.ok(firstOut);
    const parsedTool = JSON.parse(firstOut.text) as {
      runs: unknown[];
      total: number;
      truncated?: boolean;
    };
    assert.equal(parsedTool.runs.length, 25);
    assert.equal(parsedTool.total, 100);
    assert.equal(parsedTool.truncated, true);
  } finally {
    clientToServer.end();
    await channel;
    await rm(root, { recursive: true, force: true });
  }
});
