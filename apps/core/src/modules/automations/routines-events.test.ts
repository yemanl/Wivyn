import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { automations as protocolContract, createClient, ModuleError } from '@wivyn/protocol';
import { DatabaseSync } from 'node:sqlite';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import { until } from '../../testing/core.js';
import {
  evaluateEventFilter,
  formatPayloadPreview,
  matchEventTypes,
  resolveEventField,
  validateEventFilter,
} from './filter.js';
import { automationsModule, type EventSource, type EventSourceContext, type RoutineEvent } from './index.js';
import { serializeBoundedEventJson } from './runner-helpers.js';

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

function makeEvent(overrides: Partial<RoutineEvent> = {}): RoutineEvent {
  return {
    source: 'webhook',
    type: 'pull_request.opened',
    eventId: 'evt-1',
    subject: 'Fix flaky build',
    occurredAtMs: Date.UTC(2026, 11, 25, 10, 0, 0),
    payload: {
      branch: 'main',
      priority: 3,
      draft: false,
      labels: ['urgent', 'Backend'],
      title: 'Release v2.1 hotfix',
      nested: { author: { login: 'Alice' } },
      secretToken: 'should-be-redacted',
    },
    metadata: {
      route: 'github',
      'x-github-event': 'pull_request',
    },
    ...overrides,
  };
}

test('filter operators, mode all/any, caseInsensitive, eventTypes wildcards, and prototype-key rejection', () => {
  const event = makeEvent();

  // Wildcard and exact eventTypes matching
  assert.equal(matchEventTypes(undefined, 'anything'), true);
  assert.equal(matchEventTypes(['pull_request.opened'], 'pull_request.opened'), true);
  assert.equal(matchEventTypes(['pull_request.opened'], 'pull_request.closed'), false);
  assert.equal(matchEventTypes(['pull_request.*'], 'pull_request.opened'), true);
  assert.equal(matchEventTypes(['pull_request.*'], 'pull_request.'), false);
  assert.equal(matchEventTypes(['pull_request.*'], 'issue.opened'), false);

  // Prototype pollution key rejection
  assert.equal(resolveEventField(event, 'payload.__proto__'), undefined);
  assert.equal(resolveEventField(event, 'payload.nested.constructor'), undefined);
  assert.equal(resolveEventField(event, 'payload.prototype.foo'), undefined);
  assert.throws(() =>
    validateEventFilter({ rules: [{ field: 'payload.__proto__.polluted', op: 'exists' }] }),
  );
  assert.throws(() =>
    validateEventFilter({ rules: [{ field: 'payload.constructor', op: 'exists' }] }),
  );
  assert.throws(() =>
    validateEventFilter({ rules: [{ field: 'payload.prototype', op: 'exists' }] }),
  );

  // Every operator (positive + negative)
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.branch', op: 'eq', value: 'main' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.branch', op: 'eq', value: 'MAIN', caseInsensitive: true }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.branch', op: 'neq', value: 'dev' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.branch', op: 'in', value: ['main', 'release'] }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.branch', op: 'not_in', value: ['dev', 'staging'] }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.title', op: 'contains', value: 'v2.1' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.labels', op: 'contains', value: 'backend', caseInsensitive: true }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.labels', op: 'not_contains', value: 'wontfix' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.title', op: 'starts_with', value: 'release', caseInsensitive: true }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.title', op: 'ends_with', value: 'hotfix' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.nested.author.login', op: 'exists' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.missing.field', op: 'not_exists' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.priority', op: 'gt', value: 2 }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.priority', op: 'gte', value: 3 }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.priority', op: 'lt', value: 4 }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'payload.priority', op: 'lte', value: 3 }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'metadata.route', op: 'eq', value: 'github' }] }).matched, true);
  assert.equal(evaluateEventFilter(event, { rules: [{ field: 'subject', op: 'contains', value: 'flaky' }] }).matched, true);

  // mode: 'all' short-circuits with mismatch detail; mode: 'any' succeeds if any rule matches
  const allFail = evaluateEventFilter(event, {
    mode: 'all',
    rules: [
      { field: 'payload.branch', op: 'eq', value: 'main' },
      { field: 'payload.priority', op: 'gt', value: 10 },
    ],
  });
  assert.equal(allFail.matched, false);
  assert.match(allFail.reason, /filter_mismatch: payload\.priority gt 10 \(got 3\)/);

  const anyPass = evaluateEventFilter(event, {
    mode: 'any',
    rules: [
      { field: 'payload.branch', op: 'eq', value: 'dev' },
      { field: 'payload.priority', op: 'gte', value: 3 },
    ],
  });
  assert.equal(anyPass.matched, true);
});

