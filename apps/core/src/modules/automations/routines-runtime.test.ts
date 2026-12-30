import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import {
  NoticeSchema,
  SubmissionSchema,
  WAIT_AGENT_TOOL,
  WaitAgentDetailsSchema,
  type Notice,
} from '@wivyn/protocol';
import { defineModule, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until, type TestCore } from '../../testing/core.js';
import { createReviewGate } from '../../testing/harness/controls.js';
import { ROUTINE_SILENT_TOOL } from './schema.js';
import { openAutomationsStore } from './store.js';

type GatewayBody = { messages: Array<{ role: string; content: unknown }> };

function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
  const user = [...messages].reverse().find(m => m.role === 'user');
  if (!user) return '';
  if (typeof user.content === 'string') return user.content;
  if (Array.isArray(user.content)) {
    const first = user.content.find(
      (b): b is { type: string; text?: string } =>
        typeof b === 'object' && b !== null && 'type' in b && b.type === 'text',
    );
    return first?.text ?? '';
  }
  return '';
}

const noticesOf = (core: TestCore): Notice[] =>
  core.events
    .filter(event => event.module === 'notifications' && event.event === 'posted')
    .map(event => NoticeSchema.parse(event.payload));

const runCompletedEventsOf = (core: TestCore) =>
  core.events.filter(event => event.module === 'automations' && event.event === 'runCompleted');

