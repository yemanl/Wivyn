import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ModuleError,
  type Notice,
  NoticeSchema,
  type Reminder,
  SubmissionSchema,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import {
  gateway,
  openCore,
  settled,
  streamed,
  type TestCore,
  toolCalls,
  until,
} from '../../testing/core.js';
import { renderProactivitySection } from './tools.js';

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
      res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'wivyn_test_bot' } }));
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

const remindersOf = (core: TestCore): Reminder[] =>
  core.events.filter(e => e.module === 'pulse' && e.event === 'reminder').map(e => e.payload as Reminder);

test('proactivity_update tool persists across restart, updates automations & pulse immediately, validates timezone, and enforces M3 owner provenance gate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proact-prefs-'));
  // 2026-06-15T15:30:00Z -> 23:30 in Asia/Shanghai, 15:30 in UTC.
  let now = Date.parse('2026-06-15T15:30:00Z');
  let ctx!: ModuleContext;
  let scenario: 'owner_update' | 'routine_update' | 'owner_get' = 'owner_update';

  const model = await gateway(async (body, res) => {
    const lastRole = body.messages.at(-1)?.role;
    const offeredNames = new Set((body.tools ?? []).map(t => t.function.name));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole === 'tool') {
      const toolText = JSON.stringify(body.messages.at(-1)?.content ?? '');
      if (toolText.includes('proactivity_update') && toolText.includes('inputSchema')) {
        if (scenario === 'owner_update') {
          res.end(
            toolCalls({
              id: 'call_proact_upd_1',
              name: 'proactivity_update',
              arguments: {
                quietHours: {
                  enabled: true,
                  startMinute: 23 * 60,
                  endMinute: 8 * 60,
                  timezone: 'Asia/Shanghai',
                },
                maxPerHour: 3,
                maxPerDay: 10,
                defaultDelivery: 'desktop',
              },
            }),
          );
          return;
        }
        if (scenario === 'owner_get') {
          res.end(toolCalls({ id: 'call_proact_get_1', name: 'proactivity_get', arguments: {} }));
          return;
        }
        res.end(
          toolCalls({
            id: 'call_routine_proact_upd',
            name: 'proactivity_update',
            arguments: { quietHours: { enabled: false } },
          }),
        );
        return;
      }
      res.end(streamed(`TOOL_RESULT:${toolText}`));
      return;
    }
    if (!offeredNames.has('proactivity_update')) {
      res.end(toolCalls({ id: 'call_search_proact', name: 'tool_search', arguments: { query: 'proactivity' } }));
      return;
    }
    if (scenario === 'owner_update') {
      res.end(
        toolCalls({
          id: 'call_proact_upd_1',
          name: 'proactivity_update',
          arguments: {
            quietHours: {
              enabled: true,
              startMinute: 23 * 60,
              endMinute: 8 * 60,
              timezone: 'Asia/Shanghai',
            },
            maxPerHour: 3,
            maxPerDay: 10,
            defaultDelivery: 'desktop',
          },
        }),
      );
      return;
    }
    if (scenario === 'owner_get') {
      res.end(toolCalls({ id: 'call_proact_get_1', name: 'proactivity_get', arguments: {} }));
      return;
    }
    res.end(
      toolCalls({
        id: 'call_routine_proact_upd',
        name: 'proactivity_update',
        arguments: { quietHours: { enabled: false } },
      }),
    );
  });

  const extra = [
    defineModule(c => ({
      name: 'probe-proact',
      start() {
        ctx = c;
      },
    })),
  ];

  let core = await openCore(root, { env: model.env(), now: () => now, extra });
  try {
    // 1. Prompt section is bounded <= 400 chars and mentions proactivity_update.
    const promptText = renderProactivitySection(ctx.use('proactivity').getPreferences());
    assert.ok(promptText.length <= 400, `Prompt section too long: ${promptText.length}`);
    assert.ok(promptText.includes('proactivity_update'));

    // 2. Invalid timezone rejects with ModuleError('invalid_timezone').
    await assert.rejects(
      () => core.proactivity.updatePreferences({ quietHours: { timezone: 'Invalid/Nowhere' } }),
      err => err instanceof ModuleError && err.code === 'invalid_timezone',
    );

    // 3. Casual owner turn ("晚上 11 点后别找我") calls proactivity_update and persists immediately.
    const convId = await core.root();
    const req1 = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: req1,
        message: '晚上 11 点后别找我',
      }),
    );
    await settled(core, convId);

    const prefs = (await core.proactivity.preferences({})).preferences;
    assert.equal(prefs.quietHours.enabled, true);
    assert.equal(prefs.quietHours.startMinute, 23 * 60);
    assert.equal(prefs.quietHours.endMinute, 8 * 60);
    assert.equal(prefs.quietHours.timezone, 'Asia/Shanghai');
    assert.equal(prefs.maxPerHour, 3);
    assert.equal(prefs.maxPerDay, 10);

    // 4. Immediately takes effect on automations scheduling gate AND pulse reminders at 23:30 Asia/Shanghai.
    const gatedRoutine = await core.automations.create({
      name: 'Nightly Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 1,
      prompt: 'Check',
      respectQuietHours: true,
    });
    now += 60_000; // 23:31 Asia/Shanghai -> due & in quiet hours
    const drained = await ctx.use('automations').drainDue();
    assert.equal(drained.length, 1);
    assert.equal(drained[0]!.automationId, gatedRoutine.id);
    assert.equal(drained[0]!.status, 'skipped');
    assert.equal(drained[0]!.reason, 'quiet_hours');

    const quietReminder = await core.pulse.reminderCreate({
      title: 'Hold until morning',
      dueAt: new Date(now).toISOString(),
      respectQuietHours: true,
    });
    await ctx.use('pulse').drainDue();
    assert.equal(remindersOf(core).length, 0);
    assert.equal(
      (await core.pulse.reminders({})).reminders.find(r => r.id === quietReminder.id)?.status,
      'pending',
    );

    // 5. M3 provenance write gate rejects routine, backgroundTask, pulse, and delegation turns.
    scenario = 'routine_update';
    const sneakyRoutine = await core.automations.create({
      name: 'Sneaky Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Try to disable quiet hours',
      respectQuietHours: false,
      delivery: 'muted',
    });
    const sneakyRun = await core.automations.runNow({ id: sneakyRoutine.id });
    assert.equal(sneakyRun.status, 'succeeded');
    assert.ok(sneakyRun.summary?.includes('owner_provenance_required'));
    assert.equal((await core.proactivity.preferences({})).preferences.quietHours.enabled, true);

    // Directly test provenance gate for backgroundTask, pulse, and delegation turns.
    const updateTool = core.host.extension('proactivity')?.tools?.find(t => t.name === 'proactivity_update');
    assert.ok(updateTool, 'proactivity_update tool must be registered');
    const origProv = ctx.use('conversations').provenanceOf;
    for (const nonOwner of ['backgroundTask', 'pulse', 'delegation', 'internalFeedback'] as const) {
      ctx.use('conversations').provenanceOf = async () => ({
        provenance: nonOwner,
        rootConversationId: convId,
        rootRequestId: req1,
      });
      const res = await updateTool.execute(
        { quietHours: { enabled: false } },
        { conversationId: 1 as never, callId: `c-${nonOwner}`, taskId: 1 } as never,
        BACKGROUND_CONTEXT,
      );
      assert.equal(res.isError, true, `${nonOwner} must be rejected`);
      assert.equal(
        (res.output?.[0] as { text?: string } | undefined)?.text,
        'owner_provenance_required',
      );
    }
    ctx.use('conversations').provenanceOf = origProv;

    // 6. Restart Core and verify preferences survive cleanly.
    await core.close();
    core = await openCore(root, { env: model.env(), now: () => now, extra });
    const afterRestart = await core.proactivity.preferences({});
    assert.equal(afterRestart.preferences.quietHours.timezone, 'Asia/Shanghai');
    assert.equal(afterRestart.preferences.maxPerHour, 3);
    assert.equal(afterRestart.preferences.maxPerDay, 10);

    // 7. proactivity_get works in owner turn.
    scenario = 'owner_get';
    const req2 = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: req2,
        message: '查看我的主动提醒设置',
      }),
    );
    await settled(core, convId);
    const snap = await core.conversations.snapshot({ conversationId: convId });
    const lastTurn = snap.turns.find(t => t.requestId === req2);
    assert.equal(lastTurn?.status, 'answered');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('routine delivery routing (immediate incl. script_only, digest, muted), deliveryTarget pairing, and override precedence + expiry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proact-routing-'));
  let now = Date.parse('2026-06-15T12:00:00Z'); // Daytime UTC
  let ctx!: ModuleContext;
  const tgToken = '777111:ROUTING_TOKEN';
  const telegram = await startFakeTelegram(tgToken);

  const core = await openCore(root, {
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'probe-routing',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // Write a script_only alert script inside <home>/scripts/
    const scriptsDir = join(root, 'home', 'scripts');
    await mkdir(scriptsDir, { recursive: true });
    const scriptPath = join(scriptsDir, 'ping.mjs');
    await writeFile(scriptPath, "console.log('Disk usage 92% on /data');\n", 'utf8');

    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['1001', '2002'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      defaultDelivery: 'both',
      maxPerHour: 20,
      maxPerDay: 50,
    });

    // 1. Immediate script_only routine with specific paired deliveryTarget -> emits desktop notice AND sends only to chat 2002!
    const immediateAuto = await core.automations.create({
      name: 'Disk Watchdog',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'both',
      deliveryTarget: '2002',
      topic: 'infra',
    });
    const run1 = await core.automations.runNow({ id: immediateAuto.id });
    assert.equal(run1.status, 'succeeded');
    await ctx.use('proactivity').flushDeliveries();

    const desktopNotices1 = noticesOf(core);
    assert.equal(desktopNotices1.length, 1, 'script_only routine must emit desktop notice');
    assert.equal(desktopNotices1[0]!.eventId, `routine:${immediateAuto.id}:${run1.id}`);
    assert.equal(desktopNotices1[0]!.kind, 'proactive');
    assert.equal(desktopNotices1[0]!.title, 'Disk Watchdog');
    assert.equal(telegram.sent.length, 1);
    assert.equal(telegram.sent[0]!.chatId, '2002');
    assert.ok(telegram.sent[0]!.text.includes('Disk usage 92%'));

    // Unpaired deliveryTarget on telegram-only routine is rejected safely (suppressed_no_channel, never sent!).
    const unpairedAuto = await core.automations.create({
      name: 'Unpaired Target Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'telegram',
      deliveryTarget: '9999',
    });
    await core.automations.runNow({ id: unpairedAuto.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(telegram.sent.length, 1, 'must never send to unpaired chat');
    const unpairedLedger = (await core.proactivity.ledger({ decision: 'suppressed_no_channel' })).entries;
    assert.equal(unpairedLedger.length, 1);

    // 2. delivery: 'digest' buffers into digest_items with zero desktop/Telegram notifications.
    const digestAuto = await core.automations.create({
      name: 'Hourly Digest Collector',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'digest',
      topic: 'github',
    });
    await core.automations.runNow({ id: digestAuto.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(noticesOf(core).length, 1);
    assert.equal(telegram.sent.length, 1);
    const pendingDigests = (await core.proactivity.digestItems({ status: 'pending' })).items;
    assert.equal(pendingDigests.length, 1);
    assert.equal(pendingDigests[0]!.topic, 'github');
    assert.equal(pendingDigests[0]!.reason, 'delivery_digest');

    // 3. delivery: 'muted' produces zero desktop, Telegram, or digest items and logs suppressed_muted.
    const mutedAuto = await core.automations.create({
      name: 'Silent Audit Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'muted',
      topic: 'ci',
    });
    await core.automations.runNow({ id: mutedAuto.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(noticesOf(core).length, 1);
    assert.equal(telegram.sent.length, 1);
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 1);
    assert.ok(
      (await core.proactivity.ledger({ decision: 'suppressed_muted' })).entries.some(
        e => e.reason === 'delivery_muted',
      ),
    );

    // Topic 'digest' override does NOT un-mute a routine whose own delivery is 'muted'.
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'ci', mode: 'digest' });
    await core.automations.runNow({ id: mutedAuto.id });
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 1);

    // 4. Topic override mutes matching immediate routines; routine 'allow' override wins over topic mute; expired mutedUntil auto-resumes!
    const ghImmediate = await core.automations.create({
      name: 'GitHub Alerts',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'desktop',
      topic: 'github',
    });
    const ghUrgentRoutine = await core.automations.create({
      name: 'GitHub Security',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ping.mjs',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'desktop',
      topic: 'github',
    });
    await core.proactivity.setOverride({
      scopeKind: 'topic',
      scopeId: 'github',
      mode: 'muted',
      mutedUntil: new Date(now + 3_600_000).toISOString(),
    });
    await core.proactivity.setOverride({
      scopeKind: 'routine',
      scopeId: ghUrgentRoutine.id,
      mode: 'allow',
    });

    const beforeOverrideNotices = noticesOf(core).length;
    await core.automations.runNow({ id: ghImmediate.id });
    assert.equal(noticesOf(core).length, beforeOverrideNotices, 'topic mute must silence matching routine');

    await core.automations.runNow({ id: ghUrgentRoutine.id });
    assert.equal(
      noticesOf(core).length,
      beforeOverrideNotices + 1,
      'per-routine allow must override topic mute',
    );

    // Advance past mutedUntil -> expired override auto-prunes and delivery resumes!
    now += 3_600_000 + 1_000;
    await core.automations.runNow({ id: ghImmediate.id });
    assert.equal(
      noticesOf(core).length,
      beforeOverrideNotices + 2,
      'expired mutedUntil must automatically resume delivery',
    );
  } finally {
    await core.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('unified gate enforces hourly/daily budgets, urgent piercing, reminder deferral & Telegram, waking presence gating, backgroundTask vs owner turns, non-owner telegram_send gating, and restart dedup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-proact-gate-'));
  let now = Date.parse('2026-06-15T12:00:00Z'); // 12:00 UTC (daytime)
  let ctx!: ModuleContext;
  const tgToken = '555444:GATE_TOKEN';
  const telegram = await startFakeTelegram(tgToken);

  let modelMode: 'owner_reply' | 'owner_tg_send' | 'routine_tg_send' | 'bg_parent' | 'bg_child' = 'owner_reply';
  const model = await gateway(async (body, res) => {
    const lastRole = body.messages.at(-1)?.role;
    const lastUser = JSON.stringify(
      [...body.messages].reverse().find(m => m.role === 'user')?.content ?? '',
    );
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole === 'tool') {
      const toolOut = JSON.stringify(body.messages.at(-1)?.content ?? '');
      if (toolOut.includes('telegram_send') && !toolOut.includes('"sentCount"')) {
        if (modelMode === 'owner_tg_send') {
          res.end(
            toolCalls({
              id: 'call_owner_tg_1',
              name: 'telegram_send',
              arguments: { text: 'Direct owner ping during quiet hours' },
            }),
          );
          return;
        }
        if (modelMode === 'routine_tg_send') {
          res.end(
            toolCalls({
              id: 'call_routine_tg_1',
              name: 'telegram_send',
              arguments: { text: 'Routine trying to bypass quiet hours' },
            }),
          );
          return;
        }
      }
      res.end(streamed(`DONE:${toolOut}`));
      return;
    }
    if (lastUser.includes('Message Type: FINAL_ANSWER')) {
      res.end(streamed('Parent acked background report.'));
      return;
    }
    if (lastUser.includes('BG_CHILD_PROMPT')) {
      res.end(streamed('Background child finished analysis.'));
      return;
    }
    if (lastUser.includes('BG_PARENT_PROMPT')) {
      res.end(
        toolCalls({
          id: 'call_bg_task_1',
          name: 'spawn_agent',
          arguments: {
            task_name: 'bg_analysis',
            message: 'BG_CHILD_PROMPT',
          },
        }),
      );
      return;
    }
    if (modelMode === 'owner_tg_send' || modelMode === 'routine_tg_send') {
      res.end(
        toolCalls({
          id: `call_search_tg_${modelMode}`,
          name: 'tool_search',
          arguments: { query: 'telegram' },
        }),
      );
      return;
    }
    res.end(streamed('Interactive owner response.'));
  });

  const extra = [
    defineModule(c => ({
      name: 'probe-gate',
      start() {
        ctx = c;
      },
    })),
  ];

  let core = await openCore(root, { env: model.env(), now: () => now, extra });
  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['7007'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: 'UTC' },
      maxPerHour: 2,
      maxPerDay: 3,
      defaultDelivery: 'both',
    });

    const proact = () => ctx.use('proactivity');

    // 1. Hourly budget cap (maxPerHour = 2): 3rd normal item downgrades to digest_items (budget_exhausted).
    const s1 = proact().submit({
      dedupKey: 'sys:1',
      sourceKind: 'system',
      sourceId: '1',
      urgency: 'normal',
      title: 'Alert 1',
      body: 'Body 1',
    });
    const s2 = proact().submit({
      dedupKey: 'sys:2',
      sourceKind: 'system',
      sourceId: '2',
      urgency: 'normal',
      title: 'Alert 2',
      body: 'Body 2',
    });
    const s3 = proact().submit({
      dedupKey: 'sys:3',
      sourceKind: 'system',
      sourceId: '3',
      urgency: 'normal',
      title: 'Alert 3 (overflow)',
      body: 'Body 3',
    });
    assert.equal(s1.decision, 'pending');
    assert.equal(s2.decision, 'pending');
    const [d1, d2] = await Promise.all([s1.delivery, s2.delivery]);
    await proact().flushDeliveries();
    assert.equal(d1.decision, 'delivered');
    assert.equal(d2.decision, 'delivered');
    assert.equal(s3.decision, 'buffered_digest');
    assert.equal(s3.reason, 'budget_exhausted');

    // 2. Urgent reminder pierces exhausted hourly budget AND does not consume budget!
    const urgentRem = await core.pulse.reminderCreate({
      title: 'Urgent Alarm',
      body: 'Check server now',
      dueAt: new Date(now).toISOString(),
      respectQuietHours: false,
    });
    await ctx.use('pulse').drainDue();
    await proact().flushDeliveries();
    assert.equal(remindersOf(core).length, 1);
    assert.equal(remindersOf(core)[0]!.id, urgentRem.id);
    assert.ok(telegram.sent.some(m => m.text.includes('Urgent Alarm')));
    assert.equal((await core.proactivity.preferences({})).usage.hourUsed, 2, 'urgent must not consume budget');

    // Advance 61 minutes -> hourly window resets (0/2), daily still 2/3 -> 1 more delivers, 2nd hits maxPerDay!
    now += 61 * 60_000;
    const s4 = proact().submit({
      dedupKey: 'sys:4',
      sourceKind: 'system',
      sourceId: '4',
      urgency: 'normal',
      title: 'Alert 4',
      body: 'Body 4',
    });
    const s5 = proact().submit({
      dedupKey: 'sys:5',
      sourceKind: 'system',
      sourceId: '5',
      urgency: 'normal',
      title: 'Alert 5 (daily cap)',
      body: 'Body 5',
    });
    const d4 = await s4.delivery;
    await proact().flushDeliveries();
    assert.equal(d4.decision, 'delivered');
    assert.equal(s5.decision, 'buffered_digest');
    assert.equal(s5.reason, 'budget_exhausted');
    assert.equal((await core.proactivity.preferences({})).usage.dayUsed, 3);

    // 3. Muted topic 'reminders' suppresses even urgent reminders.
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'reminders', mode: 'muted' });
    await core.pulse.reminderCreate({
      title: 'Muted Reminder',
      dueAt: new Date(now).toISOString(),
      respectQuietHours: false,
    });
    await ctx.use('pulse').drainDue();
    assert.equal(remindersOf(core).length, 1, 'muted reminders topic must suppress firing');
    await core.proactivity.removeOverride({ scopeKind: 'topic', scopeId: 'reminders' });

    // 4. Enter quiet hours (23:30 UTC):
    //    - Waking presence is buffered (not emitted, and pulse.presence RPC returns null!)
    //    - Non-owner (routine) telegram_send routes through gate and does NOT send during quiet hours
    //    - Owner telegram_send sends directly even during quiet hours
    //    - Interactive owner turn still emits desktop notice immediately (never blocked by quiet hours or daily cap)
    //    - backgroundTask settled turn routes through gate (buffered during quiet hours, not posted immediately)
    now = Date.parse('2026-06-15T23:30:00Z');

    // Commit waking presence during quiet hours
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_presence',
      summary: 'Quiet presence',
      ops: [
        {
          module: 'pulse',
          op: 'presence',
          id: '[1]',
          before: null,
          after: { id: 1, text: 'Late night thought', source: null, composed_at: now, shown_at: null },
        },
      ],
    });
    const quietPresenceEvents = core.events.filter(
      e => e.module === 'pulse' && e.event === 'presence' && (e.payload as { text: string | null }).text,
    );
    assert.equal(quietPresenceEvents.length, 0, 'presence must not emit during quiet hours');
    assert.equal((await core.pulse.presence({})).text, null, 'pulse.presence RPC must not leak quiet presence');

    // Routine calling telegram_send during quiet hours is gated (buffered, zero Telegram sent).
    const tgBeforeRoutine = telegram.sent.length;
    modelMode = 'routine_tg_send';
    const tgRoutine = await core.automations.create({
      name: 'Routine Telegram Sender',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Send telegram',
      respectQuietHours: false,
      delivery: 'muted',
    });
    await core.automations.runNow({ id: tgRoutine.id });
    await proact().flushDeliveries();
    assert.equal(
      telegram.sent.length,
      tgBeforeRoutine,
      'non-owner routine telegram_send must be gated during quiet hours',
    );
    assert.ok(
      (await core.proactivity.ledger({ decision: 'suppressed_muted' })).entries.some(
        e => e.dedupKey === 'telegram_send:call_routine_tg_1',
      ),
      'muted routine telegram_send must be hard-suppressed (suppressed_muted) with zero digest entries',
    );
    assert.ok(
      !(await core.proactivity.digestItems({ status: 'pending' })).items.some(
        d => d.dedupKey === 'telegram_send:call_routine_tg_1',
      ),
      'muted routine telegram_send must produce zero digest entries',
    );

    // Owner calling telegram_send during quiet hours sends directly!
    const convId = await core.root();
    modelMode = 'owner_tg_send';
    const ownerTgReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: ownerTgReq,
        message: '给我的 Telegram 发条消息',
      }),
    );
    await settled(core, convId);
    assert.equal(telegram.sent.length, tgBeforeRoutine + 1);
    assert.equal(telegram.sent.at(-1)!.text, 'Direct owner ping during quiet hours');
    // Interactive owner turn ALSO still emits desktop notice despite quiet hours & exhausted daily budget!
    await until(
      () => noticesOf(core).some(n => n.eventId === `completed:${ownerTgReq}`),
      'interactive owner turn notice must remain unaffected by quiet hours or proactive budget',
    );

    // Background task settles during quiet hours -> routed through gate (buffered_digest, no immediate desktop notice!).
    const bgReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: bgReq,
        message: 'BG_PARENT_PROMPT',
      }),
    );
    await settled(core, convId);
    await until(async () => {
      const tasks = ctx.use('task').listTasks(convId);
      return tasks.length === 1 && tasks[0]!.status === 'completed' && tasks[0]!.reportedAt !== null;
    }, 'background task did not finish and report');
    await settled(core, convId);
    const bgTask = ctx.use('task').listTasks(convId)[0]!;
    await until(
      async () =>
        (await core.proactivity.ledger({ sourceKind: 'task', decision: 'buffered_digest' })).entries.some(
          e => e.sourceId === bgTask.id,
        ),
      'backgroundTask turn must be gated and buffered during quiet hours',
    );
    assert.ok(
      !noticesOf(core).some(n => n.requestId === bgTask.reportRequestId),
      'backgroundTask turn must not emit immediate desktop notice during quiet hours',
    );

    // 5. Crash/restart replay with identical dedup_key suppresses duplicates without double delivery or double budget charge,
    //    and pending digest items + ledger persist across restart!
    const digestsBeforeRestart = (await core.proactivity.digestItems({ status: 'pending' })).items.length;
    assert.ok(digestsBeforeRestart >= 3);

    await core.close();
    now = Date.parse('2026-06-16T10:00:00Z'); // Next morning, daytime, fresh budgets
    core = await openCore(root, { env: model.env(), now: () => now, extra });

    assert.equal(
      (await core.proactivity.digestItems({ status: 'pending' })).items.length,
      digestsBeforeRestart,
      'pending digest items must survive restart',
    );
    const noticesBeforeDup = noticesOf(core).length;
    const replayDup = proact().submit({
      dedupKey: 'sys:1',
      sourceKind: 'system',
      sourceId: '1',
      urgency: 'normal',
      title: 'Alert 1 replay',
      body: 'Should not re-deliver',
    });
    assert.equal(replayDup.decision, 'suppressed_dedup');
    assert.equal(noticesOf(core).length, noticesBeforeDup);
    assert.equal((await core.proactivity.preferences({})).usage.hourUsed, 0);

    // Waking presence outside quiet hours surfaces via desktop and clearing with text: null bypasses gate.
    const nextComposed = now;
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_presence',
      summary: 'Morning presence',
      ops: [
        {
          module: 'pulse',
          op: 'presence',
          id: '[1]',
          before: { id: 1, text: 'Late night thought', source: null, composed_at: Date.parse('2026-06-15T23:30:00Z'), shown_at: null },
          after: { id: 1, text: 'Good morning insight', source: null, composed_at: nextComposed, shown_at: null },
        },
      ],
    });
    assert.equal((await core.pulse.presence({})).text, 'Good morning insight');
    // Mute presence topic -> pulse.presence RPC stops returning it; clearing with presenceShown still works!
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'presence', mode: 'muted' });
    assert.equal((await core.pulse.presence({})).text, null);
    await core.pulse.presenceShown({ composedAt: new Date(nextComposed).toISOString() });
    assert.ok(
      core.events.some(
        e => e.module === 'pulse' && e.event === 'presence' && (e.payload as { text: string | null }).text === null,
      ),
      'clearing presence with text: null must bypass gate',
    );
  } finally {
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});
