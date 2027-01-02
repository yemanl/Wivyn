import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { startConfigurableTelegram } from './telegram-fixture.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { type Notice, NoticeSchema, type Reminder } from '@wivyn/protocol';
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

const noticesOf = (core: TestCore): Notice[] =>
  core.events
    .filter(e => e.module === 'notifications' && e.event === 'posted')
    .map(e => NoticeSchema.parse(e.payload));

const remindersOf = (core: TestCore): Reminder[] =>
  core.events
    .filter(e => e.module === 'pulse' && e.event === 'reminder')
    .map(e => e.payload as Reminder);

test('H1 + M4 + M6: muted routines never resurface in briefings, digest overflow/expiry never duplicates or resurrects, and silent checks preserve routine reactivations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fix-h1-m4-m6-'));
  let now = Date.parse('2026-06-15T10:00:00Z');
  let ctx!: ModuleContext;
  const extra = [
    defineModule(c => ({
      name: 'probe-h1',
      start() {
        ctx = c;
      },
    })),
  ];
  const scriptsDir = join(root, 'scripts');
  await mkdir(scriptsDir, { recursive: true });
  await writeFile(join(scriptsDir, 'ok.mjs'), 'console.log("Routine ok output");\n', 'utf8');
  await writeFile(join(scriptsDir, 'fail.mjs'), 'console.error("Boom"); process.exit(1);\n', 'utf8');

  const core = await openCore(root, { now: () => now, extra });
  try {
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      defaultDelivery: 'desktop',
    });

    // H1: Muted routine (succeeded + failed + maxRuns deactivation) and topic-muted routine must stay completely silent in briefings.
    const mutedOk = await core.automations.create({
      name: 'Muted Succeeded Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      respectQuietHours: false,
      delivery: 'muted',
    });
    const mutedFailBounded = await core.automations.create({
      name: 'Muted Failed Bounded',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'fail.mjs',
      respectQuietHours: false,
      maxRuns: 1,
      delivery: 'muted',
    });
    const topicMutedRoutine = await core.automations.create({
      name: 'Topic Muted CI',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      respectQuietHours: false,
      maxRuns: 1,
      delivery: 'immediate',
      topic: 'ci',
    });
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'ci', mode: 'muted' });

    await core.automations.runNow({ id: mutedOk.id });
    await core.automations.runNow({ id: mutedFailBounded.id });
    await core.automations.runNow({ id: topicMutedRoutine.id });
    await ctx.use('proactivity').flushDeliveries();

    const h1Brief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(h1Brief.outcome, 'silent_no_changes', 'muted routines & their deactivations must never surface in briefings');
    assert.equal(h1Brief.routineChangeCount, 0);
    assert.equal(h1Brief.digestItemCount, 0);

    // Also verify a previously buffered digest item is suppressed if its topic is later muted.
    const digestJob = await core.automations.create({
      name: 'Digest Later Muted',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      respectQuietHours: false,
      delivery: 'digest',
      topic: 'alerts',
    });
    await core.automations.runNow({ id: digestJob.id });
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'alerts', mode: 'muted' });
    const mutedDigestBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(mutedDigestBrief.outcome, 'silent_no_changes');
    await core.proactivity.removeOverride({ scopeKind: 'topic', scopeId: 'alerts' });
    const unmutedBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(unmutedBrief.outcome, 'delivered');
    assert.equal(unmutedBrief.digestItemCount, 1);

    // M4: 52 digest-routed routine runs -> briefing 1 shows first batch in Digest and ZERO in routineRuns;
    //     subsequent briefing shows remaining digest items ONCE; expired digest item never resurrects in routineRuns.
    const bulkDigest = await core.automations.create({
      name: 'Bulk Digest Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      respectQuietHours: false,
      delivery: 'digest',
      topic: 'bulk',
    });
    for (let i = 0; i < 52; i++) {
      now += 100;
      await core.automations.runNow({ id: bulkDigest.id });
    }
    const seenDigestIds = new Set<string>();
    for (let round = 0; round < 5; round++) {
      now += 1_000;
      const b = await core.proactivity.generateBriefing({ deliver: true });
      if (b.outcome === 'silent_no_changes') break;
      assert.equal(b.outcome, 'delivered');
      assert.equal(b.sections?.routineRuns.length ?? 0, 0, 'digest-routed overflow runs must never duplicate in routineRuns');
      for (const item of b.sections?.digestItems ?? []) {
        assert.ok(!seenDigestIds.has(item.id), `digest item ${item.id} duplicated across briefings`);
        seenDigestIds.add(item.id);
      }
    }
    assert.equal(seenDigestIds.size, 52, 'all 52 digest items must be delivered exactly once across briefings');

    // M4 expiration: digest item older than 7 days expires and must NEVER resurrect in routineRuns!
    now += 1_000;
    await core.automations.runNow({ id: bulkDigest.id });
    now += 8 * 86_400_000; // > 7 days later
    const afterExpiryBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(afterExpiryBrief.outcome, 'silent_no_changes', 'expired digest item must not resurrect in routineRuns');
    assert.equal((await core.proactivity.digestItems({ status: 'expired' })).items.length, 1);

    // M6: Routine hits max_runs_reached -> briefed -> owner re-enables -> silent briefing runs ->
    //     routine hits max_runs_reached a second time -> second deactivation MUST be reported!
    now += 1_000;
    const bounded = await core.automations.create({
      name: 'Reactivated Bounded Job',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      respectQuietHours: false,
      maxRuns: 1,
      delivery: 'immediate',
    });
    await core.automations.runNow({ id: bounded.id });
    const firstDeactBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(firstDeactBrief.outcome, 'delivered');
    assert.ok(firstDeactBrief.sections?.routineDeactivations.some(d => d.automationId === bounded.id));

    // Re-enable with maxRuns: 2 (note: runCount is currently 1, so 1 more run will deactivate it again).
    now += 5_000;
    await core.automations.update({ id: bounded.id, enabled: true });
    const silentIntermediate = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(silentIntermediate.outcome, 'silent_no_changes');

    // Trigger 2nd run -> hits max_runs_reached again!
    now += 5_000;
    await core.automations.runNow({ id: bounded.id });
    const secondDeactBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(secondDeactBrief.outcome, 'delivered', 'second deactivation after reactivation must be reported');
    assert.ok(
      secondDeactBrief.sections?.routineDeactivations.some(d => d.automationId === bounded.id),
      'second max_runs_reached deactivation must appear after silent reactivation check',
    );
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H2 + H3 + M1 + M7: routine telegram_send enforces routing/target/mute/desktop-only/fail-closed & accurate failure reporting; non-owner briefing_generate, reminder_set, waiting_ask are gated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fix-h2-h3-m1-m7-'));
  const now = Date.parse('2026-06-15T14:00:00Z'); // Daytime UTC
  let ctx!: ModuleContext;
  const tgToken = '777888:FIX_TOKEN';
  const failingChats = new Set<string>();
  const telegram = await startConfigurableTelegram(tgToken, chatId => failingChats.has(chatId));

  let routineToolToCall:
    | 'tg_send'
    | 'briefing_generate'
    | 'reminder_set'
    | 'ask_owner' = 'tg_send';
  let callSeq = 0;
  let lastToolOutputText = '';

  const model = await gateway(async (body, res) => {
    const lastRole = body.messages.at(-1)?.role;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole === 'tool') {
      const toolOut = JSON.stringify(body.messages.at(-1)?.content ?? '');
      if (routineToolToCall === 'tg_send' && toolOut.includes('telegram_send') && !toolOut.includes('"gated"')) {
        res.end(
          toolCalls({
            id: `call_tg_${callSeq}`,
            name: 'telegram_send',
            arguments: { text: `Routine telegram #${callSeq}` },
          }),
        );
        return;
      }
      if (routineToolToCall === 'briefing_generate' && toolOut.includes('briefing_generate') && toolOut.includes('inputSchema')) {
        res.end(
          toolCalls({
            id: `call_brief_${callSeq}`,
            name: 'briefing_generate',
            arguments: { deliver: false },
          }),
        );
        return;
      }
      if (routineToolToCall === 'reminder_set' && toolOut.includes('reminder_set') && toolOut.includes('inputSchema')) {
        res.end(
          toolCalls({
            id: `call_rem_${callSeq}`,
            name: 'reminder_set',
            arguments: { title: 'Unauthorized routine alarm', delayMinutes: 5 },
          }),
        );
        return;
      }
      lastToolOutputText = toolOut;
      res.end(streamed('Routine finished after tool call.'));
      return;
    }
    callSeq += 1;
    if (routineToolToCall === 'tg_send') {
      res.end(
        toolCalls({
          id: `call_search_tg_${callSeq}`,
          name: 'tool_search',
          arguments: { query: 'telegram' },
        }),
      );
      return;
    }
    if (routineToolToCall === 'briefing_generate') {
      const offered = new Set((body.tools ?? []).map(t => t.function.name));
      if (!offered.has('briefing_generate')) {
        res.end(toolCalls({ id: `call_search_brief_${callSeq}`, name: 'tool_search', arguments: { query: 'briefing' } }));
        return;
      }
      res.end(
        toolCalls({
          id: `call_brief_${callSeq}`,
          name: 'briefing_generate',
          arguments: { deliver: false },
        }),
      );
      return;
    }
    if (routineToolToCall === 'reminder_set') {
      const offered = new Set((body.tools ?? []).map(t => t.function.name));
      if (!offered.has('reminder_set')) {
        res.end(toolCalls({ id: `call_search_rem_${callSeq}`, name: 'tool_search', arguments: { query: 'reminder' } }));
        return;
      }
      res.end(
        toolCalls({
          id: `call_rem_${callSeq}`,
          name: 'reminder_set',
          arguments: { title: 'Unauthorized routine alarm', delayMinutes: 5 },
        }),
      );
      return;
    }
    if (routineToolToCall === 'ask_owner') {
      res.end(
        toolCalls({
          id: `call_ask_${callSeq}`,
          name: 'ask_owner',
          arguments: { question: 'Need input from routine?' },
        }),
      );
      return;
    }
    res.end(streamed('ok'));
  });

  const extra = [
    defineModule(c => ({
      name: 'probe-h2',
      start() {
        ctx = c;
      },
    })),
  ];

  const core = await openCore(root, { env: model.env(), now: () => now, extra });
  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['chatA', 'chatB'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      maxPerHour: 50,
      maxPerDay: 100,
      defaultDelivery: 'both',
    });

    // H2a: Digest-only routine calling telegram_send outside quiet hours -> buffered_digest (preserving target), ZERO immediate Telegram!
    routineToolToCall = 'tg_send';
    const digestRoutine = await core.automations.create({
      name: 'Digest Targeted Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Send update',
      respectQuietHours: false,
      delivery: 'digest',
      deliveryChannel: 'telegram',
      deliveryTarget: 'chatA',
      topic: 'ops',
    });
    await core.automations.runNow({ id: digestRoutine.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(telegram.sent.length, 0, 'digest routine telegram_send must NOT send immediately');
    const bufferedItem = (await core.proactivity.digestItems({ status: 'pending' })).items.find(
      d => d.dedupKey === `telegram_send:call_tg_${callSeq}`,
    );
    assert.ok(bufferedItem, 'digest routine telegram_send must enter digest_items');
    assert.equal(bufferedItem.deliveryChannel, 'telegram');
    assert.equal(bufferedItem.deliveryTarget, 'chatA');

    // H2b: Routine targeted to chatA calling telegram_send outside quiet hours -> ONLY chatA receives it, NEVER chatB!
    const targetedRoutine = await core.automations.create({
      name: 'ChatA Only Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Send chatA update',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'telegram',
      deliveryTarget: 'chatA',
    });
    await core.automations.runNow({ id: targetedRoutine.id });
    await ctx.use('proactivity').flushDeliveries();
    const sentToA = telegram.sent.filter(m => m.text.includes(`Routine telegram #${callSeq}`));
    assert.equal(sentToA.length, 1);
    assert.equal(sentToA[0]!.chatId, 'chatA', 'targeted routine telegram_send must ONLY reach chatA');

    // H2c: Desktop-only routine calling telegram_send -> suppressed_no_channel (zero Telegram, zero extra desktop notice)!
    const tgBeforeDesk = telegram.sent.length;
    const deskRoutine = await core.automations.create({
      name: 'Desktop Only Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Try telegram',
      respectQuietHours: false,
      delivery: 'immediate',
      deliveryChannel: 'desktop',
    });
    await core.automations.runNow({ id: deskRoutine.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(telegram.sent.length, tgBeforeDesk, 'desktop-only routine must NOT send to Telegram');
    assert.ok(
      (await core.proactivity.ledger({ decision: 'suppressed_no_channel' })).entries.some(
        e => e.dedupKey === `telegram_send:call_tg_${callSeq}`,
      ),
    );

    // M7a: Gated telegram_send when Telegram fails (HTTP 500) -> tool output reports ok: false, decision: 'failed', sentCount: 0!
    failingChats.add('chatA');
    await core.automations.runNow({ id: targetedRoutine.id });
    await ctx.use('proactivity').flushDeliveries();
    assert.ok(lastToolOutputText.includes('\\"ok\\":false'), `expected failed ok:false, got ${lastToolOutputText}`);
    assert.ok(lastToolOutputText.includes('\\"decision\\":\\"failed\\"'));
    assert.ok(lastToolOutputText.includes('\\"sentCount\\":0'));
    failingChats.clear();

    // H3a: Non-owner routine calling briefing_generate -> rejected, does NOT consume pending digest!
    const pendingIdsBefore = new Set(
      (await core.proactivity.digestItems({ status: 'pending' })).items.map(d => d.id),
    );
    assert.ok(pendingIdsBefore.size >= 1);
    routineToolToCall = 'briefing_generate';
    await core.automations.runNow({ id: digestRoutine.id });
    assert.ok(lastToolOutputText.includes('owner_provenance_required'), `expected owner_provenance_required, got ${lastToolOutputText}`);
    const pendingIdsAfter = new Set(
      (await core.proactivity.digestItems({ status: 'pending' })).items.map(d => d.id),
    );
    for (const id of pendingIdsBefore) {
      assert.ok(pendingIdsAfter.has(id), 'routine briefing_generate must not consume any owner pending digest item');
    }

    // H3b: Non-owner routine calling reminder_set -> rejected, creates ZERO reminders!
    routineToolToCall = 'reminder_set';
    await core.automations.runNow({ id: digestRoutine.id });
    assert.ok(lastToolOutputText.includes('root_owner_turn_required'), `expected root_owner_turn_required, got ${lastToolOutputText}`);
    assert.equal((await core.pulse.reminders({ includeClosed: true })).reminders.length, 0);

    // M1: Non-owner muted routine invoking ask_owner -> waiting_ask is gated & suppressed (zero waiting_ask notice)!
    const askConvId = await core.root();
    const mutedAskRoutine = await core.automations.create({
      name: 'Muted Ask Routine',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Ask owner',
      conversationId: askConvId,
      respectQuietHours: false,
      delivery: 'muted',
    });
    routineToolToCall = 'ask_owner';
    const askNoticesBefore = noticesOf(core).filter(n => n.kind === 'waiting_ask').length;
    const askRunPromise = core.automations.runNow({ id: mutedAskRoutine.id });
    let askCallId = '';
    await until(async () => {
      const entry = (await core.proactivity.ledger({ decision: 'suppressed_muted' })).entries.find(
        e => e.dedupKey.startsWith('waiting_ask:'),
      );
      if (!entry) return false;
      askCallId = entry.dedupKey.slice('waiting_ask:'.length);
      return Boolean(askCallId);
    }, 'expected muted routine waiting_ask to be suppressed in proactivity ledger');
    assert.equal(
      noticesOf(core).filter(n => n.kind === 'waiting_ask').length,
      askNoticesBefore,
      'muted routine waiting_ask must be suppressed by proactivity gate',
    );
    await core.ask.answer({ conversationId: askConvId, callId: askCallId, answer: 'Proceed' });
    await askRunPromise;
    await ctx.use('proactivity').flushDeliveries();

    // H2d: Unknown provenance (provenanceOf returns undefined) calling telegram_send during quiet hours -> fails closed into gate!
    await core.proactivity.updatePreferences({
      quietHours: { enabled: true, startMinute: 0, endMinute: 23 * 60 + 59, timezone: 'UTC' },
    });
    const tgBeforeUnknown = telegram.sent.length;
    const tgTool = ctx.tool('telegram_send');
    assert.ok(tgTool);
    const unknownCallId = `unknown_prov_${randomUUID().slice(0, 8)}`;
    const unknownRes = await tgTool.execute(
      { text: 'Should be gated when provenance is unknown' },
      { callId: unknownCallId, conversationId: 'unknown-native-id' as never, taskId: 999999 } as never,
      {} as never,
    );
    assert.equal(telegram.sent.length, tgBeforeUnknown, 'H2: unknown provenance telegram_send must NOT bypass quiet hours');
    assert.ok(
      JSON.stringify(unknownRes.output).includes('unresolved_origin'),
      `H2: unknown provenance telegram_send must fail closed into gate, got ${JSON.stringify(unknownRes)}`,
    );
  } finally {
    await core.close();
    await model.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H4 + H5 + M5: recipient-scoped briefing isolation, recoverable Telegram briefing failure, and truncation-free incremental digest batching', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fix-h4-h5-m5-'));
  let now = Date.parse('2026-06-15T01:00:00Z'); // Quiet hours (23:00-08:00 UTC)
  let ctx!: ModuleContext;
  const tgToken = '444555:H4_TOKEN';
  let failTelegram = false;
  const telegram = await startConfigurableTelegram(tgToken, () => failTelegram);
  const extra = [
    defineModule(c => ({
      name: 'probe-h4',
      start() {
        ctx = c;
      },
    })),
  ];

  const core = await openCore(root, { now: () => now, extra });
  try {
    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['chatA', 'chatB'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: 'UTC' },
      defaultDelivery: 'telegram',
      briefings: { morningEnabled: true, morningMinute: 8 * 60 + 30, delivery: 'telegram' },
    });

    const routine = {mode:'script_only',scheduleKind:'interval',intervalMinutes:60,scriptPath:'check.sh'} as const;
    const chatRoutine = await core.automations.create({...routine,name:'chat',deliveryChannel:'telegram',deliveryTarget:'chatA'});
    const desktopRoutine = await core.automations.create({...routine,name:'desktop',deliveryChannel:'desktop',delivery:'digest'});
    // H4: Buffer a chatA-targeted Telegram item and a desktop-only item during quiet hours.
    ctx.use('proactivity').submit({
      dedupKey: 'h4:chatA-only',
      sourceKind: 'routine',
      automationId: chatRoutine.id,
      sourceId: 'rA',
      urgency: 'normal',
      channelOverride: 'telegram',
      deliveryTarget: 'chatA',
      title: 'Private ChatA Finding',
      body: 'Secret update meant strictly for chatA',
    });
    ctx.use('proactivity').submit({
      dedupKey: 'h4:desktop-only',
      sourceKind: 'routine',
      automationId: desktopRoutine.id,
      sourceId: 'rDesk',
      urgency: 'digest',
      channelOverride: 'desktop',
      title: 'Desktop Only Finding',
      body: 'Must never go to Telegram',
    });

    // H5: Advance to 08:45 UTC (morning slot due) while Telegram is DOWN -> briefing fails WITHOUT consuming digest, cursor, or slot!
    now = Date.parse('2026-06-15T08:45:00Z');
    failTelegram = true;
    const failedDrain = await ctx.use('proactivity').drainDue();
    assert.equal(failedDrain.length, 1);
    assert.equal(failedDrain[0]!.outcome, 'failed');
    assert.equal(failedDrain[0]!.slotKey, null, 'failed briefing must not consume scheduled slot_key');
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 2, 'failed briefing must leave digest items pending');

    // Telegram recovers -> drainDue() retries the SAME morning slot!
    failTelegram = false;
    const retriedDrain = await ctx.use('proactivity').drainDue();
    assert.equal(retriedDrain.length, 1);
    assert.equal(retriedDrain[0]!.outcome, 'delivered');
    assert.equal(retriedDrain[0]!.slotKey, 'morning:2026-06-15');

    // H4 verification: chatA got Private ChatA Finding (NOT Desktop Only Finding); chatB got ZERO messages!
    const chatAMsgs = telegram.sent.filter(m => m.chatId === 'chatA');
    const chatBMsgs = telegram.sent.filter(m => m.chatId === 'chatB');
    assert.equal(chatAMsgs.length, 1);
    assert.ok(chatAMsgs[0]!.text.includes('Private ChatA Finding'));
    assert.ok(!chatAMsgs[0]!.text.includes('Desktop Only Finding'), 'desktop-only item must NEVER leak to Telegram');
    assert.equal(chatBMsgs.length, 0, 'chatB must NEVER receive chatA-targeted or desktop-only items');

    // Desktop-only digest item must still be pending (NOT falsely marked included)!
    const stillPending = (await core.proactivity.digestItems({ status: 'pending' })).items;
    assert.equal(stillPending.length, 1);
    assert.equal(stillPending[0]!.dedupKey, 'h4:desktop-only');

    // Switch briefings to desktop -> desktop-only item delivers cleanly now!
    await core.proactivity.updatePreferences({ briefings: { delivery: 'desktop' } });
    const deskBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(deskBrief.outcome, 'delivered');
    assert.ok(deskBrief.renderedText?.includes('Desktop Only Finding'));
    assert.equal((await core.proactivity.digestItems({ status: 'pending' })).items.length, 0);

    // M5: 50 digest items of ~300 chars each on Telegram-only -> each briefing stays <= 4000 chars without truncation
    //     and ONLY marks actually-rendered items included!
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false },
      defaultDelivery: 'telegram',
      briefings: { delivery: 'telegram' },
    });
    for (let i = 1; i <= 50; i++) {
      now += 10;
      ctx.use('proactivity').submit({
        dedupKey: `m5:item:${i}`,
        sourceKind: 'system',
        sourceId: `m5-${i}`,
        topic: 'm5test',
        urgency: 'digest',
        channelOverride: 'telegram',
        title: `Batch Item #${String(i).padStart(2, '0')}`,
        body: `Detailed status update ${i} `.padEnd(260, 'x'),
      });
    }
    const tgBeforeM5 = telegram.sent.length;
    let offset = tgBeforeM5;
    const batchCount = () => {
      const batch = telegram.sent.slice(offset);
      offset = telegram.sent.length;
      const pair = ['chatA','chatB'].map(chat => batch.filter(m => m.chatId === chat).map(m => m.text).join('\n'));
      assert.equal(pair[0], pair[1]);
      assert.ok(pair[0] && pair[0].length <= 4000);
      assert.ok(!pair[0].includes('… (truncated)'));
      return pair[0].match(/Batch Item #/g)!.length;
    };
    const firstM5 = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(firstM5.outcome, 'delivered');
    assert.equal(firstM5.renderedText, null);
    const firstCount = batchCount();
    assert.ok(firstCount >= 10 && firstCount < 50, `expected partial batch, got ${firstCount}`);
    assert.equal(
      (await core.proactivity.digestItems({ status: 'pending' })).items.length,
      50 - firstCount,
      'unrendered items must remain pending',
    );
    // Drain the rest in subsequent briefings until all 50 are presented.
    let deliveredTotal = firstCount;
    for (let step = 0; step < 8; step++) {
      now += 1_000;
      const nextB = await core.proactivity.generateBriefing({ deliver: true });
      if (nextB.outcome === 'silent_no_changes') break;
      assert.equal(nextB.renderedText, null);
      deliveredTotal += batchCount();
    }
    assert.equal(deliveredTotal, 50, 'all 50 items must eventually be delivered without loss');
    for (const chat of ['chatA','chatB']) {
      const texts = telegram.sent.slice(tgBeforeM5).filter(m => m.chatId === chat).map(m => m.text).join(' ');
      assert.deepEqual(texts.match(/Batch Item #\d+/g), Array.from({length:50},(_,i) => `Batch Item #${String(i+1).padStart(2,'0')}`));
    }
  } finally {
    await core.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H6 + M7 partial + M8 + M3 + M9 + M10 + L2: crash-recoverable outbox, partial Telegram retry without dup, interrupted run reconciliation, presence fail-closed, clearDeliveryTarget/clearTopic, pulse sanitization, and quiet_hours drop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fix-h6-m8-l2-'));
  let now = Date.parse('2026-06-15T14:00:00Z');
  let ctx!: ModuleContext;
  const tgToken = '999000:RECOVER_TOKEN';
  const failChats = new Set<string>(['chatB']);
  const telegram = await startConfigurableTelegram(tgToken, cid => failChats.has(cid));
  const extra = [
    defineModule(c => ({
      name: 'probe-h6',
      start() {
        ctx = c;
      },
    })),
  ];

  // L2: Seed a legacy pulse.sqlite at user_version = 25 containing a populated quiet_hours table before first openCore!
  let core = await openCore(root, { now: () => now, extra });
  await core.close();
  const pulseDbPath = join(root, 'data', 'modules', 'pulse', 'pulse.sqlite');
  {
    const pdb = new DatabaseSync(pulseDbPath);
    pdb.exec(
      'CREATE TABLE IF NOT EXISTS quiet_hours(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER, start_minute INTEGER, end_minute INTEGER);',
    );
    pdb.exec('INSERT OR REPLACE INTO quiet_hours VALUES (1, 1, 1380, 480);');
    pdb.exec('PRAGMA user_version=25;');
    pdb.close();
  }

  // Reopen Core: L2 migration #26 must drop quiet_hours cleanly!
  core = await openCore(root, { now: () => now, extra });
  try {
    {
      const pdb = new DatabaseSync(pulseDbPath, { readOnly: true });
      const tbl = pdb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='quiet_hours'")
        .get();
      pdb.close();
      assert.equal(tbl, undefined, 'L2: legacy quiet_hours table must be dropped on pulse open');
    }

    await core.channels.configure({
      enabled: true,
      botToken: tgToken,
      apiBaseUrl: telegram.baseUrl,
      allowedChatIds: ['chatA', 'chatB'],
    });
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      maxPerHour: 20,
      maxPerDay: 50,
      defaultDelivery: 'telegram',
    });

    // M7 partial + H6 crash recovery: chatA succeeds, chatB fails -> chatA recorded, budget NOT released,
    // restart recovery retries ONLY chatB and NEVER duplicates chatA!
    const partialRes = ctx.use('proactivity').submit({
      dedupKey: 'm7:partial-1',
      sourceKind: 'system',
      sourceId: 'p1',
      urgency: 'normal',
      title: 'Partial Delivery Alert',
      body: 'Delivered to A first, then B on recovery',
    });
    const partialOutcome = await partialRes.delivery;
    assert.deepEqual(partialOutcome.deliveredChatIds, ['chatA']);
    assert.deepEqual(partialOutcome.failedChatIds, ['chatB']);
    assert.equal(telegram.sent.filter(m => m.chatId === 'chatA').length, 1);
    assert.equal(telegram.sent.filter(m => m.chatId === 'chatB').length, 0);
    assert.equal((await core.proactivity.preferences({})).usage.hourUsed, 1, 'partial delivery must keep budget charged');

    // Recover chatB and restart Core -> startup recovery retries ONLY chatB!
    failChats.clear();
    await core.close();
    core = await openCore(root, { now: () => now, extra });
    await ctx.use('proactivity').flushDeliveries();
    assert.equal(
      telegram.sent.filter(m => m.chatId === 'chatA' && m.text.includes('Partial Delivery Alert')).length,
      1,
      'chatA must NEVER be duplicated on recovery',
    );
    assert.equal(
      telegram.sent.filter(m => m.chatId === 'chatB' && m.text.includes('Partial Delivery Alert')).length,
      1,
      'chatB must be delivered on startup recovery',
    );
    const settledPartial = (await core.proactivity.ledger({ decision: 'delivered' })).entries.find(
      e => e.dedupKey === 'm7:partial-1',
    );
    assert.ok(settledPartial, 'partial dispatch must settle to delivered once remaining chat succeeds');

    // M9: clearDeliveryTarget & clearTopic work via automations.update protocol & reject conflicting payload.
    const rout = await core.automations.create({
      name: 'Clearable Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      deliveryTarget: 'chatA',
      topic: 'github',
    });
    assert.equal(rout.deliveryTarget, 'chatA');
    assert.equal(rout.topic, 'github');
    await assert.rejects(
      () => core.automations.update({ id: rout.id, clearDeliveryTarget: true, deliveryTarget: 'chatB' }),
      /invalid_update/,
    );
    const cleared = await core.automations.update({
      id: rout.id,
      clearDeliveryTarget: true,
      clearTopic: true,
    });
    assert.equal(cleared.deliveryTarget, null);
    assert.equal(cleared.topic, null);

    // M10: Reminder and presence desktop payloads must be sanitized (no raw Tier A secret!).
    await core.proactivity.updatePreferences({ defaultDelivery: 'desktop' });
    const rawSecret = 'sk-proj-1234567890abcdefghijklmnop';
    const secRem = await core.pulse.reminderCreate({
      title: `Rotate ${rawSecret}`,
      body: `Found secret ${rawSecret} in env`,
      dueAt: new Date(now).toISOString(),
      respectQuietHours: false,
    });
    await ctx.use('pulse').drainDue();
    const firedRem = remindersOf(core).find(r => r.id === secRem.id);
    assert.ok(firedRem, 'reminder must fire on desktop');
    assert.ok(!firedRem.title.includes(rawSecret), 'M10: reminder desktop title must be sanitized');
    assert.ok(!firedRem.body.includes(rawSecret), 'M10: reminder desktop body must be sanitized');

    const presAt = now + 5_000;
    now = presAt;
    await ctx.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_presence',
      summary: 'Clean presence for M3',
      ops: [
        {
          module: 'pulse',
          op: 'presence',
          id: '[1]',
          before: null,
          after: {
            id: 1,
            text: 'Good afternoon check-in',
            source: null,
            composed_at: presAt,
            shown_at: null,
          },
        },
      ],
    });
    const presEvent = core.events
      .filter(e => e.module === 'pulse' && e.event === 'presence')
      .map(e => e.payload as { text: string | null })
      .find(p => p.text !== null);
    assert.equal(presEvent?.text, 'Good afternoon check-in');
    const presRpc = await core.pulse.presence({});
    assert.equal(presRpc.text, 'Good afternoon check-in');
    // M10 presence sanitization: even if pulse.sqlite contains raw secret text, pulse.presence RPC & gate sanitize it!
    {
      const pdb = new DatabaseSync(pulseDbPath);
      pdb.prepare('UPDATE presence SET text = ? WHERE id = 1').run(`Leaked ${rawSecret} in presence`);
      pdb.close();
    }
    const sanitizedPresRpc = await core.pulse.presence({});
    assert.ok(
      sanitizedPresRpc.text && !sanitizedPresRpc.text.includes(rawSecret),
      'M10: presence RPC must sanitize secret material before returning to desktop',
    );
    const gateSanitized = ctx.use('proactivity').submit({
      dedupKey: `presence:m10:${presAt + 1}`,
      sourceKind: 'presence',
      sourceId: String(presAt + 1),
      topic: 'presence',
      urgency: 'normal',
      title: 'Wivyn',
      body: `Presence secret ${rawSecret}`,
    });
    assert.ok(!gateSanitized.sanitizedBody.includes(rawSecret), 'M10: gate submit must return sanitizedBody for presence');
    ctx.use('proactivity').confirmDesktopDelivery(gateSanitized.ledgerId, true);

    // M3: Presence RPC must still surface after a later suppressed_dedup row, AND must fail closed when no ledger exists and delivery is Telegram-only!
    const dupPres = ctx.use('proactivity').submit({
      dedupKey: `presence:${presAt}`,
      sourceKind: 'presence',
      sourceId: String(presAt),
      topic: 'presence',
      urgency: 'normal',
      title: 'Wivyn',
      body: 'Replay presence',
    });
    assert.equal(dupPres.decision, 'suppressed_dedup');
    assert.ok((await core.pulse.presence({})).text, 'M3: later suppressed_dedup row must not hide an approved unshown presence');

    // Now test un-gated presence (no ledger entry) when defaultDelivery is telegram-only -> MUST fail closed!
    await core.proactivity.updatePreferences({ defaultDelivery: 'telegram' });
    const ungatedAt = now + 10_000;
    await core.close();
    {
      const pdb = new DatabaseSync(pulseDbPath);
      pdb.prepare('UPDATE presence SET text = ?, composed_at = ?, shown_at = NULL WHERE id = 1').run(
        'Ungated presence text',
        ungatedAt,
      );
      pdb.close();
    }
    // H6 reminder crash window + M8 interrupted automation run: inject both before reopening Core!
    const proactDbPath = join(root, 'data', 'modules', 'proactivity', 'proactivity.sqlite');
    const autoDbPath = join(root, 'data', 'modules', 'automations', 'automations.sqlite');
    const crashRemId = randomUUID();
    const crashLedgerId = randomUUID();
    {
      const pdb = new DatabaseSync(pulseDbPath);
      pdb.prepare(
        `INSERT INTO reminders(id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at, tool_key)
         VALUES (?, 'Crash Window Reminder', 'Must fire on restart', ?, NULL, 'pending', 0, ?, NULL, NULL)`,
      ).run(crashRemId, now, now);
      pdb.close();

      const prdb = new DatabaseSync(proactDbPath);
      prdb.prepare(
        `INSERT INTO proactive_ledger (
          id, dedup_key, source_kind, source_id, topic, urgency, decision, reason,
          channels_attempted_json, channels_delivered_json, counts_toward_budget,
          conversation_id, request_id, title, body_preview, created_at
        ) VALUES (?, ?, 'reminder', ?, 'reminders', 'urgent', 'pending', 'urgent_pierce', '["desktop"]', '[]', 0, NULL, NULL, 'Crash Window Reminder', 'Must fire on restart', ?)`,
      ).run(crashLedgerId, `reminder:${crashRemId}`, crashRemId, now);
      prdb.prepare(
        `INSERT INTO proactive_dispatches (
          ledger_id, dedup_key, source_kind, source_id, desktop_pending, desktop_delivered,
          desktop_payload_json, telegram_pending_chats_json, telegram_delivered_chats_json,
          telegram_payload_json, counts_toward_budget, created_at, updated_at
        ) VALUES (?, ?, 'reminder', ?, 1, 0, NULL, '[]', '[]', NULL, 0, ?, ?)`,
      ).run(crashLedgerId, `reminder:${crashRemId}`, crashRemId, now, now);
      prdb.close();

      // M8: inject an interrupted running script_only run for rout (immediate -> telegram)!
      const adb = new DatabaseSync(autoDbPath);
      adb.prepare(
        `INSERT INTO automation_runs (id, automation_id, status, started_at, request_id)
         VALUES ('run-interrupted-m8', ?, 'running', ?, NULL)`,
      ).run(rout.id, now - 10_000);
      adb.close();
    }

    now += 20_000;
    core = await openCore(root, { now: () => now, extra });
    await ctx.use('proactivity').flushDeliveries();

    // M3 verification: un-gated presence with defaultDelivery='telegram' returns null!
    assert.equal((await core.pulse.presence({})).text, null, 'M3: un-gated presence must fail closed on telegram-only delivery');

    // M8 verification: interrupted automation run reached proactivity subscriber and was delivered to Telegram!
    assert.deepEqual(telegram.sent.filter(m => m.text.includes('Clearable Routine') &&
      m.text.includes('interrupted_by_restart')).map(m => m.chatId), ['chatA', 'chatB']);

    // H6 verification: crash-window reminder is NOT suppressed by dedup; scan() emits it and transitions ledger to delivered!
    await core.proactivity.updatePreferences({ defaultDelivery: 'desktop' });
    await ctx.use('pulse').drainDue();
    assert.equal(remindersOf(core).filter(r => r.id === crashRemId).length, 1);
    const crashLedgerAfter = (await core.proactivity.ledger({ sourceKind: 'reminder', decision: 'delivered' })).entries.find(
      e => e.id === crashLedgerId,
    );
    assert.ok(crashLedgerAfter, 'H6: crash-window reminder ledger must transition from pending to delivered');
  } finally {
    await core.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('H7 + M2: bounded briefing pagination never loses >50 tasks/facts/deactivations or runs behind >200 silent runs, and backgroundTask reports real task outcome without briefing duplication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fix-h7-m2-'));
  let now = Date.parse('2026-06-15T10:00:00Z');
  let ctx!: ModuleContext;
  const extra = [
    defineModule(c => ({
      name: 'probe-h7',
      start() {
        ctx = c;
      },
    })),
  ];

  // Model that spawns a failing background task whose reporting turn succeeds (M2)!
  let spawned = false;
  const model = await gateway(async (body, res) => {
    const lastRole = body.messages.at(-1)?.role;
    const lastUser = JSON.stringify(
      [...body.messages].reverse().find(m => m.role === 'user')?.content ?? '',
    );
    if (lastUser.includes('FAIL_BG_CHILD')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'child_error' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastRole === 'tool') {
      res.end(streamed('Parent spawned failing background task.'));
      return;
    }
    if (lastUser.includes('SPAWN_FAIL_BG') && !spawned) {
      spawned = true;
      res.end(
        toolCalls({
          id: 'call_bg_fail',
          name: 'spawn_agent',
          arguments: {
            task_name: 'fail_bg_child',
            message: 'FAIL_BG_CHILD',
          },
        }),
      );
      return;
    }
    // Report turn succeeds (`answered`), even though the background task itself failed!
    res.end(streamed('I saw that the background task failed and summarized it for you.'));
  });

  let core = await openCore(root, { env: model.env(), now: () => now, extra });
  try {
    await core.proactivity.updatePreferences({
      quietHours: { enabled: false, timezone: 'UTC' },
      defaultDelivery: 'desktop',
    });

    // M2: Admit a failed background task report whose reporting turn succeeds (`answered`),
    //     and verify notification reports kind='failed' and uses real taskId as sourceId!
    const convId = await core.root();
    const failTaskId = 'bg-fail-m2-real-id';
    const failReportReqId = randomUUID();
    const taskDb = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    const failChildReq = randomUUID();
    taskDb.prepare(`INSERT INTO subagents
      (id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name, delegated_task, delegated_request_id,
       outreach_origin, child_request_id, description, prompt, status,
       report_request_id, reported_at, created_at, ended_at)
      VALUES (?, ?, ?, '/root/fail_m2', '/root', 'fail_m2', 'p', ?, 'owner', ?, 'Failing bg check', 'p', 'errored', ?, ?, ?, ?)`)
      .run(failTaskId, convId, convId, failChildReq, failChildReq, failReportReqId, now, now, now);
    const bufferedTaskId = 'h7-task-buffered-dup-check';
    const bufChildReq = randomUUID();
    taskDb.prepare(`INSERT INTO subagents
      (id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name, delegated_task, delegated_request_id,
       outreach_origin, child_request_id, description, prompt, status,
       report_request_id, reported_at, created_at, ended_at)
      VALUES (?, ?, ?, '/root/buf_m2', '/root', 'buf_m2', 'p', ?, 'owner', ?, 'Buffered task row', 'p', 'completed', ?, ?, ?, ?)`)
      .run(bufferedTaskId, convId, convId, bufChildReq, bufChildReq, randomUUID(), now, now, now);
    taskDb.close();
    await ctx.use('conversations').admitInternalReport({
      conversationId: convId,
      requestId: failReportReqId,
      message: 'Background task failed: build error',
      report: {
        taskId: failTaskId,
        status: 'failed',
        kind: 'explorer',
        description: 'Failing bg check',
      },
    });
    await settled(core, convId);

    await until(
      async () =>
        (await core.proactivity.ledger({ sourceKind: 'task' })).entries.some(
          e => e.sourceId === failTaskId,
        ),
      'M2: background task ledger entry must use real taskId as sourceId',
    );
    const taskNotice = noticesOf(core).find(n => n.requestId === failReportReqId);
    assert.ok(taskNotice, 'expected background task notice');
    assert.equal(taskNotice.kind, 'failed', 'M2: failed background task must notify kind=failed even when reporting turn answered');
    assert.equal(taskNotice.title, 'Background task failed');

    // M2b: Buffered task completion in digest_items must appear ONCE in Digest and NEVER duplicate in taskChanges;
    //      muted `tasks` topic must NEVER resurface in briefing taskChanges!
    ctx.use('proactivity').submit({
      conversationId: convId,
      dedupKey: `task:${bufferedTaskId}`,
      sourceKind: 'task',
      sourceId: bufferedTaskId,
      topic: 'tasks',
      urgency: 'digest',
      title: 'Background task completed',
      body: 'Buffered task completion',
    });

    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'tasks', mode: 'muted' });
    const mutedTaskBrief = await core.proactivity.generateBriefing({ deliver: true });
    assert.equal(mutedTaskBrief.taskChangeCount, 0, 'M2: muted tasks topic must not resurface in briefings');
    assert.equal(mutedTaskBrief.digestItemCount, 0, 'M2: muted tasks topic must suppress task digest items too');
    await core.proactivity.removeOverride({ scopeKind: 'topic', scopeId: 'tasks' });

    // H7: Seed 55 terminal tasks (same ms timestamp!), 55 memory facts (same ms timestamp via Memory API!),
    //     55 bounded routine deactivations, and 210 silent routine runs followed by 1 actionable routine run!
    const sameTs = now + 50_000;
    now = sameTs;
    const h7Auto = await core.automations.create({
      name: 'H7 Pagination Routine',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      scriptPath: 'ok.mjs',
      delivery: 'immediate',
    });
    // The raw SQL insert below bypasses both run creation and submission.
    ctx.use('proactivity').captureRoutine('run:h7-actionable-211', h7Auto);
    const writtenFactTexts = new Set<string>();
    const topics = ['alpha','bravo','charlie','delta','echo','foxtrot','golf','hotel','india','juliet','kilo'];
    const verbs = ['deployed','audited','migrated','verified','benchmarked'];
    for (let i = 1; i <= 55; i++) {
      const a = topics[(i - 1) % topics.length]!;
      const b = verbs[Math.floor((i - 1) / topics.length)]!;
      const text = `Component ${a} was ${b} for milestone ${i}`;
      const wf = await core.memory.writeFact({
        type: 'workstream',
        fact: text,
        meta: {
          path: `workstream/h7-${a}-${b}`,
          name: `H7 ${a} ${b}`,
          goal: `Verify ${a} ${b} ${i}`,
          lifecycleStatus: 'active',
        },
      });
      assert.equal(wf.action, 'written', `expected written for fact ${i}, got ${wf.action}`);
      writtenFactTexts.add(text);
    }
    assert.equal(writtenFactTexts.size, 55);

    const deactivatedIds = new Set<string>();
    for (let i = 1; i <= 55; i++) {
      const a = await core.automations.create({
        name: `H7 Deact ${String(i).padStart(3, '0')}`,
        mode: 'script_only',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        scriptPath: 'ok.mjs',
        delivery: 'immediate',
      });
      deactivatedIds.add(a.id);
    }
    await core.close();

    const tasksDb = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
    const insTask = tasksDb.prepare(
      `INSERT INTO subagents (
        id, tree_id, owner_conversation_id, agent_path, parent_agent_path, task_name,
        delegated_task, delegated_request_id, outreach_origin, parent_request_id, child_conversation_id, child_native_id,
        child_request_id, description, prompt, status, result_summary, error,
        report_request_id, reported_at, cleanup_pending, created_at, started_at, ended_at
      ) VALUES (?, ?, ?, ?, '/root', ?, 'p', ?, 'owner', NULL, NULL, NULL, ?, ?, 'p', 'completed', 'ok', NULL, ?, ?, 0, ?, ?, ?)`,
    );
    for (let i = 1; i <= 55; i++) {
      const id = `h7-task-${String(i).padStart(3, '0')}`;
      const taskName = `h7_task_${String(i).padStart(3, '0')}`;
      insTask.run(id, convId, convId, `/root/${taskName}`, taskName, `cr-${id}`, `cr-${id}`, `Task ${id}`, `rr-${id}`, sameTs, sameTs, sameTs, sameTs);
    }
    tasksDb.close();

    const autoDb = new DatabaseSync(join(root, 'data', 'modules', 'automations', 'automations.sqlite'));
    const deactStmt = autoDb.prepare(
      "UPDATE automations SET enabled = 0, disabled_at = ?, disabled_reason = 'max_runs_reached' WHERE id = ?",
    );
    for (const id of deactivatedIds) {
      deactStmt.run(sameTs, id);
    }
    const insRun = autoDb.prepare(
      `INSERT INTO automation_runs (id, automation_id, status, summary, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 1; i <= 210; i++) {
      insRun.run(`h7-silent-${String(i).padStart(3, '0')}`, h7Auto.id, 'silent', null, sameTs + i, sameTs + i);
    }
    insRun.run('h7-actionable-211', h7Auto.id, 'succeeded', 'Found real signal after 210 silent runs', sameTs + 1000, sameTs + 1000);
    const sequence = autoDb.prepare('SELECT max(sequence) AS n FROM outreach_completions').get()!.n;
    autoDb.close();

    // Advance only reconciliation, leaving the raw briefing stream untouched.
    const proactDb = new DatabaseSync(join(root, 'data', 'modules', 'proactivity', 'proactivity.sqlite'));
    proactDb.prepare("INSERT OR REPLACE INTO briefing_versions VALUES ('routine_reconcile', ?)").run(String(sequence));
    proactDb.close();

    now = sameTs + 5_000;
    core = await openCore(root, { env: model.env(), now: () => now, extra });

    const seenTasks = new Set<string>();
    const seenFacts = new Set<string>();
    const seenDeacts = new Set<string>();
    let sawActionableRun = false;
    for (let round = 0; round < 20; round++) {
      now += 1_000;
      const b = await core.proactivity.generateBriefing({ deliver: true });
      if (b.outcome === 'silent_no_changes') break;
      for (const t of b.sections?.taskChanges ?? []) {
        if (t.taskId.startsWith('h7-task-')) seenTasks.add(t.taskId);
      }
      for (const f of b.sections?.memoryFacts ?? []) {
        if (writtenFactTexts.has(f.fact)) seenFacts.add(f.fact);
      }
      for (const d of b.sections?.routineDeactivations ?? []) {
        if (deactivatedIds.has(d.automationId)) seenDeacts.add(d.automationId);
      }
      if (b.sections?.routineRuns.some(r => r.runId === 'h7-actionable-211')) {
        sawActionableRun = true;
      }
    }
    assert.equal(seenTasks.size, 55, 'H7: all 55 same-ms terminal tasks must be delivered across briefings without loss');
    assert.ok(!seenTasks.has(bufferedTaskId), 'M2: buffered task must not duplicate in taskChanges');
    assert.equal(seenFacts.size, 55, 'H7: all 55 same-ms memory facts must be delivered across briefings without loss');
    assert.equal(seenDeacts.size, 55, 'H7: all 55 bounded routine deactivations must be delivered across briefings without loss');
    assert.equal(sawActionableRun, true, 'H7: actionable run behind 210 silent runs must not be hidden');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