test('pre-run filtering, concurrent dedup, audit query, and gate skip without burning maxRuns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-filter-'));
  let now = localTime(2026, 11, 25, 14, 0);
  let quietEnabled = false;
  let agentCalls = 0;
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        getQuietHours: () => ({ enabled: quietEnabled, startMinute: 23 * 60, endMinute: 8 * 60 }),
        agentHandler: async ({ event }) => {
          agentCalls += 1;
          return { summary: `Handled ${event?.eventId}` };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  const client = createClient(protocolContract, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    const routine = await client.create({
      name: 'CI Failure Watcher',
      mode: 'agent',
      prompt: 'Inspect CI failure',
      respectQuietHours: true,
      maxRuns: 2,
      trigger: {
        kind: 'event',
        source: 'webhook',
        eventTypes: ['ci.*'],
        filter: {
          mode: 'all',
          rules: [{ field: 'payload.branch', op: 'eq', value: 'main' }],
        },
      },
    });
    assert.equal(routine.trigger?.kind, 'event');
    assert.equal(routine.nextRunAt, null);

    // 1. Dropped by eventTypes -> zero runs, zero LLM calls, audited
    const dropType = await client.ingestEvent({
      source: 'webhook',
      type: 'deploy.started',
      eventId: 'evt-type-drop',
      payload: { branch: 'main' },
      wait: true,
    });
    assert.equal(dropType.runs.length, 0);
    assert.equal(dropType.decisions.length, 1);
    assert.equal(dropType.decisions[0]!.decision, 'dropped');
    assert.match(dropType.decisions[0]!.reason, /event_type_mismatch/);
    assert.equal(agentCalls, 0);

    // 2. Dropped by filter -> zero runs, zero LLM calls, secret redacted in payloadPreview
    const dropFilter = await client.ingestEvent({
      source: 'webhook',
      type: 'ci.failed',
      eventId: 'evt-filter-drop',
      payload: { branch: 'feat/wip', apiKey: 'top-secret-123' },
      wait: true,
    });
    assert.equal(dropFilter.runs.length, 0);
    assert.equal(dropFilter.decisions[0]!.decision, 'dropped');
    assert.match(dropFilter.decisions[0]!.reason, /filter_mismatch: payload\.branch eq "main"/);
    assert.ok(dropFilter.decisions[0]!.payloadPreview?.includes('[REDACTED]'));
    assert.ok(!dropFilter.decisions[0]!.payloadPreview?.includes('top-secret-123'));
    assert.equal(agentCalls, 0);

    // 3. Concurrent duplicate deliveries of same (automationId, source, eventId) -> runs exactly once
    const [dupA, dupB] = await Promise.all([
      client.ingestEvent({
        source: 'webhook',
        type: 'ci.failed',
        eventId: 'evt-dup-1',
        payload: { branch: 'main' },
        wait: true,
      }),
      client.ingestEvent({
        source: 'webhook',
        type: 'ci.failed',
        eventId: 'evt-dup-1',
        payload: { branch: 'main' },
        wait: true,
      }),
    ]);
    const allDupDecisions = [...dupA.decisions, ...dupB.decisions];
    const allDupRuns = [...dupA.runs, ...dupB.runs];
    assert.equal(agentCalls, 1);
    assert.equal(allDupRuns.length, 1);
    assert.equal(allDupRuns[0]!.status, 'succeeded');
    assert.equal(allDupRuns[0]!.triggerKind, 'event');
    assert.equal(allDupRuns[0]!.eventId, 'evt-dup-1');
    assert.equal(allDupDecisions.filter(d => d.decision === 'allowed').length, 1);
    const dupDropped = allDupDecisions.find(d => d.decision === 'dropped');
    assert.ok(dupDropped);
    assert.equal(dupDropped.reason, 'duplicate_event');

    // 4. Allowed event during quiet hours -> skipped run linked to allowed decision, does NOT consume maxRuns
    quietEnabled = true;
    now = localTime(2026, 11, 25, 23, 30);
    const gated = await client.ingestEvent({
      source: 'webhook',
      type: 'ci.failed',
      eventId: 'evt-quiet-1',
      payload: { branch: 'main' },
      wait: true,
    });
    assert.equal(gated.decisions.length, 1);
    assert.equal(gated.decisions[0]!.decision, 'allowed');
    assert.equal(gated.runs.length, 1);
    assert.equal(gated.runs[0]!.status, 'skipped');
    assert.equal(gated.runs[0]!.reason, 'quiet_hours');
    assert.equal(gated.decisions[0]!.runId, gated.runs[0]!.id);
    assert.equal(agentCalls, 1);

    const afterSkip = (await client.list({})).automations.find(a => a.id === routine.id)!;
    assert.equal(afterSkip.runCount, 1);
    assert.equal(afterSkip.enabled, true);

    // 5. Query audit log & runs via protocol methods AND deferred agent tools
    const droppedQuery = await client.eventDecisions({ automationId: routine.id, decision: 'dropped' });
    assert.equal(droppedQuery.decisions.length, 3);
    const skippedRuns = await client.runs({ automationId: routine.id, status: 'skipped' });
    assert.equal(skippedRuns.runs.length, 1);

    const decisionsTool = ctx.tool('automation_event_decisions');
    const runsTool = ctx.tool('automation_runs');
    assert.ok(decisionsTool && runsTool);
    const toolRes = await decisionsTool.execute(
      { automationId: routine.id, source: 'webhook' },
      {} as never,
      BACKGROUND_CONTEXT,
    );
    assert.ok(toolRes.output?.[0]);
    const parsedTool = JSON.parse((toolRes.output[0] as { text: string }).text) as { decisions: unknown[] };
    assert.equal(parsedTool.decisions.length, 5);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('pluggable EventSource cursor persistence across restart and loopback WebhookEventSource ingress', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-sources-'));
  const home = join(root, 'home');
  const scriptsDir = join(home, 'scripts');
  await mkdir(scriptsDir, { recursive: true });

  // Script that inspects stdin event JSON + ROUTINE_EVENT_* env + secret stripping
  const scriptPath = join(scriptsDir, 'hook-echo.mjs');
  await writeFile(
    scriptPath,
    [
      '#!/usr/bin/env node',
      'import { readFileSync } from "node:fs";',
      'const stdin = readFileSync(0, "utf8");',
      'const parsed = JSON.parse(stdin);',
      'console.log(JSON.stringify({',
      '  source: process.env.ROUTINE_EVENT_SOURCE,',
      '  type: process.env.ROUTINE_EVENT_TYPE,',
      '  eventId: process.env.ROUTINE_EVENT_ID,',
      '  leakedKey: process.env.OPENAI_API_KEY ?? null,',
      '  leakedWivyn: process.env.WIVYN_SECRET ?? null,',
      '  metadata: parsed.metadata,',
      '  branch: parsed.payload.branch,',
      '}));',
    ].join('\n'),
    'utf8',
  );
  await chmod(scriptPath, 0o755);

  const secret = 'whsec_test_12345';
  await writeFile(
    join(home, 'webhooks.json'),
    JSON.stringify({
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      routes: {
        ci: { secret, defaultEventType: 'ci.event' },
      },
    }),
    'utf8',
  );

  // Custom EventSource that saves and reloads its cursor
  let savedCursorSeenOnStart: string | null = null;
  let sourceCtx!: EventSourceContext;
  const makeCustomSource = (): EventSource => ({
    id: 'custom-poller',
    label: 'Custom Poller',
    start(c) {
      sourceCtx = c;
      savedCursorSeenOnStart = c.getCursor('custom-poller');
    },
    stop() {},
  });

  const prevApiKey = process.env.OPENAI_API_KEY;
  const prevWivyn = process.env.WIVYN_SECRET;
  process.env.OPENAI_API_KEY = 'sk-should-not-leak';
  process.env.WIVYN_SECRET = 'wivyn-should-not-leak';

  // Custom EventSource contributed via Core ContributionPoints
  let contributedCtx: EventSourceContext | undefined;
  const contributedSource: EventSource = {
    id: 'contributed-source',
    label: 'Contributed Test Source',
    start(c) {
      contributedCtx = c;
    },
    stop() {},
  };

  let ctx!: ModuleContext;
  let host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      makeMockConversations(),
      automationsModule({ pollIntervalMs: 0, eventSources: [makeCustomSource()] }),
      defineModule(() => ({
        name: 'contrib-event-source-test',
        contributes: { 'automations.eventSource': contributedSource },
      })),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    await until(
      () => api.webhookAddress() !== null && sourceCtx !== undefined && contributedCtx !== undefined,
      'webhook/custom/contributed sources did not start',
    );
    assert.equal(savedCursorSeenOnStart, null);
    sourceCtx.setCursor('custom-poller', 'cursor-page-42');
    contributedCtx!.setCursor('contributed-source', 'c-1');
    assert.equal(api.getEventCursor('contributed-source'), 'c-1');

    // Event routine driven by custom EventSource
    const customRoutine = api.create({
      name: 'Custom Source Routine',
      mode: 'script_only',
      scriptPath: 'hook-echo.mjs',
      trigger: { kind: 'event', source: 'custom-poller', eventTypes: ['item.new'] },
    });
    const customRes = await sourceCtx.sink.ingest(
      {
        source: 'custom-poller',
        type: 'item.new',
        eventId: 'item-1',
        occurredAtMs: Date.now(),
        payload: { branch: 'custom-branch' },
      },
      { wait: true },
    );
    assert.equal(customRes.runs.length, 1);
    assert.equal(customRes.runs[0]!.automationId, customRoutine.id);
    assert.equal(customRes.runs[0]!.status, 'succeeded');

    // Event routine driven by loopback WebhookEventSource
    const hookRoutine = api.create({
      name: 'Webhook Script Routine',
      mode: 'script_only',
      scriptPath: 'hook-echo.mjs',
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['ci.*'] },
    });

    const addr = api.webhookAddress()!;
    const url = `http://${addr.host}:${addr.port}/hooks/ci`;
    const body = JSON.stringify({ branch: 'release-1' });
    const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

    // Missing signature -> 401
    const missingSig = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(missingSig.status, 401);

    // Malformed signature (non-hex / wrong length) -> 401
    for (const badHeader of ['not-a-signature', 'sha256=zzzz', 'sha256=deadbeef']) {
      const malformedSig = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Wivyn-Signature-256': badHeader,
        },
        body,
      });
      assert.equal(malformedSig.status, 401);
    }

    // Invalid signature (well-formed wrong digest) -> 401
    const badSig = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wivyn-Signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      body,
    });
    assert.equal(badSig.status, 401);

    // Alternate signature header (X-Hub-Signature-256) + fallback eventId stability (no eventId header)
    const fallbackBody = JSON.stringify({ branch: 'release-alt' });
    const altSig = `sha256=${createHmac('sha256', secret).update(fallbackBody).digest('hex')}`;
    const alt1 = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': altSig,
        'X-Wivyn-Event-Type': 'ci.alt',
      },
      body: fallbackBody,
    });
    assert.equal(alt1.status, 202);
    const alt1Json = (await alt1.json()) as { eventId: string; decisions: Array<{ decision: string }> };
    assert.match(alt1Json.eventId, /^sha256:[0-9a-f]{64}$/);
    assert.equal(alt1Json.decisions[0]!.decision, 'allowed');

    const alt2 = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': altSig,
        'X-Wivyn-Event-Type': 'ci.alt',
      },
      body: fallbackBody,
    });
    assert.equal(alt2.status, 202);
    const alt2Json = (await alt2.json()) as {
      eventId: string;
      decisions: Array<{ decision: string; reason: string }>;
    };
    assert.equal(alt2Json.eventId, alt1Json.eventId, 'fallback eventId must be stable for identical deliveries');
    assert.equal(alt2Json.decisions[0]!.decision, 'dropped');
    assert.equal(alt2Json.decisions[0]!.reason, 'duplicate_event');

    await until(() => {
      const runs = api.runs({ automationId: hookRoutine.id });
      return runs.length === 1 && runs[0]!.status === 'succeeded';
    }, 'alt signature webhook run did not finish');

    // Oversized body (> 64 KiB) -> 413
    const huge = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(huge.status, 413);

    // Valid signed webhook -> 202 + runs script_only with stdin JSON, stripped secret headers, stripped secret env
    const ok = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Wivyn-Signature-256': sig,
        'X-Wivyn-Event-Type': 'ci.failed',
        'X-Wivyn-Event-Id': 'wh-evt-99',
        Authorization: 'Bearer super-secret',
        Cookie: 'session=abc',
        'X-Custom-Token': 'tok-123',
        'X-Trace-Id': 'trace-ok',
      },
      body,
    });
    assert.equal(ok.status, 202);
    const okJson = (await ok.json()) as { accepted: boolean; decisions: Array<{ decision: string }> };
    assert.equal(okJson.accepted, true);
    assert.equal(okJson.decisions[0]!.decision, 'allowed');

    await until(() => {
      const runs = api.runs({ automationId: hookRoutine.id });
      return runs.length === 2 && runs.every(r => r.status === 'succeeded');
    }, 'webhook script_only run did not finish');

    const hookRun = api.runs({ automationId: hookRoutine.id }).find(r => r.eventId === 'wh-evt-99')!;
    const scriptOut = JSON.parse(hookRun.stdout!) as {
      source: string;
      type: string;
      eventId: string;
      leakedKey: string | null;
      leakedWivyn: string | null;
      metadata: Record<string, string>;
      branch: string;
    };
    assert.equal(scriptOut.source, 'webhook');
    assert.equal(scriptOut.type, 'ci.failed');
    assert.equal(scriptOut.eventId, 'wh-evt-99');
    assert.equal(scriptOut.leakedKey, null);
    assert.equal(scriptOut.leakedWivyn, null);
    assert.equal(scriptOut.branch, 'release-1');
    assert.equal(scriptOut.metadata['x-trace-id'], 'trace-ok');
    assert.equal(scriptOut.metadata.authorization, undefined);
    assert.equal(scriptOut.metadata.cookie, undefined);
    assert.equal(scriptOut.metadata['x-wivyn-signature-256'], undefined);
    assert.equal(scriptOut.metadata['x-custom-token'], undefined);

    // Restart Core and verify custom EventSource cursor persisted across restart
    await host.close();
    savedCursorSeenOnStart = null;
    host = await openRuntime({
      home,
      dataDirectory: join(root, 'data'),
      modules: [
        makeMockConversations(),
        automationsModule({ pollIntervalMs: 0, eventSources: [makeCustomSource()] }),
        defineModule(c => ({ name: 'probe2', start: () => void (ctx = c) })),
      ],
    });
    await until(() => savedCursorSeenOnStart === 'cursor-page-42', 'cursor was not restored after restart');
  } finally {
    await host.close();
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevApiKey;
    if (prevWivyn === undefined) delete process.env.WIVYN_SECRET;
    else process.env.WIVYN_SECRET = prevWivyn;
    await rm(root, { recursive: true, force: true });
  }
});

