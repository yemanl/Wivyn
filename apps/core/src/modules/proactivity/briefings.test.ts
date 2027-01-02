import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { type Briefing, type Notice, NoticeSchema, SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import {
  gateway,
  openCore,
  settled,
  streamed,
  type TestCore,
  toolCalls,
  until,
} from '../../testing/core.js';

type SentTelegram = { chatId: string; text: string };

async function startFakeTelegram(expectedToken: string) {
  const sent: SentTelegram[] = [];
  const server: Server = createServer(async (req, res) => {
    const url = req.url ?? '';
    const prefix = `/bot${expectedToken}/`;
    if (!url.startsWith(prefix)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'unauthorized' }));
      return;
    }
    const method = url.slice(prefix.length).split('?')[0];
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (method === 'getMe') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'wivyn_brief_bot' } }));
      return;
    }
    if (method === 'getUpdates') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }
    if (method === 'sendMessage') {
      sent.push({ chatId: String(body.chat_id ?? ''), text: String(body.text ?? '') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: true }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    sent,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

const noticesOf = (core: TestCore): Notice[] =>
  core.events
    .filter(e => e.module === 'notifications' && e.event === 'posted')
    .map(e => NoticeSchema.parse(e.payload));

const briefingEventsOf = (core: TestCore): Briefing[] =>
  core.events
    .filter(e => e.module === 'proactivity' && e.event === 'briefing')
    .map(e => e.payload as Briefing);

test('structured briefings stay completely silent when only noise occurred, then assemble cross-module changes once and stay silent on repeat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proact-brief-'));
  let now = Date.parse('2026-06-15T10:00:00Z');
  let ctx!: ModuleContext;
  const tgToken = '333222:BRIEF_TOKEN';
  const telegram = await startFakeTelegram(tgToken);

  let releaseRunningChild: (() => void) | null = null;
  let modelMode: 'normal' | 'briefing_tool' = 'normal';

  const model = await gateway(async (body, res) => {
    const lastRole = body.messages.at(-1)?.role;
    const lastUser = JSON.stringify(
      [...body.messages].reverse().find(m => m.role === 'user')?.content ?? '',
    );
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole === 'tool') {
      const lastMsg = body.messages.at(-1) as { tool_call_id?: string; content?: unknown } | undefined;
      if (modelMode === 'briefing_tool' && lastMsg?.tool_call_id === 'call_search_brief') {
        res.end(
          toolCalls({
            id: 'call_brief_gen',
            name: 'briefing_generate',
            arguments: {},
          }),
        );
        return;
      }
      res.end(streamed(`INLINE_BRIEFING:${JSON.stringify(lastMsg?.content ?? '')}`));
      return;
    }
    if (lastUser.includes('Message Type: FINAL_ANSWER')) {
      res.end(streamed('OK'));
      return;
    }
    if (lastUser.includes('LONG_RUNNING_CHILD')) {
      await new Promise<void>(resolve => {
        releaseRunningChild = resolve;
      });
      res.end(streamed('Long-running background exploration finished!'));
      return;
    }
    if (lastUser.includes('SPAWN_LONG_TASK')) {
      res.end(
        toolCalls({
          id: 'call_long_bg',
          name: 'spawn_agent',
          arguments: {
            task_name: 'dep_scan',
            message: 'Scan repository dependencies\nLONG_RUNNING_CHILD',
          },
        }),
      );
      return;
    }
    if (modelMode === 'briefing_tool') {
      const offered = new Set((body.tools ?? []).map(t => t.function.name));
      if (!offered.has('briefing_generate')) {
        res.end(toolCalls({ id: 'call_search_brief', name: 'tool_search', arguments: { query: 'briefing' } }));
        return;
      }
      res.end(
        toolCalls({
          id: 'call_brief_gen',
          name: 'briefing_generate',
          arguments: {},
        }),
      );
      return;
    }
    res.end(streamed('OK'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'probe-briefing',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    const scriptsDir = join(root, 'home', 'scripts');
    await mkdir(scriptsDir, { recursive: true });
    await writeFile(join(scriptsDir, 'silent.mjs'), '// prints nothing -> silent\n', 'utf8');
    await writeFile(join(scriptsDir, 'alert.mjs'), "console.log('PR #42 merged');\n", 'utf8');
    await writeFile(join(scriptsDir, 'fail.mjs'), 'process.exit(1);\n', 'utf8');

    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['8008'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      defaultDelivery: 'both',
      briefings: { delivery: 'both', morningEnabled: false, eveningEnabled: false },
    });

    // 1. Empty state -> silent_no_changes, zero notices, zero briefing events, zero Telegram messages!
    const emptyBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(emptyBrief.outcome, 'silent_no_changes');
    assert.equal(emptyBrief.sections, null);
    assert.equal(emptyBrief.renderedText, null);
    assert.equal(noticesOf(core).filter(n => n.kind === 'briefing').length, 0);
    assert.equal(briefingEventsOf(core).length, 0);
    assert.equal(telegram.sent.length, 0);

    // 2. Noise-only activity:
    //    - silent routine run
    //    - dropped event decision
    //    - already-delivered immediate routine run
    //    - unchanged active background task
    now += 10_000;
    const silentAuto = await core.automations.create({
      name: 'Silent Watchdog',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'silent.mjs',
      respectQuietHours: false,
    });
    const silentRun = await core.automations.runNow({ id: silentAuto.id });
    assert.equal(silentRun.status, 'silent');

    const eventAuto = await core.automations.create({
      name: 'Filtered Event Routine',
      mode: 'script_only',
      scriptPath: 'alert.mjs',
      respectQuietHours: false,
      trigger: {
        kind: 'event',
        source: 'github',
        eventTypes: ['pr.opened'],
        filter: { rules: [{ field: 'payload.action', op: 'eq', value: 'critical' }] },
      },
    });
    const droppedRes = await core.automations.ingestEvent({
      source: 'github',
      type: 'pr.opened',
      eventId: 'gh-drop-1',
      payload: { action: 'trivial' },
      wait: true,
    });
    assert.equal(droppedRes.decisions[0]!.decision, 'dropped');

    const immediateAuto = await core.automations.create({
      name: 'Immediate Notifier',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'alert.mjs',
      respectQuietHours: false,
      delivery: 'immediate',
    });
    await core.automations.runNow({ id: immediateAuto.id });
    await ctx.use('proactivity').flushDeliveries();

    // Start a long-running background task (still active, not terminal)
    const convId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'SPAWN_LONG_TASK',
      }),
    );
    await until(() => releaseRunningChild !== null, 'background child did not start');

    const tgCountBeforeNoiseBrief = telegram.sent.length;
    now += 5_000;
    const noiseBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(noiseBrief.outcome, 'silent_no_changes', 'noise-only activity must stay silent');
    assert.equal(briefingEventsOf(core).length, 0);
    assert.equal(noticesOf(core).filter(n => n.kind === 'briefing').length, 0);
    assert.equal(telegram.sent.length, tgCountBeforeNoiseBrief);

    // 3. Real cross-module changes across ALL 4 sources:
    //    (a) digest item from a delivery:'digest' routine
    //    (b) finished background task
    //    (c) failed bounded routine (maxRuns=1 -> deactivated 'max_runs_reached')
    //    (d) typed memory workstream + recent fact
    now += 10_000;
    const digestAuto = await core.automations.create({
      name: 'Digest Collector',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'alert.mjs',
      respectQuietHours: false,
      delivery: 'digest',
      topic: 'github',
    });
    await core.automations.runNow({ id: digestAuto.id });

    // Finish the background task
    releaseRunningChild!();
    await until(async () => {
      const tasks = ctx.use('task').listTasks(convId);
      return tasks.length === 1 && tasks[0]!.status === 'completed';
    }, 'background task did not finish');
    await settled(core, convId);

    // Run a failing bounded routine (maxRuns = 1, immediate -> delivers immediate failure notice + shows max_runs_reached deactivation in briefing!)
    const boundedFailAuto = await core.automations.create({
      name: 'One-Shot Check',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'fail.mjs',
      respectQuietHours: false,
      maxRuns: 1,
      delivery: 'immediate',
    });
    const failedRun = await core.automations.runNow({ id: boundedFailAuto.id });
    assert.equal(failedRun.status, 'failed');

    // Write a typed memory workstream + fact via memory protocol
    const memWrite = await core.memory.writeFact({
      type: 'workstream',
      fact: 'M6 proactivity implementation reached briefing verification',
      meta: {
        path: 'workstream/m6-proactivity',
        name: 'M6 Proactivity',
        goal: 'Unify proactive outreach and briefings',
        lifecycleStatus: 'active',
      },
    });
    assert.equal(memWrite.action, 'written');

    // The first task has already been announced. A second terminal result awaiting
    // its report must still appear in the task section exactly once.
    const [announced] = ctx.use('task').listTasks(convId);
    await until(async () => (await core.proactivity.ledger({sourceKind: 'task', decision: 'delivered'}))
      .entries.filter(e => e.sourceId === announced!.id).length === 1, 'missing task announcement');
    const tasks = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    const secondChildReq = randomUUID();
    tasks.prepare(`INSERT INTO subagents
      (id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name, delegated_task, delegated_request_id,
       outreach_origin, child_request_id, description, prompt, status,
       report_request_id, reported_at, created_at, ended_at)
      VALUES ('second-task', ?, ?, '/root/second_task', '/root', 'second_task', 'p', ?, 'owner', ?,
        'Scan repository dependencies again', 'p', 'completed', ?, ?, ?, ?)`).run(
      convId,
      convId,
      secondChildReq,
      secondChildReq,
      randomUUID(),
      now,
      now,
      now,
    );
    tasks.close();

    // Generate & deliver briefing!
    now += 10_000;
    const deliveredBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(deliveredBrief.outcome, 'delivered');
    assert.equal(deliveredBrief.digestItemCount, 1);
    assert.equal(deliveredBrief.taskChangeCount, 1);
    assert.deepEqual(deliveredBrief.sections?.taskChanges.map(t => t.taskId), ['second-task']);
    assert.ok(deliveredBrief.routineChangeCount >= 1); // max_runs_reached deactivation (failed run already delivered immediately)
    assert.ok(deliveredBrief.memoryChangeCount >= 2); // workstream record + fact
    assert.ok(deliveredBrief.renderedText?.includes('Digest Collector'));
    assert.ok(deliveredBrief.renderedText?.includes('Scan repository dependencies'));
    assert.ok(deliveredBrief.renderedText?.includes('One-Shot Check'));
    assert.ok(deliveredBrief.renderedText?.includes('M6 Proactivity'));
    assert.deepEqual(deliveredBrief.deliveryChannels.sort(), ['desktop', 'telegram']);
    assert.equal(briefingEventsOf(core).length, 1);
    assert.equal(noticesOf(core).filter(n => n.kind === 'briefing').length, 1);
    assert.ok(telegram.sent.at(-1)!.text.includes('M6 Proactivity'));

    // Included digest item transitioned to 'included' and linked to briefing_id.
    const includedDigests = (await core.proactivity.digestItems({ status: 'included' })).items;
    assert.equal(includedDigests.length, 1);
    assert.equal(includedDigests[0]!.briefingId, deliveredBrief.id);
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 0);

    // 4. Second consecutive briefing with no new changes stays completely silent!
    now += 10_000;
    const tgBeforeRepeat = telegram.sent.length;
    const repeatBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(repeatBrief.outcome, 'silent_no_changes');
    assert.equal(briefingEventsOf(core).length, 1);
    assert.equal(telegram.sent.length, tgBeforeRepeat);

    // 5. briefing_generate agent tool defaults to deliver: false (inline return without desktop/Telegram ping).
    now += 10_000;
    await core.automations.runNow({ id: digestAuto.id });
    modelMode = 'briefing_tool';
    const tgBeforeTool = telegram.sent.length;
    const briefNoticesBeforeTool = noticesOf(core).filter(n => n.kind === 'briefing').length;
    const toolReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: toolReq,
        message: '给我一份简报',
      }),
    );
    await settled(core, convId);
    assert.equal(telegram.sent.length, tgBeforeTool, 'briefing_generate defaults to deliver: false');
    assert.equal(noticesOf(core).filter(n => n.kind === 'briefing').length, briefNoticesBeforeTool);
    // The inline desktop call acknowledged its own copy. Telegram still needs the digest.
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 1);
    assert.equal((await core.proactivity.generateBriefing({ deliver: false })).outcome, 'silent_no_changes');
    const remaining = await core.proactivity.generateBriefing({ deliver: true });
    assert.deepEqual(remaining.deliveryChannels, ['telegram']);
    assert.equal(telegram.sent.length, tgBeforeTool + 1);
    assert.match(telegram.sent.at(-1)!.text, /Digest Collector/);
    assert.equal(noticesOf(core).filter(n => n.kind === 'briefing').length, briefNoticesBeforeTool);
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 0);

    // Avoid unused warning
    assert.ok(eventAuto.id);
  } finally {
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('scheduled morning/evening briefing slots defer in quiet hours, catch up within 4h, skip stale >4h, never double-fire across restart, and scrub secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proact-sched-'));
  // 2026-06-15 08:30 UTC (inside quiet hours 23:00-09:00 UTC)
  let now = Date.parse('2026-06-15T08:30:00Z');
  let ctx!: ModuleContext;
  const tgToken = '222333:SCHED_TOKEN';
  const telegram = await startFakeTelegram(tgToken);

  const extra = [
    defineModule(c => ({
      name: 'probe-sched',
      start() {
        ctx = c;
      },
    })),
  ];

  let core = await openCore(root, { now: () => now, extra });
  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['4040'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: true, startMinute: 23 * 60, endMinute: 9 * 60, timezone: 'UTC' },
      defaultDelivery: 'both',
      briefings: {
        morningEnabled: true,
        morningMinute: 8 * 60 + 30, // 08:30 UTC (overlaps quiet hours until 09:00!)
        eveningEnabled: true,
        eveningMinute: 19 * 60, // 19:00 UTC
        delivery: 'both',
      },
    });

    // Queue a digest item containing a Tier A secret -> must be scrubbed before persisting or sending!
    const fakeSecret = 'sk-live-1234567890abcdef1234567890abcdef';
    const sub = ctx.use('proactivity').submit({
      dedupKey: 'secret-digest-1',
      sourceKind: 'system',
      sourceId: 'sec-1',
      urgency: 'digest',
      title: 'Deploy output',
      body: `Service deployed successfully\nOPENAI_API_KEY=${fakeSecret}\nHealthy on port 8080`,
    });
    assert.equal(sub.decision, 'buffered_digest');
    const ledgerEntry = (await core.proactivity.ledger({ limit: 5 })).entries.find(
      e => e.id === sub.ledgerId,
    )!;
    assert.ok(
      !ledgerEntry.bodyPreview?.includes(fakeSecret),
      'secret must never be persisted in body_preview',
    );
    const pending = (await core.proactivity.digestItems({ status: 'pending' })).items[0]!;
    assert.ok(!pending.summary.includes(fakeSecret), 'secret must never be persisted in digest_items');

    // 1. At 08:30 UTC (still quiet hours until 09:00): scheduled morning slot defers without losing digest or slot_key!
    const deferredRun = await ctx.use('proactivity').drainDue();
    assert.equal(deferredRun.length, 1);
    assert.equal(deferredRun[0]!.outcome, 'deferred');
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 1);
    assert.equal(telegram.sent.length, 0);

    // 2. At 09:15 UTC (quiet hours over, within 4-hour catch-up window): morning slot fires & delivers!
    now = Date.parse('2026-06-15T09:15:00Z');
    const caughtUp = await ctx.use('proactivity').drainDue();
    assert.equal(caughtUp.length, 1);
    assert.equal(caughtUp[0]!.outcome, 'delivered');
    assert.equal(caughtUp[0]!.slotKey, 'morning:2026-06-15');
    assert.ok(caughtUp[0]!.renderedText && !caughtUp[0]!.renderedText.includes(fakeSecret));
    assert.equal(telegram.sent.length, 1);
    assert.ok(!telegram.sent[0]!.text.includes(fakeSecret), 'secret must never be sent to Telegram');
    assert.ok(telegram.sent[0]!.text.includes('Service deployed successfully'));

    // 3. Restart Core at 09:30 UTC -> same morning slot_key NEVER double-fires!
    await core.close();
    now = Date.parse('2026-06-15T09:30:00Z');
    core = await openCore(root, { now: () => now, extra });
    const afterRestart = await ctx.use('proactivity').drainDue();
    assert.equal(afterRestart.length, 0, 'slot_key must never double-fire after restart');

    // 4. Jump to next day 14:00 UTC (5.5h after 08:30 morning slot -> > 4h catch-up window): stale morning slot skipped!
    now = Date.parse('2026-06-16T14:00:00Z');
    ctx.use('proactivity').submit({
      dedupKey: 'day2-item-1',
      sourceKind: 'system',
      sourceId: 'd2-1',
      urgency: 'digest',
      title: 'Day 2 finding',
      body: 'Something new on day 2',
    });
    const staleSkip = await ctx.use('proactivity').drainDue();
    assert.equal(staleSkip.length, 0, 'stale morning slot > 4h past scheduled time must be skipped');
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 1);

    // 5. At 19:05 UTC: evening slot fires within 4h window and delivers day 2 digest!
    now = Date.parse('2026-06-16T19:05:00Z');
    const eveningRun = await ctx.use('proactivity').drainDue();
    assert.equal(eveningRun.length, 1);
    assert.equal(eveningRun[0]!.kind, 'evening');
    assert.equal(eveningRun[0]!.slotKey, 'evening:2026-06-16');
    assert.equal(eveningRun[0]!.outcome, 'delivered');
  } finally {
    await core.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('module isolation: no cross-module SQLite reads in automations or proactivity, and pulse has no quiet_hours table', async () => {
  const runnerHelpers = await readFile(
    join(import.meta.dirname, '../automations/runner-helpers.ts'),
    'utf8',
  );
  assert.ok(!runnerHelpers.includes('pulse.sqlite'), 'automations must never open pulse.sqlite');
  assert.ok(!runnerHelpers.includes('readPulseQuietHours'), 'readPulseQuietHours must be deleted');

  const remindersSrc = await readFile(join(import.meta.dirname, '../pulse/reminders.ts'), 'utf8');
  assert.ok(!remindersSrc.includes('TABLE IF NOT EXISTS quiet_hours') && !remindersSrc.includes('FROM quiet_hours'), 'pulse reminders must not define quiet_hours table');

  for (const file of ['index.ts', 'store.ts', 'store-helpers.ts', 'policy.ts', 'gate.ts', 'briefing.ts', 'briefing-helpers.ts', 'briefing-collect.ts', 'tools.ts', 'schema.ts', 'time.ts']) {
    const src = await readFile(join(import.meta.dirname, file), 'utf8');
    for (const forbidden of ['pulse.sqlite', 'tasks.sqlite', 'automations.sqlite', 'memory.sqlite']) {
      assert.ok(!src.includes(forbidden), `proactivity/${file} must not open ${forbidden}`);
    }
  }
});
