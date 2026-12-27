import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  EVENT_ID_MAX_CHARS,
  ModuleError,
  type Reply,
  WIRE_LIMITS,
} from '@wivyn/protocol';
import { serveChannel } from '../../runtime/channel.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import {
  automationsModule,
  type EventSource,
  type EventSourceContext,
  WebhookEventSource,
} from './index.js';

function localTime(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeMockConversations() {
  return defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'root-conv',
      inputState: async () => ({ root: true }),
      list: async () => [],
      isWorking: () => false,
      onWorking: () => () => {},
      recovered: () => Promise.resolve(),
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

test('H1: no deadlock on self/mutual automation_run_now, wait:false duplicates & unrelated candidates/drainDue never block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-h1-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  let releaseA!: () => void;
  const gateA = new Promise<void>(r => {
    releaseA = r;
  });
  let notifyAStarted!: () => void;
  const aStarted = new Promise<void>(r => {
    notifyAStarted = r;
  });

  let releaseGateBlocked!: () => void;
  const gateBlocked = new Promise<void>(r => {
    releaseGateBlocked = r;
  });
  let notifyGateEntered!: () => void;
  const gateEntered = new Promise<void>(r => {
    notifyGateEntered = r;
  });

  let selfBusyCode = '';
  let mutualBusyFromB = '';
  let mutualBusyFromA = '';
  let scheduledRan = 0;
  let unrelatedBRan = 0;

  let routineAId = '';
  let routineBId = '';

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
          notifyGateEntered();
          await gateBlocked;
          return true;
        },
        agentHandler: async ({ automation }) => {
          const api = ctx.use('automations');
          if (automation.id === routineAId) {
            // Self-recursion: must fail immediately with automation_busy instead of deadlocking!
            try {
              await api.runNow(routineAId);
            } catch (err) {
              selfBusyCode = err instanceof ModuleError ? err.code : String(err);
            }
            // Chain A -> runNow(B) where B tries runNow(A): B gets automation_busy, both finish cleanly!
            const bRun = await api.runNow(routineBId);
            assert.equal(bRun.status, 'succeeded');
            notifyAStarted();
            await gateA;
            return { summary: 'A-done' };
          }
          if (automation.id === routineBId) {
            try {
              await api.runNow(routineAId);
            } catch (err) {
              mutualBusyFromB = err instanceof ModuleError ? err.code : String(err);
            }
            return { summary: 'B-done' };
          }
          if (automation.name === 'Mutual-X') {
            try {
              await api.runNow(routineAId);
            } catch (err) {
              mutualBusyFromA = err instanceof ModuleError ? err.code : String(err);
            }
            return { summary: 'X-done' };
          }
          if (automation.name === 'Unrelated-Event') {
            unrelatedBRan += 1;
            return { summary: 'unrelated-ok' };
          }
          if (automation.name === 'Scheduled-C') {
            scheduledRan += 1;
            return { summary: 'sched-ok' };
          }
          return { summary: 'ok' };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    const routineA = api.create({
      name: 'Routine-A',
      mode: 'agent',
      prompt: 'Run A',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['h1.*'] },
    });
    routineAId = routineA.id;

    const routineB = api.create({
      name: 'Routine-B',
      mode: 'agent',
      prompt: 'Run B',
      respectQuietHours: false,
      scheduleKind: 'interval',
      intervalMinutes: 60,
    });
    routineBId = routineB.id;

    const mutualX = api.create({
      name: 'Mutual-X',
      mode: 'agent',
      prompt: 'Run X',
      respectQuietHours: false,
      scheduleKind: 'interval',
      intervalMinutes: 60,
    });

    const unrelated = api.create({
      name: 'Unrelated-Event',
      mode: 'agent',
      prompt: 'Run unrelated',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['h1.*'] },
    });

    const scheduledC = api.create({
      name: 'Scheduled-C',
      mode: 'agent',
      prompt: 'Run sched',
      respectQuietHours: false,
      scheduleKind: 'interval',
      intervalMinutes: 5,
    });

    // Launch Routine-A via wait:false; A tries self-recursion + A->B->A cycle, then pauses at gateA
    const firstRes = await api.ingestEvent(
      { source: 'webhook', type: 'h1.go', eventId: 'evt-h1-1', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    await aStarted;
    assert.equal(selfBusyCode, 'automation_busy');
    assert.equal(mutualBusyFromB, 'automation_busy');
    assert.equal(firstRes.runs.length, 2);

    // Concurrent manual run on Mutual-X attempting runNow(A) while A is in-flight -> gets automation_busy cleanly
    const xRun = await api.runNow(mutualX.id);
    assert.equal(xRun.status, 'succeeded');
    assert.equal(mutualBusyFromA, 'automation_busy');

    // Duplicate delivery with wait:false MUST return immediately while A is still blocked!
    const dupRes = await api.ingestEvent(
      { source: 'webhook', type: 'h1.go', eventId: 'evt-h1-1', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    const dupDecisionA = dupRes.decisions.find(d => d.automationId === routineA.id);
    assert.equal(dupDecisionA?.decision, 'dropped');
    assert.equal(dupDecisionA?.reason, 'duplicate_event');

    // Scheduled drainDue MUST NOT be blocked by A's in-flight event execution!
    now += 10 * 60_000;
    const dueRuns = await api.drainDue();
    assert.ok(dueRuns.some(r => r.automationId === scheduledC.id && r.status === 'succeeded'));
    assert.equal(scheduledRan, 1);

    // Distinct event with wait:false while A is blocked -> A defers durably, unrelated B runs immediately!
    const unrelatedBefore = unrelatedBRan;
    const mixedRes = await api.ingestEvent(
      { source: 'webhook', type: 'h1.go', eventId: 'evt-h1-2', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    assert.equal(mixedRes.deferredCount, 1);
    assert.ok(mixedRes.runs.some(r => r.automationId === unrelated.id));
    await until(() => unrelatedBRan === unrelatedBefore + 1, 'unrelated candidate B did not run while A was busy');

    // Candidate blocked in async isIdle gate MUST NOT block an unrelated candidate in the same ingestEvent call!
    const gateRoutine = api.create({
      name: 'Gate-Blocked',
      mode: 'agent',
      prompt: 'Blocked in idle gate',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'gate-src', eventTypes: ['g.*'] },
    });
    const fastRoutine = api.create({
      name: 'Fast-Unblocked',
      mode: 'agent',
      prompt: 'Fast',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'gate-src', eventTypes: ['g.*'] },
    });
    const gateIngest = api.ingestEvent(
      { source: 'gate-src', type: 'g.one', eventId: 'evt-g-1', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    await gateEntered;
    // Fast-Unblocked already committed & finished while Gate-Blocked is still stuck inside isIdle()!
    await until(
      () => api.runs({ automationId: fastRoutine.id }).some(r => r.status === 'succeeded'),
      'fast candidate was blocked by slow gate on unrelated candidate',
    );
    assert.equal(api.runs({ automationId: gateRoutine.id }).length, 0);

    releaseGateBlocked();
    releaseA();
    await gateIngest;

    // Once A finishes, deferred evt-h1-2 automatically drains and executes on A!
    await until(
      () =>
        api
          .eventDecisions({ automationId: routineA.id })
          .some(d => d.eventId === 'evt-h1-2' && d.decision === 'allowed'),
      'deferred evt-h1-2 did not drain after A finished',
    );
  } finally {
    releaseGateBlocked();
    releaseA();
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H2: events arriving while an unwatched recovered run awaits reconciliation are durably queued across restart and manual runNow returns automation_busy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-h2-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;

  // Phase 1: create event routine and seed an unwatched running row in SQLite
  let host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({ pollIntervalMs: 0, disableBuiltinWebhook: true }),
      defineModule(c => ({ name: 'p1', start: () => void (ctx = c) })),
    ],
  });
  const routine = ctx.use('automations').create({
    name: 'Unwatched Recovery Routine',
    mode: 'agent',
    prompt: 'Handle event',
    respectQuietHours: false,
    trigger: { kind: 'event', source: 'webhook', eventTypes: ['orders.*'] },
  });
  await host.close();

  const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
  db.prepare(
    `INSERT INTO automation_runs (id, automation_id, status, conversation_id, started_at, request_id, mode)
     VALUES ('run-unwatched', ?, 'running', 'conv-unwatched', ?, 'req-unwatched', 'agent')`,
  ).run(routine.id, now - 5_000);
  db.close();

  // Phase 2: reopen with transient submission lookup failure so run-unwatched stays running with NO watcher
  let lookupFailing = true;
  let pollerCursor: string | null = null;
  let pollerCtx!: EventSourceContext;
  const mockConv = defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'root-conv',
      inputState: async () => ({ root: true }),
      list: async () => [],
      isWorking: () => false,
      onWorking: () => () => {},
      recovered: () => Promise.resolve(),
      submission: async (_convId: string, reqId: string) => {
        if (reqId === 'req-unwatched' && lookupFailing) {
          throw new Error('transient_lookup_failure');
        }
        return {
          status: async () => ({ status: 'done' as const }),
          wait: async () => ({ status: 'done' as const }),
        };
      },
      requestResult: async (_convId: string, reqId: string) => ({
        requestId: reqId,
        status: 'answered' as const,
        reply: 'RECOVERED_RUN',
        finalAnswer: 'RECOVERED_RUN',
        toolResults: [],
      }),
      wasReviewAborted: async () => false,
    },
  }));

  const fakePoller: EventSource = {
    id: 'fake-poller',
    label: 'Fake Poller',
    start(sourceCtx) {
      pollerCtx = sourceCtx;
    },
    stop() {},
  };

  const handledDeferred: string[] = [];
  host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      mockConv,
      automationsModule({
        pollIntervalMs: 0,
        webhookConfig: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          routes: { orders: { defaultEventType: 'orders.created' } },
        },
        eventSources: [fakePoller],
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          if (event) handledDeferred.push(event.eventId);
          return { summary: `handled:${event?.eventId ?? 'manual'}` };
        },
      }),
      defineModule(c => ({ name: 'p2', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    await until(() => api.webhookAddress() !== null, 'webhook did not start');
    const addr = api.webhookAddress()!;

    // Manual path while unwatched recovered run is running -> rejects with automation_busy
    await assert.rejects(
      () => api.runNow(routine.id),
      err => err instanceof ModuleError && err.code === 'automation_busy',
    );

    // Webhook delivery while unwatched recovered run is running -> durably queued, returns 202 with deferredCount: 1
    const res = await fetch(`http://${addr.host}:${addr.port}/hooks/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-wivyn-event-id': 'evt-deferred-webhook-1',
      },
      body: JSON.stringify({ orderId: 42 }),
    });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { accepted: boolean; deferredCount?: number };
    assert.equal(body.accepted, true);
    assert.equal(body.deferredCount, 1);

    // Polling source advancing cursor after ingest is also safe because the event is durably queued
    const pollRes = await pollerCtx.sink.ingest(
      {
        source: 'webhook',
        type: 'orders.created',
        eventId: 'evt-deferred-poll-2',
        occurredAtMs: now,
        payload: { orderId: 43 },
      },
      { wait: false },
    );
    assert.equal(pollRes.deferredCount, 1);
    pollerCtx.setCursor('fake-poller', 'cursor-43');
    pollerCursor = pollerCtx.getCursor('fake-poller');
    assert.equal(pollerCursor, 'cursor-43');
  } finally {
    await host.close();
  }

  // Phase 3: crash/restart while events are deferred; lookup now succeeds -> recovered run settles AND both deferred events drain & execute!
  lookupFailing = false;
  host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      mockConv,
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          if (event) handledDeferred.push(event.eventId);
          return { summary: `handled:${event?.eventId ?? 'manual'}` };
        },
      }),
      defineModule(c => ({ name: 'p3', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    await until(
      () => handledDeferred.includes('evt-deferred-webhook-1') && handledDeferred.includes('evt-deferred-poll-2'),
      'deferred events did not drain after recovered run reconciled across restart',
    );
    const decisions = api.eventDecisions({ automationId: routine.id });
    assert.ok(decisions.some(d => d.eventId === 'evt-deferred-webhook-1' && d.decision === 'allowed' && d.runId));
    assert.ok(decisions.some(d => d.eventId === 'evt-deferred-poll-2' && d.decision === 'allowed' && d.runId));
    const runs = api.runs({ automationId: routine.id });
    assert.equal(runs.find(r => r.id === 'run-unwatched')?.status, 'succeeded');
    assert.equal(runs.filter(r => r.status === 'succeeded').length, 3);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H3 + M5: manually disabled routine enforces until.first_success/maxRuns, and manual expiry/maxRuns rejection persists deactivation across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-h3-m5-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;
  let nextSilent = true;
  let changedEvents = 0;

  const openHost = () =>
    openRuntime({
      home: join(root, 'home'),
      dataDirectory: join(root, 'data'),
      now: () => now,
      onEvent: ev => {
        if (ev.module === 'automations' && ev.event === 'changed') changedEvents += 1;
      },
      modules: [
        makeMockConversations(),
        automationsModule({
          pollIntervalMs: 0,
          disableBuiltinWebhook: true,
          getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
          agentHandler: async () => (nextSilent ? { silent: true, silentReason: 'nothing' } : { summary: 'done' }),
        }),
        defineModule(c => ({
          name: 'probe',
          start: () => {
            ctx = c;
          },
        })),
      ],
    });

  let host = await openHost();

  let manualUntilId = '';
  let expiredManualId = '';
  let maxedManualId = '';

  try {
    const api = ctx.use('automations');

    // H3: created with enabled:false + until.first_success
    const manualUntil = api.create({
      name: 'Manual Disabled Until First Success',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check',
      enabled: false,
      until: { kind: 'first_success' },
    });
    manualUntilId = manualUntil.id;
    assert.equal(manualUntil.enabled, false);
    assert.equal(manualUntil.disabledReason, 'manual');

    // First manual run settles silent -> still allowed to run manually
    nextSilent = true;
    const r1 = await api.runNow(manualUntilId);
    assert.equal(r1.status, 'silent');
    assert.equal(api.list().find(a => a.id === manualUntilId)!.disabledReason, 'manual');

    // Second manual run succeeds -> records until_first_success even though enabled was already false!
    nextSilent = false;
    const r2 = await api.runNow(manualUntilId);
    assert.equal(r2.status, 'succeeded');
    const afterSuccess = api.list().find(a => a.id === manualUntilId)!;
    assert.equal(afterSuccess.enabled, false);
    assert.equal(afterSuccess.disabledReason, 'until_first_success');

    // Third manual run MUST be rejected until explicitly re-enabled!
    await assert.rejects(
      () => api.runNow(manualUntilId),
      err => err instanceof ModuleError && err.code === 'automation_stopped_by_until',
    );

    // Explicit re-enable clears stop reason and allows execution again
    api.update({ id: manualUntilId, enabled: true });
    const r3 = await api.runNow(manualUntilId);
    assert.equal(r3.status, 'succeeded');
    assert.equal(api.list().find(a => a.id === manualUntilId)!.disabledReason, 'until_first_success');

    // M5: manual rejection on expired routine MUST commit deactivation before throwing
    const expAuto = api.create({
      name: 'Expired Manual Auto',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check',
      expiresAt: new Date(now + 10_000).toISOString(),
    });
    expiredManualId = expAuto.id;

    // M5: manual rejection on exhausted maxRuns MUST commit deactivation before throwing
    const maxAuto = api.create({
      name: 'MaxRuns Manual Auto',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check',
      maxRuns: 2,
    });
    maxedManualId = maxAuto.id;
    // Manually bump run_count to 2 while still enabled to simulate exhausted ceiling prior to manual runNow
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    db.prepare('UPDATE automations SET run_count = 2 WHERE id = ?').run(maxedManualId);
    db.close();

    now += 20_000;
    const changedBefore = changedEvents;
    await assert.rejects(
      () => api.runNow(expiredManualId),
      err => err instanceof ModuleError && err.code === 'automation_expired',
    );
    const expAfterImmediate = api.list().find(a => a.id === expiredManualId)!;
    assert.equal(expAfterImmediate.enabled, false);
    assert.equal(expAfterImmediate.disabledReason, 'expired');
    assert.ok(changedEvents > changedBefore);

    await assert.rejects(
      () => api.runNow(maxedManualId),
      err => err instanceof ModuleError && err.code === 'automation_max_runs_reached',
    );
    const maxAfterImmediate = api.list().find(a => a.id === maxedManualId)!;
    assert.equal(maxAfterImmediate.enabled, false);
    assert.equal(maxAfterImmediate.disabledReason, 'max_runs_reached');
  } finally {
    await host.close();
  }

  // Reopen and verify M5 persisted state survived restart
  host = await openHost();
  try {
    const api = ctx.use('automations');
    const expAfterReopen = api.list().find(a => a.id === expiredManualId)!;
    assert.equal(expAfterReopen.enabled, false);
    assert.equal(expAfterReopen.disabledReason, 'expired');

    const maxAfterReopen = api.list().find(a => a.id === maxedManualId)!;
    assert.equal(maxAfterReopen.enabled, false);
    assert.equal(maxAfterReopen.disabledReason, 'max_runs_reached');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M6 + M7: post-gate admission catches same-ms filter/until/time-gate changes, defers on gate-retry exhaustion, and commits auto-stop + audit atomically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-m6-m7-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;
  let agentCalls = 0;

  let gateHook: (() => Promise<void>) | null = null;
  let quietEnabled = false;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: quietEnabled, startMinute: 0, endMinute: 23 * 60 + 59 }),
        isIdle: async () => {
          if (gateHook) await gateHook();
          return true;
        },
        agentHandler: async () => {
          agentCalls += 1;
          return { summary: `ran-${agentCalls}` };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');

    // 1. M6: Same-millisecond trigger update (clock frozen!) excludes event during isIdle -> MUST NOT run!
    const sameMs = api.create({
      name: 'SameMs Trigger Change',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['same.*'] },
    });
    gateHook = async () => {
      // Clock `now` is completely unchanged (same ms!)
      api.update({
        id: sameMs.id,
        trigger: {
          kind: 'event',
          source: 'webhook',
          eventTypes: ['same.*'],
          filter: { rules: [{ field: 'payload.env', op: 'eq', value: 'prod' }] },
        },
      });
      gateHook = null;
    };
    const sameRes = await api.ingestEvent(
      { source: 'webhook', type: 'same.go', eventId: 'evt-same-ms', occurredAtMs: now, payload: { env: 'dev' } },
      { wait: true },
    );
    assert.equal(sameRes.runs.length, 0);
    assert.equal(agentCalls, 0);
    assert.ok(sameRes.decisions.find(d => d.automationId === sameMs.id)?.reason.startsWith('filter_mismatch'));

    // 2. M6: Newly configured matching `until.event` during isIdle -> disables and drops instead of running!
    const newUntil = api.create({
      name: 'New Until During Gate',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'until-mid', eventTypes: ['stop.*'] },
    });
    gateHook = async () => {
      api.update({
        id: newUntil.id,
        until: { kind: 'event', source: 'until-mid', eventTypes: ['stop.now'] },
      });
      gateHook = null;
    };
    const untilRes = await api.ingestEvent(
      { source: 'until-mid', type: 'stop.now', eventId: 'evt-until-mid', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    assert.equal(untilRes.runs.length, 0);
    assert.equal(untilRes.decisions[0]!.decision, 'dropped');
    assert.equal(untilRes.decisions[0]!.reason, 'until_event_matched: until-mid:stop.now');
    assert.equal(api.list().find(a => a.id === newUntil.id)!.enabled, false);

    // 3. M6: Quiet hours entered while awaiting async isIdle -> re-checked at commit time, skipped with quiet_hours!
    api.create({
      name: 'Time Gate Stale Check',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: true,
      idleOnly: true,
      trigger: { kind: 'event', source: 'time-gate', eventTypes: ['tg.*'] },
    });
    quietEnabled = false;
    gateHook = async () => {
      quietEnabled = true;
      gateHook = null;
    };
    const tgRes = await api.ingestEvent(
      { source: 'time-gate', type: 'tg.go', eventId: 'evt-tg-1', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    quietEnabled = false;
    assert.equal(tgRes.runs.length, 1);
    assert.equal(tgRes.runs[0]!.status, 'skipped');
    assert.equal(tgRes.runs[0]!.reason, 'quiet_hours');
    assert.equal(agentCalls, 0);

    // 4. M6: Gate config keeps mutating through final retry -> NEVER admits with stale gate; defers durably!
    const retryAuto = api.create({
      name: 'Retry Exhaustion Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'retry-src', eventTypes: ['r.*'] },
    });
    let flip = false;
    gateHook = async () => {
      flip = !flip;
      api.update({ id: retryAuto.id, respectQuietHours: flip });
    };
    const retryRes = await api.ingestEvent(
      { source: 'retry-src', type: 'r.go', eventId: 'evt-retry-exhaust', occurredAtMs: now, payload: {} },
      { wait: false },
    );
    gateHook = null;
    assert.equal(retryRes.runs.length, 0);
    assert.equal(retryRes.deferredCount, 1);
    assert.equal(agentCalls, 0);
    // Subsequent drainDue executes the deferred event cleanly once config stabilizes!
    await api.drainDue();
    await until(() => agentCalls === 1, 'deferred event after gate-retry exhaustion did not drain');

    // 5. M7: Atomicity check — if inserting the dropped audit decision fails, disable MUST roll back!
    const atomicAuto = api.create({
      name: 'Atomic Stop Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      expiresAt: new Date(now + 10_000).toISOString(),
      trigger: { kind: 'event', source: 'atomic-src', eventTypes: ['a.*'] },
    });
    now += 20_000;
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    db.exec(`
      CREATE TRIGGER fail_audit_insert BEFORE INSERT ON automation_event_decisions
      WHEN NEW.automation_id = '${atomicAuto.id}'
      BEGIN
        SELECT RAISE(ABORT, 'simulated_audit_crash');
      END;
    `);
    await assert.rejects(
      () =>
        api.ingestEvent(
          { source: 'atomic-src', type: 'a.go', eventId: 'evt-atomic-1', occurredAtMs: now, payload: {} },
          { wait: true },
        ),
      /simulated_audit_crash/,
    );
    // Routine MUST STILL BE ENABLED because disable and audit decision share one transaction!
    assert.equal(api.list().find(a => a.id === atomicAuto.id)!.enabled, true);
    assert.equal(api.eventDecisions({ automationId: atomicAuto.id }).length, 0);

    // Drop the trigger -> next delivery commits both disable AND audit decision atomically
    db.exec('DROP TRIGGER fail_audit_insert;');
    db.close();
    const okRes = await api.ingestEvent(
      { source: 'atomic-src', type: 'a.go', eventId: 'evt-atomic-1', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    assert.equal(okRes.decisions[0]!.reason, 'routine_expired');
    assert.equal(api.list().find(a => a.id === atomicAuto.id)!.enabled, false);
  } finally {
    gateHook = null;
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M9 + M11: webhook enforces strict 127.0.0.1 loopback binding and rejects >300-char event IDs consistently without silent collision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-m9-m11-'));
  const dummyCtx: EventSourceContext = {
    now: () => Date.now(),
    sink: { ingest: async () => ({ decisions: [], runs: [] }) },
    getCursor: () => null,
    setCursor: () => {},
  };

  // M9: reject localhost, ::1, and 0.0.0.0
  for (const badHost of ['localhost', '::1', '0.0.0.0']) {
    const src = new WebhookEventSource({
      config: { enabled: true, host: badHost, port: 0, routes: { r: {} } },
    });
    await assert.rejects(() => src.start(dummyCtx), /webhook_non_loopback_host_rejected/);
    assert.equal(src.address(), null);
  }

  // M9 + M11: 127.0.0.1 binds cleanly, rejects >300-char eventId with 400, accepts distinct 300-char IDs without collision
  let ctx!: ModuleContext;
  const receivedEventIds: string[] = [];
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        webhookConfig: {
          enabled: true,
          host: '127.0.0.1',
          port: 0,
          routes: { pub: { defaultEventType: 'm11.evt' } },
        },
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          if (event) receivedEventIds.push(event.eventId);
          return { summary: 'ok' };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    await until(() => api.webhookAddress() !== null, 'webhook did not start');
    const addr = api.webhookAddress()!;
    assert.equal(addr.host, '127.0.0.1');

    api.create({
      name: 'M11 Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['m11.*'] },
    });

    const overLongId = 'x'.repeat(EVENT_ID_MAX_CHARS + 20);
    const badRes = await fetch(`http://${addr.host}:${addr.port}/hooks/pub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wivyn-event-id': overLongId },
      body: JSON.stringify({ n: 1 }),
    });
    assert.equal(badRes.status, 400);
    const badJson = (await badRes.json()) as { error: string };
    assert.equal(badJson.error, 'event_id_too_long');

    // Direct ingestEvent / custom EventSource also rejects >300-char eventId consistently
    await assert.rejects(
      () =>
        api.ingestEvent({
          source: 'webhook',
          type: 'm11.evt',
          eventId: overLongId,
          occurredAtMs: Date.now(),
          payload: {},
        }),
      err => err instanceof ModuleError && err.code === 'invalid_event_id',
    );

    // Distinct 300-char IDs differing only at the last character must BOTH execute without colliding
    const prefix = 'p'.repeat(EVENT_ID_MAX_CHARS - 1);
    const idA = `${prefix}A`;
    const idB = `${prefix}B`;
    const rA = await fetch(`http://${addr.host}:${addr.port}/hooks/pub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wivyn-event-id': idA },
      body: JSON.stringify({ which: 'A' }),
    });
    const rB = await fetch(`http://${addr.host}:${addr.port}/hooks/pub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wivyn-event-id': idB },
      body: JSON.stringify({ which: 'B' }),
    });
    assert.equal(rA.status, 202);
    assert.equal(rB.status, 202);
    await until(
      () => receivedEventIds.includes(idA) && receivedEventIds.includes(idB),
      'distinct 300-char event IDs did not both execute',
    );
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M10: real serveChannel enforces UTF-8 reply byte budget for large multibyte fan-out and allows paginated retrieval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-m10-'));
  const bigMultibyte = '中'.repeat(64_000); // 192,000 UTF-8 bytes per run -> 100 runs = ~19.2 MB > 16 MB wire limit!
  assert.equal(Buffer.byteLength(bigMultibyte, 'utf8'), 192_000);

  let ctx!: ModuleContext;
  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        disableBuiltinWebhook: true,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => ({ summary: 'mb-ok', stdout: bigMultibyte }),
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map<string, (reply: Reply) => void>();
  let wireBuf = '';
  let maxObservedReplyBytes = 0;

  output.on('data', (chunk: Buffer | string) => {
    wireBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let nl = wireBuf.indexOf('\n');
    while (nl !== -1) {
      const line = wireBuf.slice(0, nl);
      wireBuf = wireBuf.slice(nl + 1);
      if (line.trim()) {
        const bytes = Buffer.byteLength(line, 'utf8');
        if (bytes > maxObservedReplyBytes) maxObservedReplyBytes = bytes;
        const msg = JSON.parse(line) as Reply & { module?: string };
        if ('ok' in msg && pending.has(msg.id)) {
          const resolve = pending.get(msg.id)!;
          pending.delete(msg.id);
          resolve(msg);
        }
      }
      nl = wireBuf.indexOf('\n');
    }
  });

  const channel = serveChannel(
    { input, output },
    call => host.call({ module: call.module, method: call.method, input: call.input }),
    () => host.close(),
  );

  const rpc = (method: string, payload: unknown): Promise<Reply> =>
    new Promise(resolve => {
      const id = randomUUID();
      pending.set(id, resolve);
      input.write(`${JSON.stringify({ id, module: 'automations', method, input: payload })}\n`);
    });

  try {
    const api = ctx.use('automations');
    const routineCount = 100;
    for (let i = 0; i < routineCount; i += 1) {
      api.create({
        name: `Multibyte-Fanout-${i}`,
        mode: 'agent',
        prompt: 'Produce large multibyte output',
        respectQuietHours: false,
        trigger: { kind: 'event', source: 'mb-src', eventTypes: ['mb.go'] },
      });
    }

    const ingestReply = await rpc('ingestEvent', {
      source: 'mb-src',
      type: 'mb.go',
      eventId: 'evt-mb-100',
      payload: {},
      wait: true,
    });
    assert.equal(ingestReply.ok, true, `expected ok:true over real channel, got ${JSON.stringify(ingestReply)}`);
    assert.ok(maxObservedReplyBytes <= WIRE_LIMITS.replyBytes, `wire reply exceeded limit: ${maxObservedReplyBytes}`);

    const val = ingestReply.value as {
      decisions: Array<{ id: string }>;
      runs: Array<{ id: string; stdout: string | null }>;
      totalDecisions: number;
      totalRuns: number;
      truncated: boolean;
    };
    assert.equal(val.totalDecisions, routineCount);
    assert.equal(val.totalRuns, routineCount);
    assert.equal(val.truncated, true);
    assert.ok(val.runs.length > 0 && val.runs.length < routineCount);
    assert.equal(val.decisions.length, routineCount);

    // Retrieve ALL 100 omitted runs over the real channel via eventId + offset pagination!
    const recoveredRunIds = new Set<string>();
    let offset = 0;
    while (recoveredRunIds.size < routineCount) {
      const pageReply = await rpc('runs', { eventSource: 'mb-src', eventId: 'evt-mb-100', limit: 25, offset });
      assert.equal(pageReply.ok, true);
      const page = pageReply.value as { runs: Array<{ id: string; stdout: string | null }> };
      assert.ok(page.runs.length > 0, `pagination stalled at offset ${offset}`);
      for (const r of page.runs) {
        recoveredRunIds.add(r.id);
        assert.equal(r.stdout?.length, 64_000);
      }
      offset += page.runs.length;
    }
    assert.equal(recoveredRunIds.size, routineCount);
  } finally {
    input.end();
    await channel.closed;
    await rm(root, { recursive: true, force: true });
  }
});