test('bounded routines enforce expiresAt, maxRuns, until (event + first_success), and re-enable resets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-bounds-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let silentNext = true;
  let scheduledTicks = 0;
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ automation }) => {
          if (automation.name === 'Until Event Scheduled') scheduledTicks += 1;
          if (automation.name === 'Until First Success' && silentNext) {
            return { silent: true, silentReason: 'nothing_yet' };
          }
          return { summary: `Done ${automation.name}` };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');

    // 1. Creating with past expiresAt is rejected
    assert.throws(
      () =>
        api.create({
          name: 'Past Expiry',
          mode: 'agent',
          scheduleKind: 'interval',
          intervalMinutes: 10,
          prompt: 'Check',
          expiresAt: new Date(now - 1_000).toISOString(),
        }),
      /automation_already_expired/,
    );

    // 2. expiresAt disables both scheduled and event-triggered routines once now >= expiresAt
    const expSched = api.create({
      name: 'Expiring Scheduled',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 30,
      prompt: 'Check',
      respectQuietHours: false,
      expiresAt: new Date(now + 60 * 60_000).toISOString(),
    });
    const expEvent = api.create({
      name: 'Expiring Event',
      mode: 'agent',
      prompt: 'Check event',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['ping'] },
      expiresAt: new Date(now + 60 * 60_000).toISOString(),
    });

    // 3. maxRuns disables after N executed runs, and re-enabling resets runCount
    const capped = api.create({
      name: 'Capped Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 15,
      prompt: 'Check cap',
      respectQuietHours: false,
      maxRuns: 2,
    });
    await api.runNow(capped.id);
    assert.equal(api.list().find(a => a.id === capped.id)!.enabled, true);
    assert.equal(api.list().find(a => a.id === capped.id)!.runCount, 1);

    await api.runNow(capped.id);
    const afterCap = api.list().find(a => a.id === capped.id)!;
    assert.equal(afterCap.enabled, false);
    assert.equal(afterCap.runCount, 2);
    assert.equal(afterCap.disabledReason, 'max_runs_reached');
    assert.ok(afterCap.disabledAt);

    // Attempting manual runNow before re-enabling is rejected by maxRuns stop condition
    await assert.rejects(
      () => api.runNow(capped.id),
      (err: unknown) => err instanceof ModuleError && err.code === 'automation_max_runs_reached',
    );
    assert.equal(api.runs({ automationId: capped.id }).length, 2);

    // Re-enabling clears disabledAt/disabledReason and resets runCount
    const reenabled = api.update({ id: capped.id, enabled: true });
    assert.equal(reenabled.enabled, true);
    assert.equal(reenabled.runCount, 0);
    assert.equal(reenabled.disabledAt, null);
    assert.equal(reenabled.disabledReason, null);

    // Manually disabled routine (without hitting automatic stop conditions) remains manually runnable
    const manuallyDisabled = api.create({
      name: 'Manually Disabled Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 15,
      prompt: 'Manual check',
      respectQuietHours: false,
    });
    api.update({ id: manuallyDisabled.id, enabled: false });
    const manualRun = await api.runNow(manuallyDisabled.id);
    assert.equal(manualRun.status, 'succeeded');

    // 4. until: { kind: 'first_success' } keeps running on silent and disables after first succeeded
    const untilSuccess = api.create({
      name: 'Until First Success',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 15,
      prompt: 'Wait for release',
      respectQuietHours: false,
      until: { kind: 'first_success' },
    });
    const silentRun = await api.runNow(untilSuccess.id);
    assert.equal(silentRun.status, 'silent');
    assert.equal(api.list().find(a => a.id === untilSuccess.id)!.enabled, true);

    silentNext = false;
    const okRun = await api.runNow(untilSuccess.id);
    assert.equal(okRun.status, 'succeeded');
    const afterSuccess = api.list().find(a => a.id === untilSuccess.id)!;
    assert.equal(afterSuccess.enabled, false);
    assert.equal(afterSuccess.disabledReason, 'until_first_success');
    await assert.rejects(
      () => api.runNow(untilSuccess.id),
      (err: unknown) => err instanceof ModuleError && err.code === 'automation_stopped_by_until',
    );

    // 5. until: { kind: 'event', ... } disables a scheduled routine when stop event arrives
    const untilEvent = api.create({
      name: 'Until Event Scheduled',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      prompt: 'Poll PR until merged',
      respectQuietHours: false,
      until: {
        kind: 'event',
        source: 'github',
        eventTypes: ['pull_request.closed'],
        filter: { rules: [{ field: 'payload.merged', op: 'eq', value: true }] },
      },
    });
    // Non-matching event (merged: false) must NOT disable it
    await api.ingestEvent(
      {
        source: 'github',
        type: 'pull_request.closed',
        eventId: 'pr-close-1',
        occurredAtMs: now,
        payload: { merged: false },
      },
      { wait: true },
    );
    assert.equal(api.list().find(a => a.id === untilEvent.id)!.enabled, true);

    // Matching stop event disables scheduled routine and writes audit row
    const stopRes = await api.ingestEvent(
      {
        source: 'github',
        type: 'pull_request.closed',
        eventId: 'pr-merge-1',
        occurredAtMs: now,
        payload: { merged: true },
      },
      { wait: true },
    );
    assert.equal(stopRes.decisions.length, 1);
    assert.equal(stopRes.decisions[0]!.decision, 'dropped');
    assert.equal(stopRes.decisions[0]!.reason, 'until_event_matched: github:pull_request.closed');
    const afterUntil = api.list().find(a => a.id === untilEvent.id)!;
    assert.equal(afterUntil.enabled, false);
    assert.equal(afterUntil.nextRunAt, null);
    assert.equal(afterUntil.disabledReason, 'until_event_matched: github:pull_request.closed');
    await assert.rejects(
      () => api.runNow(untilEvent.id),
      (err: unknown) => err instanceof ModuleError && err.code === 'automation_stopped_by_until',
    );

    // Advance past both nextRunAt and expiresAt -> untilEvent never ticks; expSched & expEvent both disable as expired
    now = localTime(2026, 11, 25, 11, 30);
    await api.drainDue();
    assert.equal(scheduledTicks, 0);

    const expSchedAfter = api.list().find(a => a.id === expSched.id)!;
    const expEventAfter = api.list().find(a => a.id === expEvent.id)!;
    assert.equal(expSchedAfter.enabled, false);
    assert.equal(expSchedAfter.disabledReason, 'expired');
    assert.equal(expEventAfter.enabled, false);
    assert.equal(expEventAfter.disabledReason, 'expired');
    await assert.rejects(
      () => api.runNow(expSched.id),
      (err: unknown) => err instanceof ModuleError && err.code === 'automation_expired',
    );
    await assert.rejects(
      () => api.runNow(expEvent.id),
      (err: unknown) => err instanceof ModuleError && err.code === 'automation_expired',
    );
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent runs on same routine serialize so maxRuns and until.first_success are never exceeded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-concurrent-'));
  const now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;
  let startedCount = 0;
  let releaseFirst!: () => void;
  let notifyFirstStarted!: () => void;
  const firstStarted = new Promise<void>(r => {
    notifyFirstStarted = r;
  });
  const firstGate = new Promise<void>(r => {
    releaseFirst = r;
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
        agentHandler: async ({ automation }) => {
          startedCount += 1;
          if (automation.name === 'MaxRuns 1' && startedCount === 1) {
            notifyFirstStarted();
            await firstGate;
          }
          if (automation.name === 'UntilFirstSuccess') {
            await new Promise(r => setTimeout(r, 40));
          }
          return { summary: `ok-${startedCount}` };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');
    const max1 = api.create({
      name: 'MaxRuns 1',
      mode: 'agent',
      prompt: 'Run once',
      respectQuietHours: false,
      maxRuns: 1,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['job.*'] },
    });

    // Distinct eventIds + manual runNow concurrently while first handler is blocked
    const p1 = api.ingestEvent(
      { source: 'webhook', type: 'job.go', eventId: 'conc-1', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await firstStarted;
    const p2 = api.ingestEvent(
      { source: 'webhook', type: 'job.go', eventId: 'conc-2', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    const pManual = api.runNow(max1.id).then(
      () => 'ok',
      err => (err instanceof ModuleError ? err.code : 'other'),
    );
    releaseFirst();
    const [r1, r2, manualCode] = await Promise.all([p1, p2, pManual]);

    assert.equal(r1.runs.length + r2.runs.length, 1);
    assert.equal(startedCount, 1);
    assert.equal(manualCode, 'automation_max_runs_reached');
    const max1After = api.list().find(a => a.id === max1.id)!;
    assert.equal(max1After.enabled, false);
    assert.equal(max1After.runCount, 1);
    assert.equal(max1After.disabledReason, 'max_runs_reached');

    // Concurrent distinct events against until.first_success -> executes exactly once
    startedCount = 0;
    const until1 = api.create({
      name: 'UntilFirstSuccess',
      mode: 'agent',
      prompt: 'Wait for first success',
      respectQuietHours: false,
      until: { kind: 'first_success' },
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['alert.*'] },
    });
    const [u1, u2] = await Promise.all([
      api.ingestEvent(
        { source: 'webhook', type: 'alert.fire', eventId: 'uf-1', occurredAtMs: now, payload: {} },
        { wait: true },
      ),
      api.ingestEvent(
        { source: 'webhook', type: 'alert.fire', eventId: 'uf-2', occurredAtMs: now, payload: {} },
        { wait: true },
      ),
    ]);
    assert.equal(u1.runs.length + u2.runs.length, 1);
    assert.equal(startedCount, 1);
    const untilAfter = api.list().find(a => a.id === until1.id)!;
    assert.equal(untilAfter.enabled, false);
    assert.equal(untilAfter.disabledReason, 'until_first_success');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('gate exception does not permanently deduplicate event; blocked-gate expiry/disable and expired until+trigger audit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-gate-tx-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let ctx!: ModuleContext;
  let agentCalls = 0;
  let gateMode: 'ok' | 'throw' | 'block' = 'ok';
  let notifyGateEntered!: () => void;
  let releaseGate!: () => void;
  const resetGateBlocker = () => {
    const entered = new Promise<void>(r => {
      notifyGateEntered = r;
    });
    const gate = new Promise<void>(r => {
      releaseGate = r;
    });
    return { entered, gate };
  };
  let blocker = resetGateBlocker();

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
          if (gateMode === 'throw') throw new Error('simulated_gate_failure');
          if (gateMode === 'block') {
            notifyGateEntered();
            await blocker.gate;
          }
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

    // 1. Finding 3: gate error leaves zero orphan allowed rows; redelivery executes cleanly
    const rThrow = api.create({
      name: 'Gate Throw Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['tx.*'] },
    });
    gateMode = 'throw';
    await assert.rejects(
      () =>
        api.ingestEvent(
          { source: 'webhook', type: 'tx.one', eventId: 'evt-retry-after-throw', occurredAtMs: now, payload: {} },
          { wait: true },
        ),
      /simulated_gate_failure/,
    );
    assert.equal(api.eventDecisions({ automationId: rThrow.id }).length, 0);
    assert.equal(api.runs({ automationId: rThrow.id }).length, 0);

    gateMode = 'ok';
    const retryRes = await api.ingestEvent(
      { source: 'webhook', type: 'tx.one', eventId: 'evt-retry-after-throw', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    assert.equal(retryRes.decisions.length, 1);
    assert.equal(retryRes.decisions[0]!.decision, 'allowed');
    assert.equal(retryRes.runs.length, 1);
    assert.equal(retryRes.runs[0]!.status, 'succeeded');
    assert.equal(retryRes.decisions[0]!.runId, retryRes.runs[0]!.id);

    // 2. Finding 11: routine expires while gate is blocked -> does NOT run, disables as expired
    const rExpire = api.create({
      name: 'Expire During Gate',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      expiresAt: new Date(now + 60_000).toISOString(),
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['exp.*'] },
    });
    blocker = resetGateBlocker();
    gateMode = 'block';
    const expPromise = api.ingestEvent(
      { source: 'webhook', type: 'exp.now', eventId: 'evt-exp-gate', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await blocker.entered;
    now += 120_000; // expires while gate is blocked
    releaseGate();
    const expRes = await expPromise;
    assert.equal(expRes.runs.length, 0);
    const expDecision = expRes.decisions.find(d => d.automationId === rExpire.id);
    assert.ok(expDecision, 'expected dropped decision for expired routine');
    assert.equal(expDecision.decision, 'dropped');
    assert.equal(expDecision.reason, 'routine_expired');
    const throwMismatch = expRes.decisions.find(d => d.automationId === rThrow.id);
    assert.equal(throwMismatch?.reason, 'event_type_mismatch: exp.now');
    assert.equal(api.list().find(a => a.id === rExpire.id)!.disabledReason, 'expired');

    // 3. Finding 11: routine disabled while gate is blocked -> does NOT run or overwrite state
    const rDisable = api.create({
      name: 'Disable During Gate',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['dis.*'] },
    });
    blocker = resetGateBlocker();
    gateMode = 'block';
    const disPromise = api.ingestEvent(
      { source: 'webhook', type: 'dis.now', eventId: 'evt-dis-gate', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    await blocker.entered;
    api.update({ id: rDisable.id, enabled: false });
    releaseGate();
    const disRes = await disPromise;
    assert.equal(disRes.runs.length, 0);
    assert.equal(api.list().find(a => a.id === rDisable.id)!.enabled, false);
    assert.equal(api.list().find(a => a.id === rDisable.id)!.disabledReason, 'manual');

    // 4. Finding 17: expired routine with event trigger AND event until on same source records exactly one routine_expired audit row
    gateMode = 'ok';
    const bothSameSource = api.create({
      name: 'Event Trigger + Until Same Source',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      expiresAt: new Date(now + 10_000).toISOString(),
      trigger: { kind: 'event', source: 'same-src', eventTypes: ['work.*'] },
      until: { kind: 'event', source: 'same-src', eventTypes: ['stop.*'] },
    });
    now += 20_000;
    const expiredAuditRes = await api.ingestEvent(
      { source: 'same-src', type: 'work.item', eventId: 'evt-same-exp', occurredAtMs: now, payload: {} },
      { wait: true },
    );
    assert.equal(expiredAuditRes.runs.length, 0);
    assert.equal(expiredAuditRes.decisions.length, 1);
    assert.equal(expiredAuditRes.decisions[0]!.automationId, bothSameSource.id);
    assert.equal(expiredAuditRes.decisions[0]!.decision, 'dropped');
    assert.equal(expiredAuditRes.decisions[0]!.reason, 'routine_expired');
    assert.equal(api.eventDecisions({ automationId: bothSameSource.id }).length, 1);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('secret redaction covers hyphenated keys, nested objects, filter mismatches, and webhook responses; route header cannot spoof metadata.route', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-sec-route-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, 'webhooks.json'),
    JSON.stringify({
      enabled: true,
      host: '127.0.0.1',
      port: 0,
      routes: {
        public: { defaultEventType: 'hook.event' },
        admin: { secret: 'admin-route-secret', defaultEventType: 'hook.event' },
      },
    }),
    'utf8',
  );

  let ctx!: ModuleContext;
  const seenRoutes: string[] = [];
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      makeMockConversations(),
      automationsModule({
        pollIntervalMs: 0,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ event }) => {
          seenRoutes.push(event?.metadata?.route ?? '');
          return { summary: 'ok' };
        },
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  try {
    const api = ctx.use('automations');

    // Unit checks for Finding 9 + Round-2 H4: hyphenated, camelCase, and nested secrets in preview and mismatch reason
    const preview = formatPayloadPreview({
      'api-key': 'RAW_HYPHEN_KEY',
      sessionCookie: 'RAW_SESSION_COOKIE',
      authorizationHeader: 'RAW_AUTH_HEADER',
      httpAuthorization: 'RAW_HTTP_AUTH',
      nested: {
        'x-api-key': 'RAW_NESTED_KEY',
        client_secret: 'RAW_CLIENT_SECRET',
        sessionCookie: 'RAW_NESTED_COOKIE',
        ok: 'visible',
      },
    });
    assert.ok(
      preview &&
        !preview.includes('RAW_HYPHEN_KEY') &&
        !preview.includes('RAW_SESSION_COOKIE') &&
        !preview.includes('RAW_AUTH_HEADER') &&
        !preview.includes('RAW_HTTP_AUTH') &&
        !preview.includes('RAW_NESTED_KEY') &&
        !preview.includes('RAW_CLIENT_SECRET') &&
        !preview.includes('RAW_NESTED_COOKIE'),
    );
    assert.ok(preview.includes('[REDACTED]') && preview.includes('visible'));

    const mismatch = evaluateEventFilter(
      makeEvent({
        payload: {
          token: 'ACTUAL_SECRET_TOKEN',
          'api-key': 'ACTUAL_HYPHEN_SECRET',
          sessionCookie: 'ACTUAL_SESSION_COOKIE',
          authorizationHeader: 'ACTUAL_AUTH_HEADER',
          httpAuthorization: 'ACTUAL_HTTP_AUTH',
          auth: { 'private-key': 'ACTUAL_NESTED_SECRET', sessionCookie: 'ACTUAL_NESTED_COOKIE' },
        },
      }),
      {
        mode: 'any',
        rules: [
          { field: 'payload.token', op: 'eq', value: 'EXPECTED_SECRET_TOKEN' },
          { field: 'payload.api-key', op: 'eq', value: 'EXPECTED_HYPHEN_SECRET' },
          { field: 'payload.sessionCookie', op: 'eq', value: 'EXPECTED_SESSION_COOKIE' },
          { field: 'payload.authorizationHeader', op: 'eq', value: 'EXPECTED_AUTH_HEADER' },
          { field: 'payload.httpAuthorization', op: 'eq', value: 'EXPECTED_HTTP_AUTH' },
          { field: 'payload.auth', op: 'eq', value: 'not-an-object' },
        ],
      },
    );
    assert.equal(mismatch.matched, false);
    for (const raw of [
      'ACTUAL_SECRET_TOKEN',
      'EXPECTED_SECRET_TOKEN',
      'ACTUAL_HYPHEN_SECRET',
      'EXPECTED_HYPHEN_SECRET',
      'ACTUAL_SESSION_COOKIE',
      'EXPECTED_SESSION_COOKIE',
      'ACTUAL_AUTH_HEADER',
      'EXPECTED_AUTH_HEADER',
      'ACTUAL_HTTP_AUTH',
      'EXPECTED_HTTP_AUTH',
      'ACTUAL_NESTED_SECRET',
      'ACTUAL_NESTED_COOKIE',
    ]) {
      assert.ok(!mismatch.reason.includes(raw), `mismatch reason leaked secret ${raw}: ${mismatch.reason}`);
    }

    // Webhook end-to-end check for Finding 9 + Finding 14 + Round-2 H4
    const secretFilterRoutine = api.create({
      name: 'Secret Filter Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      trigger: {
        kind: 'event',
        source: 'webhook',
        filter: {
          mode: 'any',
          rules: [
            { field: 'payload.token', op: 'eq', value: 'EXPECTED_WEBHOOK_SECRET' },
            { field: 'payload.sessionCookie', op: 'eq', value: 'EXPECTED_WEBHOOK_COOKIE' },
            { field: 'payload.authorizationHeader', op: 'eq', value: 'EXPECTED_WEBHOOK_AUTH_HDR' },
            { field: 'payload.httpAuthorization', op: 'eq', value: 'EXPECTED_WEBHOOK_HTTP_AUTH' },
          ],
        },
      },
    });
    const adminRouteRoutine = api.create({
      name: 'Admin Route Only',
      mode: 'agent',
      prompt: 'Admin task',
      respectQuietHours: false,
      trigger: {
        kind: 'event',
        source: 'webhook',
        filter: {
          rules: [{ field: 'metadata.route', op: 'eq', value: 'admin' }],
        },
      },
    });
    const publicRouteRoutine = api.create({
      name: 'Public Route Only',
      mode: 'agent',
      prompt: 'Public task',
      respectQuietHours: false,
      trigger: {
        kind: 'event',
        source: 'webhook',
        filter: {
          rules: [{ field: 'metadata.route', op: 'eq', value: 'public' }],
        },
      },
    });

    await until(() => api.webhookAddress() !== null, 'webhook server did not bind');
    const addr = api.webhookAddress()!;
    const res = await fetch(`http://${addr.host}:${addr.port}/hooks/public`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Route: 'admin', // Spoof attempt (Finding 14)
        'X-API-Key': 'HEADER_HYPHEN_SECRET',
      },
      body: JSON.stringify({
        token: 'ACTUAL_WEBHOOK_SECRET',
        'api-key': 'BODY_HYPHEN_SECRET',
        sessionCookie: 'ACTUAL_WEBHOOK_COOKIE',
        authorizationHeader: 'ACTUAL_WEBHOOK_AUTH_HDR',
        httpAuthorization: 'ACTUAL_WEBHOOK_HTTP_AUTH',
      }),
    });
    assert.equal(res.status, 202);
    const rawRespText = await res.text();
    const webhookSecrets = [
      'EXPECTED_WEBHOOK_SECRET',
      'ACTUAL_WEBHOOK_SECRET',
      'EXPECTED_WEBHOOK_COOKIE',
      'ACTUAL_WEBHOOK_COOKIE',
      'EXPECTED_WEBHOOK_AUTH_HDR',
      'ACTUAL_WEBHOOK_AUTH_HDR',
      'EXPECTED_WEBHOOK_HTTP_AUTH',
      'ACTUAL_WEBHOOK_HTTP_AUTH',
      'BODY_HYPHEN_SECRET',
      'HEADER_HYPHEN_SECRET',
    ];
    for (const secret of webhookSecrets) {
      assert.ok(!rawRespText.includes(secret), `webhook response leaked ${secret}`);
    }

    // Audit API also must not leak any secret
    const decisions = api.eventDecisions({ automationId: secretFilterRoutine.id });
    assert.equal(decisions.length, 1);
    const serializedAudit = JSON.stringify(decisions[0]);
    for (const secret of webhookSecrets) {
      assert.ok(!serializedAudit.includes(secret), `audit decision leaked ${secret}`);
    }

    // Route spoofing failed: admin routine dropped, public routine ran with metadata.route === 'public'
    await until(() => seenRoutes.length === 1, 'public route routine did not run');
    assert.deepEqual(seenRoutes, ['public']);
    assert.equal(api.runs({ automationId: adminRouteRoutine.id }).length, 0);
    assert.equal(api.runs({ automationId: publicRouteRoutine.id }).length, 1);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('serializeBoundedEventJson always returns valid JSON within UTF-8 byte ceiling for multibyte, escaped, and large metadata', () => {
  const cases: Array<{ name: string; event: RoutineEvent; maxBytes: number }> = [
    {
      name: 'multibyte CJK + emoji payload at 16 KiB',
      event: makeEvent({ payload: { text: '你好世界🚀🔥'.repeat(5_000) } }),
      maxBytes: 16 * 1024,
    },
    {
      name: 'multibyte payload at 64 KiB',
      event: makeEvent({ payload: { text: '中文测试🎯'.repeat(20_000) } }),
      maxBytes: 64 * 1024,
    },
    {
      name: 'heavy JSON escapes (quotes, backslashes, newlines, control chars)',
      event: makeEvent({
        subject: '"quoted\\path\n\u0000"'.repeat(100),
        payload: { blob: '"\n\t\\\u0001\u001f'.repeat(2_000) },
      }),
      maxBytes: 1_024,
    },
    {
      name: 'huge metadata + huge eventId + tiny ceiling',
      event: makeEvent({
        eventId: 'evt-🚀-'.repeat(200),
        metadata: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`h-${i}`, '值'.repeat(200)])),
        payload: { big: 'x'.repeat(10_000) },
      }),
      maxBytes: 512,
    },
  ];

  for (const tc of cases) {
    const out = serializeBoundedEventJson(tc.event, tc.maxBytes);
    const bytes = Buffer.byteLength(out, 'utf8');
    assert.ok(bytes <= tc.maxBytes, `${tc.name}: ${bytes} > ${tc.maxBytes}`);
    const parsed = JSON.parse(out) as Record<string, unknown>;
    assert.equal(typeof parsed, 'object');
    assert.ok(parsed !== null);
  }
});

test('fan-out > 200 routines succeeds over protocol with bounded response, and clearExpiresAt/clearMaxRuns/clearUntil clear bounds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-fanout-clear-'));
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
        agentHandler: async () => ({ silent: true, silentReason: 'ok' }),
      }),
      defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
    ],
  });

  const client = createClient(protocolContract, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    // 1. Finding 16: omitted vs set vs clearExpiresAt / clearMaxRuns / clearUntil
    const bounded = await client.create({
      name: 'Bounded Clearable',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check',
      expiresAt: new Date(now + 3600_000).toISOString(),
      maxRuns: 5,
      until: { kind: 'first_success' },
    });
    assert.ok(bounded.expiresAt);
    assert.equal(bounded.maxRuns, 5);
    assert.deepEqual(bounded.until, { kind: 'first_success' });

    // Omitting fields retains existing bounds
    const retained = await client.update({ id: bounded.id, description: 'still bounded' });
    assert.equal(retained.expiresAt, bounded.expiresAt);
    assert.equal(retained.maxRuns, 5);
    assert.deepEqual(retained.until, { kind: 'first_success' });

    // Clearing via Swift-compatible clear flags clears all three to null
    const cleared = await client.update({
      id: bounded.id,
      clearExpiresAt: true,
      clearMaxRuns: true,
      clearUntil: true,
    });
    assert.equal(cleared.expiresAt, null);
    assert.equal(cleared.maxRuns, null);
    assert.equal(cleared.until, null);

    // Conflicting clear + non-null set is rejected
    await assert.rejects(
      () =>
        client.update({
          id: bounded.id,
          maxRuns: 3,
          clearMaxRuns: true,
        }),
      /invalid_update/,
    );

    // 2. Finding 15: > 200 matching event routines do NOT return invalid_output
    for (let i = 0; i < 205; i += 1) {
      await client.create({
        name: `Fanout-${i}`,
        mode: 'agent',
        prompt: 'Check fanout',
        respectQuietHours: false,
        trigger: { kind: 'event', source: 'fanout-src', eventTypes: ['ping'] },
      });
    }
    const fanoutRes = await client.ingestEvent({
      source: 'fanout-src',
      type: 'ping',
      eventId: 'evt-fanout-205',
      payload: {},
      wait: true,
    });
    assert.equal(fanoutRes.decisions.length, 200);
    assert.equal(fanoutRes.runs.length, 200);
    assert.equal(fanoutRes.totalDecisions, 205);
    assert.equal(fanoutRes.totalRuns, 205);
    assert.equal(fanoutRes.truncated, true);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('reconciliation isolates per-row lookup errors, keeps sources & scheduling active, and retries uncertain rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-reconcile-iso-'));
  let now = localTime(2026, 11, 25, 10, 0);
  let throwBadStatus = true;
  let sourceStarted = false;
  let healthyRan = 0;
  let ctx!: ModuleContext;

  // Seed DB with two running rows before startup
  let host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      makeMockConversations(),
      automationsModule({ pollIntervalMs: 0, disableBuiltinWebhook: true }),
      defineModule(c => ({ name: 'probe1', start: () => void (ctx = c) })),
    ],
  });
  const badAuto = ctx.use('automations').create({
    name: 'Bad Lookup Routine',
    mode: 'agent',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    prompt: 'Check',
    respectQuietHours: false,
  });
  ctx.use('automations').create({
    name: 'Healthy Scheduled Routine',
    mode: 'agent',
    scheduleKind: 'interval',
    intervalMinutes: 5,
    prompt: 'Check',
    respectQuietHours: false,
  });
  await host.close();

  const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
  db.prepare(
    `INSERT INTO automation_runs (id, automation_id, status, conversation_id, started_at, request_id, mode)
     VALUES ('run-bad-lookup', ?, 'running', 'conv-bad', ?, 'req-bad', 'agent')`,
  ).run(badAuto.id, now - 10_000);
  db.close();

  now += 10 * 60_000; // make healthyAuto due

  const mockConv = defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'root-conv',
      inputState: async () => ({ root: true }),
      list: async () => [],
      isWorking: () => false,
      onWorking: () => () => {},
      recovered: () => Promise.resolve(),
      submission: async (_convId: string, reqId: string) => ({
        status: async () => {
          if (reqId === 'req-bad' && throwBadStatus) {
            throw new Error('transient_status_boom');
          }
          return { status: 'done' as const };
        },
        wait: async () => ({ status: 'done' as const }),
      }),
      requestResult: async (_convId: string, reqId: string) => ({
        requestId: reqId,
        status: 'answered' as const,
        reply: 'RECOVERED_AFTER_RETRY',
        finalAnswer: 'RECOVERED_AFTER_RETRY',
        toolResults: [],
      }),
      wasReviewAborted: async () => false,
    },
  }));

  const probeSource: EventSource = {
    id: 'probe-src',
    label: 'Probe Source',
    start() {
      sourceStarted = true;
    },
    stop() {},
  };

  host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      mockConv,
      automationsModule({
        pollIntervalMs: 50,
        disableBuiltinWebhook: true,
        eventSources: [probeSource],
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async () => {
          healthyRan += 1;
          return { summary: 'healthy-ok' };
        },
      }),
      defineModule(c => ({ name: 'probe2', start: () => void (ctx = c) })),
    ],
  });

  try {
    // Event source started and healthy scheduled routine ran despite bad row's reconciliation error
    await until(() => sourceStarted && healthyRan >= 1, 'event source or healthy scheduler was blocked by reconciliation error');
    const badWhileThrowing = ctx.use('automations').runs({ automationId: badAuto.id })[0]!;
    assert.equal(badWhileThrowing.status, 'running', 'uncertain row must stay running for retry');

    // Clear transient error -> periodic retry settles the uncertain row cleanly
    throwBadStatus = false;
    await until(
      () => ctx.use('automations').runs({ automationId: badAuto.id })[0]?.status === 'succeeded',
      'uncertain row did not reconcile on retry after transient error cleared',
    );
    const badAfterRetry = ctx.use('automations').runs({ automationId: badAuto.id })[0]!;
    assert.equal(badAfterRetry.summary, 'RECOVERED_AFTER_RETRY');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