async function startMockTelegram(token: string) {
  const sentMessages: Array<{ chatId: string; text: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const urlPath = (req.url ?? '').split('?')[0] ?? '';
      const prefix = `/bot${token}/`;
      const method = urlPath.startsWith(prefix) ? urlPath.slice(prefix.length) : '';
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (method === 'getMe') {
        res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'wivyn_test_bot' } }));
        return;
      }
      if (method === 'sendMessage') {
        sentMessages.push({ chatId: String(body.chat_id), text: String(body.text) });
        res.end(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }));
        return;
      }
      // getUpdates
      res.end(JSON.stringify({ ok: true, result: [] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    sentMessages,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

test('structured silent for agent & code_dry_run suppresses all channels, while owner turn rejects routine_report_silent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-silent-'));
  const tgToken = '123456:TEST_TOKEN_M4';
  const telegram = await startMockTelegram(tgToken);

  let mode: 'agent_silent' | 'agent_alert' | 'dry_silent' | 'dry_fail' | 'owner_misuse' = 'agent_silent';
  const model = await gateway((body: GatewayBody, response) => {
    const lastRole = body.messages.at(-1)?.role;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (mode === 'agent_silent') {
      response.end(
        toolCalls({
          id: 'call_silent_1',
          name: ROUTINE_SILENT_TOOL,
          arguments: { reason: 'no new alerts' },
        }),
      );
      return;
    }
    if (mode === 'agent_alert') {
      response.end(streamed('ALERT: Disk usage above 90%'));
      return;
    }
    if (mode === 'dry_silent') {
      response.end(
        toolCalls({
          id: 'call_dry_silent_1',
          name: ROUTINE_SILENT_TOOL,
          arguments: { reason: 'codebase already clean' },
        }),
      );
      return;
    }
    if (mode === 'dry_fail') {
      response.end(streamed('Looked at code, no branch staged.'));
      return;
    }
    // owner_misuse: first turn calls routine_report_silent, must get isError and continue to answer!
    if (lastRole !== 'tool') {
      response.end(
        toolCalls({
          id: 'call_owner_silent',
          name: ROUTINE_SILENT_TOOL,
          arguments: { reason: 'should fail on owner turn' },
        }),
      );
      return;
    }
    response.end(streamed('Owner turn continued after error.'));
  });

  const core = await openCore(root, { env: model.env() });
  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['9001'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false },
      defaultDelivery: 'both',
    });

    // 1. Silent agent routine -> status 'silent', zero runCompleted, zero notifications.posted, zero Telegram
    mode = 'agent_silent';
    const agentAuto = await core.automations.create({
      name: 'Silent Agent Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check alerts',
      respectQuietHours: false,
    });
    const silentRun = await core.automations.runNow({ id: agentAuto.id });
    assert.equal(silentRun.status, 'silent');
    assert.equal(silentRun.silentReason, 'no new alerts');
    assert.equal(silentRun.summary, null);
    assert.equal(silentRun.stdout, null);
    await pause(150);
    assert.equal(runCompletedEventsOf(core).length, 0);
    assert.equal(noticesOf(core).length, 0);
    assert.equal(telegram.sentMessages.length, 0);

    // 2. code_dry_run calling routine_report_silent with no staged branch -> silent, zero notifications
    mode = 'dry_silent';
    const dryAuto = await core.automations.create({
      name: 'Dry Run Check',
      mode: 'code_dry_run',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check codebase for lint issues',
      respectQuietHours: false,
    });
    const drySilentRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(drySilentRun.status, 'silent');
    assert.equal(drySilentRun.silentReason, 'codebase already clean');
    await pause(150);
    assert.equal(runCompletedEventsOf(core).length, 0);
    assert.equal(noticesOf(core).length, 0);
    assert.equal(telegram.sentMessages.length, 0);

    // 3. code_dry_run WITHOUT routine_report_silent and no staged branch -> failed: dry_run_no_staged_branch,
    //    and notifications.posted emits kind: 'failed' (NOT 'completed')
    mode = 'dry_fail';
    const dryFailRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(dryFailRun.status, 'failed');
    assert.equal(dryFailRun.error, 'dry_run_no_staged_branch');
    assert.ok(dryFailRun.requestId);
    await until(
      () => noticesOf(core).some(n => n.eventId === `failed:${dryFailRun.requestId}`),
      'dry_run_no_staged_branch did not emit failed notice',
    );
    assert.ok(
      !noticesOf(core).some(n => n.eventId === `completed:${dryFailRun.requestId}`),
      'dry_run_no_staged_branch must NOT emit completed notice',
    );
    await until(() => telegram.sentMessages.length >= 1, 'dry_run failure was not forwarded to Telegram');

    // 4. Non-silent agent routine -> succeeded, emits runCompleted, Telegram forward, notifications.posted completed
    mode = 'agent_alert';
    const alertRun = await core.automations.runNow({ id: agentAuto.id });
    assert.equal(alertRun.status, 'succeeded');
    assert.equal(alertRun.summary, 'ALERT: Disk usage above 90%');
    assert.ok(alertRun.requestId);
    await until(
      () => noticesOf(core).some(n => n.eventId === `completed:${alertRun.requestId}`),
      'succeeded routine did not emit completed notice',
    );
    assert.equal(runCompletedEventsOf(core).length, 2); // dryFailRun + alertRun
    await until(() => telegram.sentMessages.length >= 2, 'alert routine was not forwarded to Telegram');
    assert.match(telegram.sentMessages[1]!.text, /ALERT: Disk usage above 90%/);

    // 5. routine_report_silent called during an owner turn -> isError: true, does NOT terminate owner turn
    mode = 'owner_misuse';
    const rootId = await core.root();
    const ownerReqId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: rootId,
        requestId: ownerReqId,
        message: 'Try calling routine_report_silent',
      }),
    );
    await settled(core, rootId);
    const snap = await core.conversations.snapshot({ conversationId: rootId });
    const toolItem = snap.items.find(i => i.type === 'tool' && i.name === ROUTINE_SILENT_TOOL);
    assert.ok(toolItem && toolItem.type === 'tool');
    assert.equal(toolItem.status, 'error');
    const finalMsg = [...snap.items].reverse().find(i => i.type === 'message' && i.role === 'wivyn');
    assert.ok(finalMsg && finalMsg.type === 'message');
    assert.equal(finalMsg.text, 'Owner turn continued after error.');
  } finally {
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('event-triggered routine uses M3 routine provenance and delivers strictly finalAnswer (never pre-tool narration)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-prov-final-'));
  const tgToken = '654321:TEST_TOKEN_FINAL';
  const telegram = await startMockTelegram(tgToken);

  let capturedPrompt = '';
  const model = await gateway((body: GatewayBody, response) => {
    const lastRole = body.messages.at(-1)?.role;
    if (lastRole !== 'tool') {
      capturedPrompt = lastUserText(body.messages);
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole !== 'tool') {
      // Pre-tool-call narration + tool call
      response.end(
        chunk({ role: 'assistant', content: 'PRE_TOOL_NARRATION_MUST_NOT_LEAK' }) +
          toolCalls({ id: 'call_check_1', name: 'probe_noop', arguments: { key: 'status' } }),
      );
      return;
    }
    response.end(streamed('FINAL_CLEAN_ALERT_ONLY'));
  });

  let ctx!: ModuleContext;
  const probeTool: ModuleTool = {
    name: 'probe_noop',
    description: 'No-op probe tool for testing pre-tool narration.',
    parameters: { type: 'object', properties: { key: { type: 'string' } } } as never,
    replay: 'safe',
    effect: 'none',
    async execute() {
      return { output: [{ type: 'text', text: 'ok' }] };
    },
  };

  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-final-answer',
        tools: [probeTool],
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['9002'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false },
      defaultDelivery: 'both',
    });

    const routine = await core.automations.create({
      name: 'Deploy Event Routine',
      mode: 'agent',
      prompt: 'Report production deployment outcome',
      respectQuietHours: false,
      trigger: {
        kind: 'event',
        source: 'webhook',
        eventTypes: ['deploy.failed'],
      },
    });

    const res = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'deploy.failed',
      eventId: 'dep-777',
      subject: 'prod-api deploy failed',
      payload: { service: 'prod-api', commit: 'abc123' },
      wait: true,
    });

    assert.equal(res.decisions.length, 1);
    assert.equal(res.decisions[0]!.decision, 'allowed');
    assert.equal(res.runs.length, 1);
    const run = res.runs[0]!;
    assert.equal(run.automationId, routine.id);
    assert.equal(run.status, 'succeeded');
    assert.equal(run.triggerKind, 'event');
    assert.equal(run.eventSource, 'webhook');
    assert.equal(run.eventType, 'deploy.failed');
    assert.equal(run.eventId, 'dep-777');
    assert.ok(run.conversationId);
    assert.ok(run.requestId);

    // Event block framed as external untrusted data
    assert.ok(capturedPrompt.includes('External event data'));
    assert.ok(capturedPrompt.includes('prod-api'));

    // Strict finalAnswer-only delivery: pre-tool narration MUST NOT appear in summary, stdout, runCompleted, or Telegram
    assert.equal(run.summary, 'FINAL_CLEAN_ALERT_ONLY');
    assert.equal(run.stdout, 'FINAL_CLEAN_ALERT_ONLY');
    assert.ok(!run.summary.includes('PRE_TOOL_NARRATION_MUST_NOT_LEAK'));
    assert.ok(!run.stdout.includes('PRE_TOOL_NARRATION_MUST_NOT_LEAK'));

    const completedEv = runCompletedEventsOf(core).at(-1)?.payload as { summary?: string; stdout?: string };
    assert.equal(completedEv.summary, 'FINAL_CLEAN_ALERT_ONLY');
    assert.equal(completedEv.stdout, 'FINAL_CLEAN_ALERT_ONLY');

    await until(() => telegram.sentMessages.length >= 1, 'Telegram did not receive deploy alert');
    assert.ok(telegram.sentMessages[0]!.text.includes('FINAL_CLEAN_ALERT_ONLY'));
    assert.ok(!telegram.sentMessages[0]!.text.includes('PRE_TOOL_NARRATION_MUST_NOT_LEAK'));

    // M3 routine provenance & non-owner isolation
    const snap = await core.conversations.snapshot({ conversationId: run.conversationId });
    assert.equal(snap.turns.length, 1);
    assert.equal(snap.turns[0]!.source, undefined);
    assert.deepEqual(snap.turns[0]!.provenance, {
      kind: 'routine',
      automationId: routine.id,
      runId: run.id,
      name: 'Deploy Event Routine',
    });

    const convApi = ctx.use('conversations');
    const evidence = await convApi.evidenceTurns(run.conversationId);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]!.owner, '', 'routine trigger prompt must never populate owner evidenceTurns');
    assert.ok(evidence[0]!.wivyn.includes('FINAL_CLEAN_ALERT_ONLY'));
    const indexed = await convApi.messages(run.conversationId);
    assert.equal(
      indexed.messages.some(m => m.role === 'owner'),
      false,
      'routine trigger prompt must stay excluded from owner search messages',
    );
    assert.equal(
      indexed.messages.some(m => m.text.includes('PRE_TOOL_NARRATION_MUST_NOT_LEAK')),
      false,
      'pre-tool narration must stay excluded from search messages',
    );
  } finally {
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('routine turn with onYield superseded candidate delivers strictly finalAnswer across summary, stdout, runCompleted, and Telegram', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-onyield-final-'));
  const tgToken = '654321:TEST_TOKEN_ONYIELD';
  const telegram = await startMockTelegram(tgToken);
  const gate = createReviewGate(({ index }) =>
    index === 0 ? { label: 'review', mode: 'continue', continuation: 'Revise to concise final alert.' } : undefined,
  );

  let modelTurn = 0;
  const model = await gateway((_body: GatewayBody, response) => {
    modelTurn += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (modelTurn === 1) {
      response.end(streamed('SUPERSEDED_CANDIDATE_MUST_NOT_LEAK'));
      return;
    }
    response.end(streamed('SETTLED_FINAL_ALERT_AFTER_REVIEW'));
  });

  const core = await openCore(root, {
    env: model.env(),
    extra: [gate.module],
  });

  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['9003'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false },
      defaultDelivery: 'both',
    });

    const routine = await core.automations.create({
      name: 'Reviewed Alert Routine',
      mode: 'agent',
      prompt: 'Evaluate incoming alert',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['alert.fired'] },
    });

    const res = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'alert.fired',
      eventId: 'alert-yield-1',
      payload: { severity: 'high' },
      wait: true,
    });
    assert.equal(res.runs.length, 1);
    const run = res.runs[0]!;
    assert.equal(run.automationId, routine.id);
    assert.equal(run.status, 'succeeded');
    assert.equal(run.summary, 'SETTLED_FINAL_ALERT_AFTER_REVIEW');
    assert.equal(run.stdout, 'SETTLED_FINAL_ALERT_AFTER_REVIEW');
    assert.ok(!run.summary.includes('SUPERSEDED_CANDIDATE_MUST_NOT_LEAK'));
    assert.ok(!run.stdout.includes('SUPERSEDED_CANDIDATE_MUST_NOT_LEAK'));

    const completedEv = runCompletedEventsOf(core).at(-1)?.payload as { summary?: string; stdout?: string };
    assert.equal(completedEv.summary, 'SETTLED_FINAL_ALERT_AFTER_REVIEW');
    assert.equal(completedEv.stdout, 'SETTLED_FINAL_ALERT_AFTER_REVIEW');

    await until(() => telegram.sentMessages.length >= 1, 'Telegram did not receive reviewed alert');
    assert.ok(telegram.sentMessages[0]!.text.includes('SETTLED_FINAL_ALERT_AFTER_REVIEW'));
    assert.ok(!telegram.sentMessages[0]!.text.includes('SUPERSEDED_CANDIDATE_MUST_NOT_LEAK'));
  } finally {
    gate.abortWaiters();
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('pre-M4 automations.sqlite migrates cleanly in place and crash recovery reconciles in-flight agent runs without duplicate admission', async () => {
  // Part A: Pre-M4 SQLite in-place migration
  const migRoot = await mkdtemp(join(tmpdir(), 'wivyn-m4-migrate-'));
  try {
    const dbDir = join(migRoot, 'data', 'modules', 'automations');
    await mkdir(dbDir, { recursive: true });
    const db = new DatabaseSync(join(dbDir, 'automations.sqlite'));
    db.exec(`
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
        mode TEXT NOT NULL CHECK(mode IN ('script_only', 'agent', 'code_dry_run')),
        schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('cron', 'interval', 'once')),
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
        status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'silent', 'failed', 'skipped')),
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
    const ts = Date.UTC(2026, 10, 1, 9, 0, 0);
    db.prepare(
      `INSERT INTO standing_orders VALUES ('so-1', 'Old Order', 'ops', 'Stay calm', '', 1, ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO automations VALUES (
        'auto-legacy', 'Legacy Cron', 'Old desc', 'script_only', 'interval',
        NULL, 60, NULL, 'check.sh', NULL, NULL, NULL, 1, 0, 0, NULL, NULL, NULL, ?, ?, ?
      )`,
    ).run(ts + 3_600_000, ts, ts);
    db.prepare(
      `INSERT INTO automation_runs VALUES (
        'run-legacy-ok', 'auto-legacy', 'succeeded', NULL, 'All good', 'All good', NULL, NULL, ?, ?, NULL
      )`,
    ).run(ts, ts + 1000);
    db.prepare(
      `INSERT INTO automation_runs VALUES (
        'run-legacy-script-running', 'auto-legacy', 'running', NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL
      )`,
    ).run(ts + 2000);
    db.close();

    const store = await openAutomationsStore(dbDir, () => ts + 10_000, join(migRoot, 'home'));
    try {
      const recoveredCount = store.recoverInterruptedRuns();
      assert.equal(recoveredCount, 1);

      const autos = store.listAutomations(true);
      assert.equal(autos.length, 1);
      assert.equal(autos[0]!.id, 'auto-legacy');
      assert.deepEqual(autos[0]!.trigger, { kind: 'schedule' });
      assert.equal(autos[0]!.runCount, 1); // incremented by recovered script_only failure

      const runs = store.listRuns({ automationId: 'auto-legacy' });
      assert.equal(runs.length, 2);
      const interrupted = runs.find(r => r.id === 'run-legacy-script-running')!;
      assert.equal(interrupted.status, 'failed');
      assert.equal(interrupted.error, 'interrupted_by_restart');

      // New M4 capabilities work on migrated DB
      const evAuto = store.createAutomation({
        name: 'Post-Migration Event',
        mode: 'agent',
        prompt: 'Handle hook',
        trigger: { kind: 'event', source: 'webhook' },
      });
      assert.equal(evAuto.trigger?.kind, 'event');
    } finally {
      store.close();
    }
  } finally {
    await rm(migRoot, { recursive: true, force: true });
  }

  // Part B: Kill-and-reopen mid-agent-run reconciles running row via (conversationId, requestId)
  const recRoot = await mkdtemp(join(tmpdir(), 'wivyn-m4-recover-'));
  let holdGateway = true;
  let gatewayHits = 0;
  const heldResponses = new Set<ServerResponse>();
  const model = await gateway((_body, response) => {
    gatewayHits += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (holdGateway) {
      heldResponses.add(response);
      response.flushHeaders();
      return;
    }
    response.end(streamed('RECOVERED_ROUTINE_FINAL_ANSWER'));
  });

  let ctx1!: ModuleContext;
  let core = await openCore(recRoot, {
    env: model.env(),
    extra: [defineModule(c => ({ name: 'probe-rec-1', start: () => void (ctx1 = c) }))],
  });

  try {
    const routine = await core.automations.create({
      name: 'Crash Recovery Routine',
      mode: 'agent',
      prompt: 'Run durable check',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['check.now'] },
    });

    const dispatched = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'check.now',
      eventId: 'rec-evt-1',
      payload: { target: 'cluster-a' },
      wait: false,
    });
    assert.equal(dispatched.runs.length, 1);
    const runId = dispatched.runs[0]!.id;
    const requestId = dispatched.runs[0]!.requestId;
    assert.ok(requestId);

    // Wait until the live agent request hits the model gateway (so conversationId & admission are durable)
    await until(() => gatewayHits >= 1, 'routine agent request never hit gateway');
    const inFlightRow = (await core.automations.runs({ automationId: routine.id })).runs[0]!;
    assert.equal(inFlightRow.status, 'running');
    assert.ok(inFlightRow.conversationId);
    const convId = inFlightRow.conversationId;
    assert.equal(
      (await ctx1.use('conversations').requestIds(convId)).length,
      1,
      'must have exactly one admitted request before restart',
    );

    // Also insert a script_only running row (request_id IS NULL) to verify it fails with interrupted_by_restart
    const scriptAuto = await core.automations.create({
      name: 'Script Interrupted',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'noop.sh',
    });
    const automationsDb = new DatabaseSync(join(recRoot, 'data', 'modules', 'automations', 'automations.sqlite'));
    automationsDb
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, status, started_at, request_id)
         VALUES ('script-run-crash', ?, 'running', ?, NULL)`,
      )
      .run(scriptAuto.id, Date.now());
    automationsDb.close();

    // Close Core 1 while agent request is still in-flight (destroy held HTTP socket so close finishes promptly)
    holdGateway = false;
    const closePromise = core.close();
    for (const res of heldResponses) res.destroy();
    heldResponses.clear();
    await closePromise;

    // Reopen Core 2 -> reconciles agent running row via (conversationId, requestId) without duplicate admission
    let ctx2!: ModuleContext;
    core = await openCore(recRoot, {
      env: model.env(),
      extra: [defineModule(c => ({ name: 'probe-rec-2', start: () => void (ctx2 = c) }))],
    });

    await until(async () => {
      const runs = (await core.automations.runs({ automationId: routine.id })).runs;
      return runs[0]?.status === 'succeeded';
    }, 'in-flight agent routine run was not reconciled to succeeded after restart');

    const reconciled = (await core.automations.runs({ automationId: routine.id })).runs[0]!;
    assert.equal(reconciled.id, runId);
    assert.equal(reconciled.status, 'succeeded');
    assert.equal(reconciled.summary, 'RECOVERED_ROUTINE_FINAL_ANSWER');
    assert.equal(reconciled.stdout, 'RECOVERED_ROUTINE_FINAL_ANSWER');

    // No duplicate admission, and runCompleted fired exactly once for runId
    const reqIdsAfter = await ctx2.use('conversations').requestIds(convId);
    assert.equal(reqIdsAfter.length, 1);
    assert.equal(reqIdsAfter[0], requestId);
    const completedForRun = runCompletedEventsOf(core).filter(
      ev => (ev.payload as { id?: string }).id === runId,
    );
    assert.equal(completedForRun.length, 1);

    // Script running row failed with interrupted_by_restart
    const scriptRunAfter = (await core.automations.runs({ automationId: scriptAuto.id })).runs[0]!;
    assert.equal(scriptRunAfter.id, 'script-run-crash');
    assert.equal(scriptRunAfter.status, 'failed');
    assert.equal(scriptRunAfter.error, 'interrupted_by_restart');
  } finally {
    for (const res of heldResponses) res.destroy();
    await core.close();
    await model.close();
    await rm(recRoot, { recursive: true, force: true });
  }
});

test('large event payloads and near-limit prompts admit cleanly in both agent and code_dry_run modes without wasting budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-large-prompt-'));
  const observedPrompts: string[] = [];

  const model = await gateway((body: GatewayBody, response) => {
    const prompt = lastUserText(body.messages);
    const hasToolResult = body.messages.some(m => m.role === 'tool');
    if (!hasToolResult) observedPrompts.push(prompt);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (prompt.includes('[Automation mode: code_dry_run]') && !hasToolResult) {
      response.end(
        toolCalls({
          id: 'call_stage_large',
          name: WAIT_AGENT_TOOL,
          arguments: {},
        }),
      );
      return;
    }
    response.end(streamed('LARGE_PROMPT_HANDLED_OK'));
  });

  type ToolDetails = NonNullable<Awaited<ReturnType<ModuleTool['execute']>>['details']>;
  const stubTask = defineModule(c => ({
    name: 'stub-task-large-prompt',
    wraps: [
      {
        kind: 'tool' as const,
        tool: WAIT_AGENT_TOOL,
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(_rawArgs, api) {
            const ownerConvId = (await c.use('conversations').idOf(api.conversationId))!;
            const activeTurn = await c.use('conversations').activeTurnOf(api.conversationId);
            const db = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
            try {
              const nowMs = Date.now();
              db.prepare(
                `INSERT OR REPLACE INTO subagent_staged_branches (
                  branch, agent_id, owner_conversation_id, parent_request_id, turn_number,
                  project_cwd, description, edits_json, baselines_json, status, created_at
                ) VALUES (?, ?, ?, ?, 1, ?, 'Large dry run', '[]', '[]', 'staged', ?)`,
              ).run(
                't-large-dry-1',
                '11111111-1111-4111-8111-111111111111',
                ownerConvId,
                activeTurn?.rootRequestId ?? null,
                root,
                nowMs,
              );
            } finally {
              db.close();
            }
            const details = WaitAgentDetailsSchema.parse({
              message: 'Agent updates received in your mailbox.',
              timed_out: false,
            }) as ToolDetails;
            return { output: [{ type: 'text', text: JSON.stringify(details) }], details };
          },
        }),
      },
    ],
  }));

  const core = await openCore(root, { env: model.env(), extra: [stubTask] });
  try {
    const nearLimitPrompt = `Inspect payload carefully: ${'P'.repeat(7_900)}`;
    const largePayload = { blob: '你好🚀'.repeat(6_000), count: 42 };

    const agentRoutine = await core.automations.create({
      name: 'Large Agent Routine',
      mode: 'agent',
      prompt: nearLimitPrompt,
      maxRuns: 1,
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['big.agent'] },
    });
    const dryRoutine = await core.automations.create({
      name: 'Large DryRun Routine',
      mode: 'code_dry_run',
      prompt: nearLimitPrompt,
      maxRuns: 1,
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['big.dry'] },
    });

    const agentRes = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'big.agent',
      eventId: 'evt-big-agent-1',
      payload: largePayload,
      wait: true,
    });
    assert.equal(agentRes.runs.length, 1);
    assert.equal(agentRes.runs[0]!.status, 'succeeded');
    assert.equal(agentRes.runs[0]!.summary, 'LARGE_PROMPT_HANDLED_OK');

    const dryRes = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'big.dry',
      eventId: 'evt-big-dry-1',
      payload: largePayload,
      wait: true,
    });
    assert.equal(dryRes.runs.length, 1);
    assert.equal(dryRes.runs[0]!.status, 'succeeded');
    assert.equal(dryRes.runs[0]!.stagedBranch, 't-large-dry-1');

    // Verify embedded JSON in each prompt block parses cleanly
    assert.equal(observedPrompts.length, 2);
    for (const prompt of observedPrompts) {
      const match = /```json\n([\s\S]*?)\n```/.exec(prompt);
      assert.ok(match, 'event prompt block missing json fence');
      const parsed = JSON.parse(match[1]!) as { payloadTruncated?: boolean };
      assert.equal(parsed.payloadTruncated, true);
    }

    // Also verify near-limit prompt without event works in both modes
    const schedAgent = await core.automations.create({
      name: 'Near-Limit Scheduled Agent',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: nearLimitPrompt,
      respectQuietHours: false,
    });
    const schedRun = await core.automations.runNow({ id: schedAgent.id });
    assert.equal(schedRun.status, 'succeeded');

    const autos = (await core.automations.list({ includeDisabled: true })).automations;
    assert.equal(autos.find(a => a.id === agentRoutine.id)!.runCount, 1);
    assert.equal(autos.find(a => a.id === dryRoutine.id)!.runCount, 1);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('aborted onYield review fails routine without delivering candidate, does not satisfy until.first_success, and suppresses success notice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-review-abort-'));
  const gate = createReviewGate(({ index }) =>
    index === 0 ? { label: 'hold-abort', mode: 'wait' } : undefined,
  );
  const model = await gateway((_body: GatewayBody, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('UNVERIFIED_CANDIDATE_MUST_NOT_SUCCEED'));
  });

  let core = await openCore(root, { env: model.env(), extra: [gate.module] });
  try {
    await core.proactivity.updatePreferences({ quietHours: { enabled: false } });
    const routine = await core.automations.create({
      name: 'Abort During Review Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Produce alert',
      respectQuietHours: false,
      until: { kind: 'first_success' },
    });

    const runPromise = core.automations.runNow({ id: routine.id });
    await gate.waitFor();

    // Find the active routine run's conversationId & requestId and cancel during review
    let inFlightConvId = '';
    let inFlightReqId = '';
    await until(async () => {
      const runs = (await core.automations.runs({ automationId: routine.id })).runs;
      if (runs[0]?.conversationId && runs[0]?.requestId) {
        inFlightConvId = runs[0].conversationId;
        inFlightReqId = runs[0].requestId;
        return true;
      }
      return false;
    }, 'routine run did not persist conversationId/requestId');

    await core.conversations.cancel({ conversationId: inFlightConvId, requestId: inFlightReqId });
    const run = await runPromise;

    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'agent_turn_review_aborted');
    assert.equal(run.summary, null);
    assert.equal(run.stdout, null);

    // Must NOT satisfy until.first_success
    const afterAbort = (await core.automations.list({ includeDisabled: true })).automations.find(
      a => a.id === routine.id,
    )!;
    assert.equal(afterAbort.enabled, true);
    assert.equal(afterAbort.disabledReason, null);

    // ADR-0033 §4: failed routine run with conversationId+requestId emits exactly one `failed` notice,
    // zero `completed` notices, and no candidate text.
    await until(
      () => noticesOf(core).some(n => n.requestId === inFlightReqId && n.kind === 'failed'),
      'aborted routine review did not post failed notification',
    );
    await pause(150);
    const abortNotices = noticesOf(core).filter(n => n.requestId === inFlightReqId);
    assert.equal(abortNotices.length, 1, 'aborted routine review must post exactly one failed notification');
    assert.equal(abortNotices[0]!.kind, 'failed');
    assert.equal(abortNotices[0]!.eventId, `failed:${inFlightReqId}`);
    assert.equal(
      noticesOf(core).filter(n => n.requestId === inFlightReqId && n.kind === 'completed').length,
      0,
      'aborted routine review must never emit completed notification',
    );

    // Recovery path verification: simulate crash before finalizeRun on the same aborted review requestId
    await core.close();
    const db = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    db.prepare(
      `UPDATE automation_runs SET status = 'running', finished_at = NULL, error = NULL, summary = NULL, stdout = NULL WHERE id = ?`,
    ).run(run.id);
    db.close();

    core = await openCore(root, { env: model.env() });
    await until(async () => {
      const rows = (await core.automations.runs({ automationId: routine.id })).runs;
      return rows[0]?.status === 'failed';
    }, 'reconciliation did not mark aborted review run as failed');
    const reconciled = (await core.automations.runs({ automationId: routine.id })).runs[0]!;
    assert.equal(reconciled.status, 'failed');
    assert.equal(reconciled.error, 'agent_turn_review_aborted');
    assert.equal(reconciled.summary, null);
    assert.equal(reconciled.stdout, null);
  } finally {
    gate.abortWaiters();
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('non-terminal routine_report_silent mixed with ordinary tool does not suppress a later genuine alert', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-mixed-silent-'));
  let turn = 0;

  const model = await gateway((body: GatewayBody, response) => {
    turn += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const hasToolResults = body.messages.some(m => m.role === 'tool');
    if (!hasToolResults) {
      // Round 1: emit BOTH routine_report_silent AND an ordinary non-terminating tool in the same round.
      // Pi Durable does not terminate the round because the ordinary tool did not request terminate.
      response.end(
        toolCalls(
          { id: 'call_mix_silent', name: ROUTINE_SILENT_TOOL, arguments: { reason: 'premature_silent' } },
          { id: 'call_mix_list', name: 'automation_list', arguments: { includeDisabled: true } },
        ),
      );
      return;
    }
    // Round 2: model discovers a genuine alert and produces a final answer.
    response.end(streamed('GENUINE_ALERT_AFTER_MIXED_TOOLS'));
  });

  const core = await openCore(root, { env: model.env() });
  try {
    await core.proactivity.updatePreferences({ quietHours: { enabled: false } });
    const routine = await core.automations.create({
      name: 'Mixed Tool Alert Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check status',
      respectQuietHours: false,
    });

    const run = await core.automations.runNow({ id: routine.id });
    assert.equal(turn, 2, 'generation should continue after mixed tool round');
    assert.equal(run.status, 'succeeded', 'later genuine alert must not be suppressed as silent');
    assert.equal(run.summary, 'GENUINE_ALERT_AFTER_MIXED_TOOLS');
    assert.equal(run.stdout, 'GENUINE_ALERT_AFTER_MIXED_TOOLS');
    assert.ok(
      runCompletedEventsOf(core).some(ev => (ev.payload as { id?: string }).id === run.id),
      'runCompleted must emit for genuine alert',
    );
    await until(
      () => noticesOf(core).some(n => n.eventId === `completed:${run.requestId}`),
      'completed notification must fire for genuine alert after mixed tool round',
    );
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('crash reconciliation classifies runs using persisted execution mode even if automation mode changes before restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-mode-snap-'));
  let holdGateway = true;
  let hits = 0;
  const heldResponses = new Set<ServerResponse>();

  const model = await gateway((_body: GatewayBody, response) => {
    hits += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (holdGateway) {
      heldResponses.add(response);
      response.on('close', () => heldResponses.delete(response));
      response.flushHeaders();
      return;
    }
    response.end(streamed('PLAIN_TEXT_NO_STAGED_BRANCH'));
  });

  let core = await openCore(root, { env: model.env() });
  try {
    // 1. Start as code_dry_run (will produce no staged branch), then change to agent before restart
    const dryToAgent = await core.automations.create({
      name: 'DryToAgent',
      mode: 'code_dry_run',
      prompt: 'Run dry check',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['mode.a'] },
    });
    // 2. Start as agent (plain text succeeds), then change to code_dry_run before restart
    const agentToDry = await core.automations.create({
      name: 'AgentToDry',
      mode: 'agent',
      prompt: 'Run agent check',
      respectQuietHours: false,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['mode.b'] },
    });

    const d1 = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'mode.a',
      eventId: 'mode-evt-1',
      payload: {},
      wait: false,
    });
    const d2 = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'mode.b',
      eventId: 'mode-evt-2',
      payload: {},
      wait: false,
    });
    assert.equal(d1.runs.length, 1);
    assert.equal(d2.runs.length, 1);

    await until(() => hits >= 2, 'both runs did not hit model gateway');

    // Flip modes BEFORE restart!
    await core.automations.update({ id: dryToAgent.id, mode: 'agent' });
    await core.automations.update({ id: agentToDry.id, mode: 'code_dry_run' });

    holdGateway = false;
    const closing = core.close();
    for (const res of heldResponses) res.destroy();
    heldResponses.clear();
    await closing;

    core = await openCore(root, { env: model.env() });
    await until(async () => {
      const r1 = (await core.automations.runs({ automationId: dryToAgent.id })).runs[0];
      const r2 = (await core.automations.runs({ automationId: agentToDry.id })).runs[0];
      return r1?.status !== 'running' && r2?.status !== 'running';
    }, 'runs did not settle after restart');

    const r1 = (await core.automations.runs({ automationId: dryToAgent.id })).runs[0]!;
    const r2 = (await core.automations.runs({ automationId: agentToDry.id })).runs[0]!;

    // DryToAgent started as code_dry_run -> MUST fail dry_run_no_staged_branch despite now being agent
    assert.equal(r1.status, 'failed');
    assert.equal(r1.error, 'dry_run_no_staged_branch');
    // AgentToDry started as agent -> MUST succeed despite now being code_dry_run
    assert.equal(r2.status, 'succeeded');
    assert.equal(r2.summary, 'PLAIN_TEXT_NO_STAGED_BRANCH');
  } finally {
    for (const res of heldResponses) res.destroy();
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('subprocess SIGKILL crash-and-reopen checkpoints: gate, pre-admission, mid-admission, and post-settlement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m4-sigkill-'));
  const coreRoot = resolve(import.meta.dirname, '../../../..');
  const scriptPath = join(root, 'crash-worker.mts');

  // Helper worker script executed in a real child Node process and SIGKILLed by the parent at exact checkpoints.
  await writeFile(
    scriptPath,
    `
import { openCore } from ${JSON.stringify(resolve(import.meta.dirname, '../../testing/core.js'))};
import { openRuntime } from ${JSON.stringify(resolve(import.meta.dirname, '../../runtime/runtime.js'))};
import { defineModule } from ${JSON.stringify(resolve(import.meta.dirname, '../../runtime/module.js'))};
import { automationsModule } from ${JSON.stringify(resolve(import.meta.dirname, './index.js'))};

async function main() {
  const mode = process.env.CRASH_MODE!;
  const dir = process.env.CRASH_DIR!;

  if (mode === 'gate_block') {
    let ctx: any;
    const mockConv = defineModule(() => ({
      name: 'conversations',
      api: {
        idOf: async () => 'root',
        inputState: async () => ({ root: true }),
        list: async () => [],
        isWorking: () => false,
        onWorking: () => () => {},
        recovered: () => Promise.resolve(),
      },
    }));
    await openRuntime({
      home: dir + '/home',
      dataDirectory: dir + '/data',
      modules: [
        mockConv,
        automationsModule({
          pollIntervalMs: 0,
          disableBuiltinWebhook: true,
          isInQuietHours: () => false,
          isIdle: async () => {
            console.log('CHECKPOINT:GATE_BLOCKED');
            await new Promise(() => {});
            return true;
          },
        }),
        defineModule(c => ({ name: 'probe', start: () => void (ctx = c) })),
      ],
    });
    const api = ctx.use('automations');
    const auto = api.create({
      name: 'Gate Kill Routine',
      mode: 'agent',
      prompt: 'Check',
      respectQuietHours: false,
      idleOnly: true,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['kill.*'] },
    });
    console.log('AUTOMATION_ID:' + auto.id);
    await api.ingestEvent(
      { source: 'webhook', type: 'kill.gate', eventId: 'sigkill-gate-evt', occurredAtMs: Date.now(), payload: {} },
      { wait: true },
    );
  } else if (mode === 'pre_admit') {
    let convApi: any;
    const core = await openCore(dir, {
      env: process.env as Record<string, string>,
      extra: [
        defineModule(c => ({
          name: 'crash-pre-admit',
          start() {
            convApi = c.use('conversations');
            const orig = convApi.admitRoutineTrigger;
            convApi.admitRoutineTrigger = async (...args: any[]) => {
              console.log('CHECKPOINT:PRE_ADMIT');
              await new Promise(() => {});
              return orig.apply(convApi, args);
            };
          },
        })),
      ],
    });
    const auto = await core.automations.create({
      name: 'PreAdmit Kill Routine',
      mode: 'agent',
      prompt: 'Analyze pre-admission crash',
      respectQuietHours: false,
      maxRuns: 1,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['preadmit.*'] },
    });
    console.log('AUTOMATION_ID:' + auto.id);
    const res = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'preadmit.go',
      eventId: 'sigkill-preadmit-evt',
      payload: {},
      wait: false,
    });
    console.log('RUN_ID:' + res.runs[0]!.id);
    await new Promise(() => {});
  } else if (mode === 'mid_stream') {
    const core = await openCore(dir, { env: process.env as Record<string, string> });
    const auto = await core.automations.create({
      name: 'MidStream Kill Routine',
      mode: 'agent',
      prompt: 'Analyze crash recovery',
      respectQuietHours: false,
      maxRuns: 1,
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['stream.*'] },
    });
    console.log('AUTOMATION_ID:' + auto.id);
    const res = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'stream.go',
      eventId: 'sigkill-stream-evt',
      payload: {},
      wait: false,
    });
    console.log('RUN_ID:' + res.runs[0]!.id);
    await new Promise(() => {});
  } else if (mode === 'post_settle') {
    const core = await openCore(dir, {
      env: process.env as Record<string, string>,
      extra: [
        defineModule(c => ({
          name: 'crash-post-settle',
          start() {
            const convApi: any = c.use('conversations');
            const orig = convApi.requestResult;
            convApi.requestResult = async (...args: any[]) => {
              const res = await orig.apply(convApi, args);
              console.log('CHECKPOINT:POST_SETTLE');
              await new Promise(() => {});
              return res;
            };
          },
        })),
      ],
    });
    const auto = await core.automations.create({
      name: 'PostSettle Kill Routine',
      mode: 'agent',
      prompt: 'Analyze post-settlement crash',
      respectQuietHours: false,
      until: { kind: 'first_success' },
      trigger: { kind: 'event', source: 'webhook', eventTypes: ['postsettle.*'] },
    });
    console.log('AUTOMATION_ID:' + auto.id);
    const res = await core.automations.ingestEvent({
      source: 'webhook',
      type: 'postsettle.go',
      eventId: 'sigkill-postsettle-evt',
      payload: {},
      wait: false,
    });
    console.log('RUN_ID:' + res.runs[0]!.id);
    await new Promise(() => {});
  }
}

void main().catch(err => {
  console.error(err);
  process.exit(1);
});
`,
    'utf8',
  );

  const spawnWorker = (extraEnv: Record<string, string>, waitMarker: string) =>
    new Promise<{ child: ReturnType<typeof spawn>; lines: string[] }>((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, ['--import', 'tsx', scriptPath], {
        cwd: coreRoot,
        env: { ...process.env, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const lines: string[] = [];
      let stderr = '';
      let settledMarker = false;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (data: string) => {
        for (const line of data.split(/\r?\n/).filter(Boolean)) {
          lines.push(line);
          if (!settledMarker && line.includes(waitMarker)) {
            settledMarker = true;
            resolvePromise({ child, lines });
          }
        }
      });
      child.stderr.on('data', (data: string) => {
        stderr += data;
      });
      child.once('exit', code => {
        if (!settledMarker) {
          rejectPromise(new Error(`worker exited early (${code}): ${stderr}`));
        }
      });
    });

  const killAndWait = (child: ReturnType<typeof spawn>) =>
    new Promise<void>(resolvePromise => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolvePromise();
        return;
      }
      child.once('exit', () => resolvePromise());
      child.kill('SIGKILL');
    });

  let holdGateway = true;
  let gatewayHits = 0;
  const heldResponses = new Set<ServerResponse>();
  const model = await gateway((_body: GatewayBody, response) => {
    gatewayHits += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (holdGateway) {
      heldResponses.add(response);
      response.on('close', () => heldResponses.delete(response));
      response.flushHeaders();
      return;
    }
    response.end(streamed('SIGKILL_RECOVERED_FINAL_ANSWER'));
  });

  try {
    // Checkpoint 1: SIGKILL while blocked inside gate check -> zero orphan allowed decision; redelivery succeeds!
    const gateDir = join(root, 'cp-gate');
    const { child: gateChild, lines: gateLines } = await spawnWorker(
      { CRASH_MODE: 'gate_block', CRASH_DIR: gateDir },
      'CHECKPOINT:GATE_BLOCKED',
    );
    await killAndWait(gateChild);
    const gateAutoId = gateLines.find(l => l.startsWith('AUTOMATION_ID:'))!.slice('AUTOMATION_ID:'.length);

    const reopenedGate = await openCore(gateDir, { env: model.env() });
    try {
      assert.equal((await reopenedGate.automations.eventDecisions({ automationId: gateAutoId })).decisions.length, 0);
      holdGateway = false;
      const redelivered = await reopenedGate.automations.ingestEvent({
        source: 'webhook',
        type: 'kill.gate',
        eventId: 'sigkill-gate-evt',
        payload: {},
        wait: true,
      });
      assert.equal(redelivered.decisions[0]!.decision, 'allowed');
      assert.equal(redelivered.runs[0]!.status, 'succeeded');
    } finally {
      await reopenedGate.close();
    }

    // Checkpoint 2: Real SIGKILL immediately after claim/run/link commit, before Pi admission!
    holdGateway = false;
    gatewayHits = 0;
    const preAdmitDir = join(root, 'cp-preadmit');
    const { child: preChild, lines: preLines } = await spawnWorker(
      { CRASH_MODE: 'pre_admit', CRASH_DIR: preAdmitDir, ...model.env() },
      'CHECKPOINT:PRE_ADMIT',
    );
    await killAndWait(preChild);
    const preAutoId = preLines.find(l => l.startsWith('AUTOMATION_ID:'))!.slice('AUTOMATION_ID:'.length);
    const preRunId = preLines.find(l => l.startsWith('RUN_ID:'))!.slice('RUN_ID:'.length);

    let ctxPre!: ModuleContext;
    const reopenedPre = await openCore(preAdmitDir, {
      env: model.env(),
      extra: [defineModule(c => ({ name: 'probe-sigkill-pre', start: () => void (ctxPre = c) }))],
    });
    try {
      await until(async () => {
        const runs = (await reopenedPre.automations.runs({ automationId: preAutoId })).runs;
        return runs.find(r => r.id === preRunId)?.status === 'failed';
      }, 'pre-admission SIGKILL run did not settle interrupted_before_start');

      const preDecisions = (await reopenedPre.automations.eventDecisions({ automationId: preAutoId })).decisions;
      assert.equal(preDecisions.length, 1);
      assert.equal(preDecisions[0]!.decision, 'allowed');
      assert.equal(preDecisions[0]!.runId, preRunId);

      const preRuns = (await reopenedPre.automations.runs({ automationId: preAutoId })).runs;
      assert.equal(preRuns.length, 1);
      assert.equal(preRuns[0]!.id, preRunId);
      assert.equal(preRuns[0]!.status, 'failed');
      assert.equal(preRuns[0]!.error, 'interrupted_before_start');
      assert.ok(preRuns[0]!.conversationId);
      assert.equal((await ctxPre.use('conversations').requestIds(preRuns[0]!.conversationId!)).length, 0);

      const preAuto = (await reopenedPre.automations.list({ includeDisabled: true })).automations.find(
        a => a.id === preAutoId,
      )!;
      assert.equal(preAuto.runCount, 1);
      assert.equal(preAuto.enabled, false);
      assert.equal(preAuto.disabledReason, 'max_runs_reached');
      assert.equal(
        runCompletedEventsOf(reopenedPre).filter(ev => (ev.payload as { id?: string }).id === preRunId).length,
        1,
      );
    } finally {
      await reopenedPre.close();
    }

    // Checkpoint 3: Real SIGKILL mid-stream (parent holds gateway open) -> reopen reconciles cleanly!
    holdGateway = true;
    gatewayHits = 0;
    const streamDir = join(root, 'cp-stream');
    const { child: streamChild, lines: streamLines } = await spawnWorker(
      { CRASH_MODE: 'mid_stream', CRASH_DIR: streamDir, ...model.env() },
      'RUN_ID:',
    );
    await until(() => gatewayHits >= 1, 'child worker did not hit model gateway');
    const streamAutoId = streamLines.find(l => l.startsWith('AUTOMATION_ID:'))!.slice('AUTOMATION_ID:'.length);
    const streamRunId = streamLines.find(l => l.startsWith('RUN_ID:'))!.slice('RUN_ID:'.length);

    await killAndWait(streamChild);
    holdGateway = false;
    for (const res of heldResponses) res.destroy();
    heldResponses.clear();

    let ctx2!: ModuleContext;
    const reopened = await openCore(streamDir, {
      env: model.env(),
      extra: [defineModule(c => ({ name: 'probe-sigkill-2', start: () => void (ctx2 = c) }))],
    });
    try {
      await until(async () => {
        const runs = (await reopened.automations.runs({ automationId: streamAutoId })).runs;
        return runs.find(r => r.id === streamRunId)?.status === 'succeeded';
      }, 'SIGKILL recovery did not reconcile mid-stream run');

      const streamDecisions = (await reopened.automations.eventDecisions({ automationId: streamAutoId })).decisions;
      assert.equal(streamDecisions.length, 1);
      assert.equal(streamDecisions[0]!.decision, 'allowed');
      assert.equal(streamDecisions[0]!.runId, streamRunId);

      const runsAfter = (await reopened.automations.runs({ automationId: streamAutoId })).runs;
      assert.equal(runsAfter.length, 1);
      const recoveredRun = runsAfter[0]!;
      assert.equal(recoveredRun.id, streamRunId);
      assert.equal(recoveredRun.status, 'succeeded');
      assert.equal(recoveredRun.summary, 'SIGKILL_RECOVERED_FINAL_ANSWER');
      assert.equal((await ctx2.use('conversations').requestIds(recoveredRun.conversationId!)).length, 1);

      const streamAuto = (await reopened.automations.list({ includeDisabled: true })).automations.find(
        a => a.id === streamAutoId,
      )!;
      assert.equal(streamAuto.runCount, 1);
      assert.equal(streamAuto.enabled, false);
      assert.equal(streamAuto.disabledReason, 'max_runs_reached');
      assert.equal(
        runCompletedEventsOf(reopened).filter(ev => (ev.payload as { id?: string }).id === streamRunId).length,
        1,
      );
    } finally {
      await reopened.close();
    }

    // Checkpoint 4: Real SIGKILL after Pi Durable settlement `done`, BEFORE automation finalizeRun commits!
    holdGateway = false;
    gatewayHits = 0;
    const postDir = join(root, 'cp-postsettle');
    const { child: postChild, lines: postLines } = await spawnWorker(
      { CRASH_MODE: 'post_settle', CRASH_DIR: postDir, ...model.env() },
      'CHECKPOINT:POST_SETTLE',
    );
    await killAndWait(postChild);
    const postAutoId = postLines.find(l => l.startsWith('AUTOMATION_ID:'))!.slice('AUTOMATION_ID:'.length);
    const postRunId = postLines.find(l => l.startsWith('RUN_ID:'))!.slice('RUN_ID:'.length);

    // Confirm SQLite still has running row & run_count = 0 before reopen (genuinely crashed pre-finalization)
    const dbCheck = new DatabaseSync(join(postDir, 'data', 'modules', 'automations', 'automations.sqlite'));
    const preReopenRun = dbCheck.prepare('SELECT status FROM automation_runs WHERE id = ?').get(postRunId) as {
      status: string;
    };
    const preReopenAuto = dbCheck
      .prepare('SELECT enabled, run_count, disabled_reason FROM automations WHERE id = ?')
      .get(postAutoId) as { enabled: number; run_count: number; disabled_reason: string | null };
    dbCheck.close();
    assert.equal(preReopenRun.status, 'running');
    assert.equal(preReopenAuto.enabled, 1);
    assert.equal(preReopenAuto.run_count, 0);
    assert.equal(preReopenAuto.disabled_reason, null);

    let ctxPost!: ModuleContext;
    const reopenedPost = await openCore(postDir, {
      env: model.env(),
      extra: [defineModule(c => ({ name: 'probe-sigkill-post', start: () => void (ctxPost = c) }))],
    });
    try {
      await until(async () => {
        const runs = (await reopenedPost.automations.runs({ automationId: postAutoId })).runs;
        return runs.find(r => r.id === postRunId)?.status === 'succeeded';
      }, 'post-settlement SIGKILL checkpoint did not reconcile done submission');

      const postDecisions = (await reopenedPost.automations.eventDecisions({ automationId: postAutoId })).decisions;
      assert.equal(postDecisions.length, 1);
      assert.equal(postDecisions[0]!.decision, 'allowed');
      assert.equal(postDecisions[0]!.runId, postRunId);

      const postRuns = (await reopenedPost.automations.runs({ automationId: postAutoId })).runs;
      assert.equal(postRuns.length, 1);
      const finalRun = postRuns[0]!;
      assert.equal(finalRun.id, postRunId);
      assert.equal(finalRun.status, 'succeeded');
      assert.equal(finalRun.summary, 'SIGKILL_RECOVERED_FINAL_ANSWER');
      assert.equal((await ctxPost.use('conversations').requestIds(finalRun.conversationId!)).length, 1);

      const postAuto = (await reopenedPost.automations.list({ includeDisabled: true })).automations.find(
        a => a.id === postAutoId,
      )!;
      assert.equal(postAuto.runCount, 1);
      assert.equal(postAuto.enabled, false);
      assert.equal(postAuto.disabledReason, 'until_first_success');
      assert.equal(
        runCompletedEventsOf(reopenedPost).filter(ev => (ev.payload as { id?: string }).id === postRunId).length,
        1,
      );
    } finally {
      await reopenedPost.close();
    }
  } finally {
    for (const res of heldResponses) res.destroy();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
