import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { Briefing, Notice } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, streamed, toolCalls, until } from '../../testing/core.js';
import { chunkTelegramText, sendChunkedText, type TelegramClient } from '../channels/telegram.js';
import { startConfigurableTelegram } from './telegram-fixture.js';

const now = Date.parse('2026-06-15T09:00:00Z');

async function fixture(t: TestContext, env?: NodeJS.ProcessEnv) {
  const root = await mkdtemp(join(tmpdir(), 'm6-delivery-'));
  const botToken = '123456:TEST_TOKEN';
  const failures = new Set<string>();
  let failAt = 0;
  let attempts = 0;
  const telegram = await startConfigurableTelegram(
    botToken,
    chat => ++attempts === failAt || failures.has(chat),
  );
  let ctx!: ModuleContext;
  const open = () =>
    openCore(root, {
      ...(env ? { env } : {}),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'delivery-probe',
          start() {
            ctx = c;
          },
        })),
      ],
    });
  let core = await open();
  t.after(async () => {
    await core.close();
    await telegram.close();
    await rm(root, { recursive: true, force: true });
  });
  await core.channels.configure({
    enabled: true,
    botToken,
    apiBaseUrl: telegram.baseUrl,
    allowedChatIds: ['A', 'B'],
  });
  await core.proactivity.updatePreferences({
    quietHours: { enabled: false, timezone: 'UTC' },
    defaultDelivery: 'both',
    maxPerHour: 100,
    briefings: { morningEnabled: false, delivery: 'both' },
  });
  function database(name = 'proactivity') {
    return new DatabaseSync(
      join(root, 'data', 'modules', name, name === 'task' ? 'tasks.sqlite' : name + '.sqlite'),
    );
  }
  return {
    get core() {
      return core;
    },
    get ctx() {
      return ctx;
    },
    get api() {
      return ctx.use('proactivity');
    },
    get attempts() {
      return attempts;
    },
    failOn(n: number) {
      failAt = n;
    },
    database,
    failures,
    sent: telegram.sent,
    events: () =>
      core.events
        .filter(e => e.module === 'proactivity' && e.event === 'briefing')
        .map(e => e.payload as Briefing),
    notices: () =>
      core.events
        .filter(e => e.module === 'notifications' && e.event === 'posted')
        .map(e => e.payload as Notice),
    async restart(wait = true) {
      await core.close();
      core = await open();
      if (wait) await ctx.use('proactivity').flushDeliveries();
    },
    buffer(title: string, target?: string, body = title, topic = 'ops') {
      const result = ctx.use('proactivity').submit({
        sourceKind: 'system',
        sourceId: randomUUID(),
        dedupKey: randomUUID(),
        urgency: 'digest',
        title,
        body,
        topic,
        channelOverride: target ? 'telegram' : 'desktop',
        deliveryTarget: target,
      });
      assert.equal(result.decision, 'buffered_digest');
    },
    async tool(name: string, input: object) {
      const result = await ctx
        .tool(name)!
        .execute(
          input as never,
          { conversationId: 1, taskId: 1, callId: randomUUID() } as never,
          {} as never,
        );
      return (result.output![0] as { text: string }).text;
    },
  };
}

test('H1 M1 desktop event, history and inline tool results are scoped to the actual owner request', async t => {
  const f = await fixture(t);
  const requestId = randomUUID();
  f.api.registerTelegramRequest(requestId, 'B');
  const conv = f.ctx.use('conversations');
  conv.provenanceOf = async () => ({
    provenance: 'owner',
    rootConversationId: randomUUID(),
    rootRequestId: requestId,
  });
  const tail = 'detail '.repeat(75) + 'UNIQUE_SUFFIX';
  f.buffer('desk only', undefined, tail);
  f.buffer('private A', 'A');
  f.buffer('private B', 'B');
  const inline = JSON.parse(await f.tool('briefing_generate', {})) as Briefing;
  assert.deepEqual(
    inline.sections?.digestItems.map(d => d.title),
    ['private B'],
  );
  assert.equal(f.sent.length, 0);
  assert.equal(f.events().length, 0);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 2);
  f.buffer('second B', 'B');
  const pushed = JSON.parse(await f.tool('briefing_generate', { deliver: true })) as Briefing;
  assert.deepEqual(
    pushed.sections?.digestItems.map(d => d.title),
    ['second B'],
  );
  assert.deepEqual(f.sent, [
    { chatId: 'A', text: '# Briefing\n\n## Digest\n### ops\n- private A' },
    { chatId: 'B', text: '# Briefing\n\n## Digest\n### ops\n- second B' },
  ]);
  const desktop = '# Briefing\n\n## Digest\n### ops\n- desk only: ' + tail;
  assert.deepEqual(
    f.notices().map(n => n.body),
    [desktop],
  );
  assert.deepEqual(
    f.events().map(b => b.renderedText),
    [desktop],
  );
  assert.deepEqual(
    f.events()[0]!.sections?.digestItems.map(d => d.title),
    ['desk only'],
  );
  assert.deepEqual((await f.core.proactivity.briefings({})).briefings.map(b => b.renderedText).sort(), [
    desktop,
    null,
  ]);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 0);
});

test('H6 H7 H8 H10 M6 atomic scheduled plans survive partial failure, blocked recovery and a full outbox page', async t => {
  const f = await fixture(t);
  f.api.updatePreferences({ briefings: { morningEnabled: true, morningMinute: 510 } });
  f.buffer('desktop');
  f.buffer('only A', 'A');
  f.buffer('only B', 'B');
  const db = f.database();
  t.after(() => db.close());
  db.exec(
    `CREATE TRIGGER inject BEFORE INSERT ON briefing_pending_commits BEGIN SELECT RAISE(ABORT,'injected'); END`,
  );
  await assert.rejects(f.api.drainDue(), /injected/);
  assert.equal(
    db.prepare("SELECT count(*) n FROM proactive_ledger WHERE source_kind='briefing'").get()!.n,
    0,
  );
  assert.equal(db.prepare('SELECT count(*) n FROM proactive_dispatches').get()!.n, 0);
  assert.equal(f.notices().length, 0);
  assert.equal(f.sent.length, 0);
  db.exec('DROP TRIGGER inject');
  for (let i = 0; i < 201; i++) {
    f.api.submit({
      sourceKind: 'presence',
      sourceId: String(i),
      dedupKey: 'presence:' + i,
      channelOverride: 'desktop',
      urgency: 'urgent',
      title: 'old',
      body: 'old',
    });
  }
  f.failures.add('B');
  assert.deepEqual(
    (await f.api.drainDue()).map(b => [b.outcome, b.slotKey]),
    [['deferred', null]],
  );
  assert.equal(f.notices().length, 1);
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A'],
  );
  assert.equal(f.attempts, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM briefing_pending_commits').get()!.n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM briefings').get()!.n, 0);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 3);
  f.failures.clear();
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'ops', mode: 'muted' });
  await f.restart();
  assert.equal(f.attempts, 2);
  assert.deepEqual(await f.api.drainDue(), []);
  f.api.removeOverride('topic', 'ops');
  f.api.updatePreferences({ quietHours: { enabled: true, startMinute: 0, endMinute: 600 } });
  await f.restart();
  assert.equal(f.attempts, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM briefing_pending_commits').get()!.n, 1);
  f.api.updatePreferences({ quietHours: { enabled: false } });
  await f.restart(false);
  const next = await f.api.generateBriefing({ deliver: true });
  assert.equal(next.outcome, 'silent_no_changes');
  assert.equal(f.attempts, 3);
  assert.deepEqual(
    f.sent.map(m => [m.chatId, m.text.split('\n').at(-1)]),
    [
      ['A', '- only A'],
      ['B', '- only B'],
    ],
  );
  assert.equal(f.notices().length, 0);
  assert.deepEqual(
    f.events().map(e => e.sections?.digestItems.map(d => d.title)),
    [['desktop']],
  );
  assert.equal(db.prepare('SELECT count(*) n FROM briefing_pending_commits').get()!.n, 0);
  assert.equal(
    db.prepare("SELECT count(*) n FROM briefings WHERE slot_key='morning:2026-06-15'").get()!.n,
    1,
  );
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 0);
  assert.deepEqual(await f.api.drainDue(), []);
});

test('H4 H5 M7 unknown, feedback and inherited routing, policy writes and actual chunk counts', async t => {
  const f = await fixture(t);
  const auto = f.ctx.use('automations').create({
    name: 'bounded',
    mode: 'script_only',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    scriptPath: 'probe.sh',
  });
  const conv = f.ctx.use('conversations');
  conv.provenanceOf = async () => undefined;
  assert.equal(JSON.parse(await f.tool('telegram_send', { text: 'unknown' })).reason, 'unresolved_origin');
  assert.equal(
    await f.tool('automation_create', { name: 'bypass', urgency: 'urgent' }),
    'owner_provenance_required',
  );
  const routine = { automationId: auto.id, runId: 'test', name: auto.name };
  const origin = { rootConversationId: randomUUID(), rootRequestId: randomUUID() };
  conv.provenanceOf = async () => ({ ...origin, provenance: 'routine', routine });
  for (const change of [
    { delivery: 'immediate' },
    { deliveryChannel: 'telegram' },
    { clearDeliveryTarget: true },
    { clearTopic: true },
    { urgency: 'urgent' },
    { topic: 'x' },
    { deliveryTarget: 'B' },
  ]) {
    assert.equal(await f.tool('automation_update', { id: auto.id, ...change }), 'owner_provenance_required');
  }
  assert.deepEqual(f.ctx.use('automations').get(auto.id), auto);
  f.api.updatePreferences({ defaultDelivery: 'desktop' });
  assert.equal(
    JSON.parse(await f.tool('telegram_send', { text: 'desktop' })).decision,
    'suppressed_no_channel',
  );
  assert.equal(f.attempts, 0);
  f.ctx.use('automations').update({ id: auto.id, deliveryChannel: 'telegram', deliveryTarget: 'A' });
  conv.provenanceOf = async () => ({ ...origin, provenance: 'internalFeedback', routine });
  const text = 'first '.repeat(690) + 'tail';
  const chunks = chunkTelegramText(text);
  assert.equal(chunks.length, 2);
  f.failOn(2);
  const partial = JSON.parse(await f.tool('telegram_send', { text }));
  assert.deepEqual([partial.decision, partial.sentCount, partial.chatIds], ['pending', 1, []]);
  assert.deepEqual(f.sent, [{ chatId: 'A', text: chunks[0] }]);
  const full = JSON.parse(await f.tool('telegram_send', { text }));
  assert.deepEqual([full.decision, full.sentCount, full.chatIds], ['delivered', 2, ['A']]);
  f.ctx.use('automations').update({ id: auto.id, delivery: 'muted' });
  await f.restart();
  assert.equal(f.attempts, 4);
  f.ctx.use('automations').update({ id: auto.id, delivery: 'immediate' });
  await f.restart();
  assert.equal(f.attempts, 5);
  assert.deepEqual(
    f.sent,
    [chunks[0], ...chunks, chunks[1]].map(text => ({ chatId: 'A', text })),
  );
  const abort = new AbortController();
  let calls = 0;
  const client = {
    async sendMessage() {
      calls++;
      abort.abort();
    },
  } as unknown as TelegramClient;
  await assert.rejects(sendChunkedText(client, 'A', text, abort.signal), /abort/i);
  assert.equal(calls, 1);
});

test('H9 M9 fired reminder and unconfirmed presence replay once, imported presence spends the last slot', async t => {
  const f = await fixture(t);
  f.api.updatePreferences({ defaultDelivery: 'desktop', maxPerHour: 3 });
  const reminder = await f.core.pulse.reminderCreate({
    title: 'Wake',
    dueAt: new Date(now + 60000).toISOString(),
  });
  const db = f.database('pulse');
  db.prepare("UPDATE reminders SET status='fired', fired_at=? WHERE id=?").run(now, reminder.id);
  db.prepare("INSERT OR REPLACE INTO presence VALUES(1,'hello',NULL,?,NULL)").run(now);
  db.close();
  for (const [sourceKind, sourceId] of [
    ['reminder', reminder.id],
    ['presence', String(now)],
  ] as const) {
    const result = f.api.submit({
      sourceKind,
      sourceId,
      urgency: 'normal',
      dedupKey: sourceKind + ':' + sourceId,
      title: 'Wake',
      body: 'hello',
      topic: sourceKind === 'reminder' ? 'reminders' : 'presence',
    });
    f.api.confirmDesktopDelivery(result.ledgerId, false);
  }
  await f.restart();
  const events = () =>
    f.core.events
      .filter(e => e.module === 'pulse' && ['reminder', 'presence'].includes(e.event))
      .map(e => e.event);
  assert.deepEqual(events(), ['reminder', 'presence']);
  assert.equal((await f.core.pulse.presence({})).text, 'hello');
  f.api.updatePreferences({ defaultDelivery: 'telegram' });
  assert.equal((await f.core.pulse.presence({})).text, null);
  await f.restart();
  assert.deepEqual(events(), []);
  const pulse = f.database('pulse');
  pulse.prepare("UPDATE presence SET text='imported',composed_at=?").run(now + 1);
  pulse.close();
  f.api.updatePreferences({ defaultDelivery: 'desktop' });
  assert.equal((await f.core.pulse.presence({})).text, 'imported');
  assert.equal((await f.core.pulse.presence({})).text, 'imported');
  assert.equal((await f.core.proactivity.preferences({})).usage.hourUsed, 3);
  assert.equal(
    f.api.submit({
      sourceKind: 'system',
      sourceId: 'next',
      dedupKey: 'next',
      urgency: 'normal',
      title: 'other',
      body: 'other',
    }).reason,
    'budget_exhausted',
  );
  assert.equal(f.notices().length, 0);
});

test('H3 M3 L2 muted and incompatible prefixes do not starve later items or repeat silent scheduled checks', async t => {
  const f = await fixture(t);
  const api = f.ctx.use('automations');
  const auto = api.create({
    name: 'old',
    mode: 'script_only',
    scriptPath: 'x.sh',
    scheduleKind: 'interval',
    intervalMinutes: 20,
    delivery: 'digest',
    topic: 'original',
    deliveryChannel: 'telegram',
    deliveryTarget: 'B',
  });
  f.api.submit({
    sourceKind: 'routine',
    sourceId: 'before',
    automationId: auto.id,
    dedupKey: 'before',
    urgency: 'normal',
    title: 'previous topic',
    body: 'previous topic',
  });
  api.update({ id: auto.id, clearTopic: true });
  f.api.submit({
    sourceKind: 'routine',
    sourceId: 'after',
    automationId: auto.id,
    dedupKey: 'after',
    urgency: 'normal',
    title: 'currently muted',
    body: 'currently muted',
  });
  api.update({ id: auto.id, delivery: 'muted' });
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'original', mode: 'muted' });
  f.api.updatePreferences({ briefings: { delivery: 'telegram' } });
  const db = f.database('automations');
  const insert = db.prepare(`INSERT INTO automations
    (id,name,mode,schedule_kind,interval_minutes,script_path,enabled,created_at,updated_at,disabled_at,disabled_reason,delivery_channel)
    VALUES (?,?,'script_only','interval',30,'x.sh',0,?,?,?,'expired',?)`);
  for (let i = 0; i < 205; i++) insert.run('prefix' + i, 'incompatible', now + 2, now, now, 'desktop');
  insert.run('last', 'eligible deactivation', now + 1, now, now, 'telegram');
  db.close();
  assert.equal(api.list().length, 200);
  for (let i = 0; i < 500; i++) f.buffer('ineligible' + i);
  f.buffer('last eligible', 'A');
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'B'],
  );
  assert.deepEqual(
    f.sent.map(m => m.text.split('\n').filter(l => l.startsWith('-'))),
    [
      ['- last eligible', '- [deactivated: expired] eligible deactivation'],
      ['- [deactivated: expired] eligible deactivation'],
    ],
  );
  api.update({ id: auto.id, delivery: 'digest' });
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(f.sent.slice(2), [
    { chatId: 'B', text: '# Briefing\n\n## Digest\n### routine\n- currently muted' },
  ]);
  f.api.updatePreferences({ briefings: { morningEnabled: true, morningMinute: 510 } });
  assert.deepEqual(
    (await f.api.drainDue()).map(b => b.outcome),
    ['silent_no_changes'],
  );
  assert.deepEqual(await f.api.drainDue(), []);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 501);
  assert.equal(f.attempts, 3);
});

test('H2 M3 M4 M8 L1 active paging, routine tasks and late task announcements use one audience and acknowledgment', async t => {
  const f = await fixture(t);
  const conv = await f.core.root();
  const auto = f.ctx
    .use('automations')
    .create({
      name: 'parent',
      mode: 'script_only',
      scriptPath: 'x.sh',
      scheduleKind: 'interval',
      intervalMinutes: 20,
      delivery: 'digest',
      topic: 'build',
      deliveryChannel: 'telegram',
      deliveryTarget: 'A',
    });
  const db = f.database('task');
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO background_tasks
    (id,owner_conversation_id,outreach_origin,child_request_id,kind,description,prompt,status,report_request_id,created_at,ended_at)
    VALUES (?,?,?,?,'explore',?,'p',?,?,?,?)`);
  const add = (id: string, origin = 'owner', status = 'finished') =>
    insert.run(
      id,
      conv,
      origin,
      randomUUID(),
      id,
      status,
      randomUUID(),
      now,
      status === 'finished' ? now : null,
    );
  for (let i = 0; i < 201; i++) add('active' + String(i).padStart(3, '0'), 'owner', 'queued');
  add('z-owner');
  add('child', 'routine:' + auto.id);
  add('unknown', 'unknown');
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'tasks', mode: 'allow', deliveryChannel: 'desktop' });
  const first = await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    first.sections?.taskChanges.map(e => e.taskId),
    ['z-owner'],
  );
  assert.equal(f.sent.length, 0);
  const report = (id: string) =>
    f.api.submit({
      sourceKind: 'task',
      sourceId: id,
      dedupKey: 'task:' + id,
      conversationId: conv,
      urgency: 'normal',
      title: id,
      body: id,
      topic: 'tasks',
    });
  assert.equal(report('z-owner').decision, 'suppressed_dedup');
  db.prepare("UPDATE background_tasks SET status='running',started_at=? WHERE id='active200'").run(now);
  add('a-owner');
  add('announced');
  assert.equal(report('announced').decision, 'delivered');
  const next = await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    next.sections?.taskChanges.map(e => e.taskId),
    ['active200', 'a-owner'],
  );
  assert.equal(f.sent.length, 0);
  f.api.removeOverride('topic', 'tasks');
  assert.equal(report('child').decision, 'buffered_digest');
  add('raw child', 'routine:' + auto.id);
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'build', mode: 'muted' });
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  f.api.removeOverride('topic', 'build');
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(f.sent, [
    {
      chatId: 'A',
      text: '# Briefing\n\n## Digest\n### build\n- child\n\n## Background Tasks\n- [finished] raw child',
    },
  ]);
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.notices().length, 3);
  assert.equal(f.attempts, 1);
});

test('M2 M4 shared facts fit every audience, late smaller IDs and same-ms edits each appear exactly once', async t => {
  const f = await fixture(t);
  const memory = f.ctx.use('memory');
  const fact = (id: string, text: string) => ({
    id,
    recordPath: 'world/test',
    type: 'world',
    status: 'active',
    fact: text,
    date: '2026-06-15',
    updatedAt: new Date(now).toISOString(),
  });
  const rows = [fact('z', 'shared detail '.repeat(30) + 'end-marker')];
  memory.listRecentFacts = () => rows as never;
  f.api.updatePreferences({ briefings: { delivery: 'telegram' } });
  f.buffer('a1', 'A', 'data '.repeat(370));
  f.buffer('a2', 'A', 'data '.repeat(370));
  for (let i = 0; i < 2; i++) await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.filter(m => m.text.includes('end-marker')).map(m => m.chatId),
    ['A', 'B'],
  );
  rows.unshift(fact('a', 'late smaller'));
  rows[1] = fact('z', 'same-ms edit');
  await f.api.generateBriefing({ deliver: true });
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.deepEqual(
    f.sent.slice(-2),
    ['A', 'B'].map(chatId => ({
      chatId,
      text: '# Briefing\n\n## Memory & Workstreams\n- (world/active) late smaller\n- (world/active) same-ms edit',
    })),
  );
  assert.equal(f.attempts, 5);
});

test('M5 H8 pre-upgrade history stays silent while new terminal runs reconcile once at the same timestamp', async t => {
  const f = await fixture(t);
  const a = f.ctx
    .use('automations')
    .create({
      name: 'watch',
      mode: 'script_only',
      scriptPath: 'x.sh',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      deliveryChannel: 'telegram',
      deliveryTarget: 'A',
    });
  const db = f.database('automations');
  db.exec('DROP TRIGGER outreach_insert; DROP TRIGGER outreach_finish; DROP TABLE outreach_completions;');
  const insert =
    db.prepare(`INSERT INTO automation_runs(id,automation_id,status,started_at,finished_at,summary)
    VALUES (?,?,'succeeded',?,?,?)`);
  insert.run('history', a.id, now, now, 'historical');
  await f.restart();
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.attempts, 0);
  insert.run('z', a.id, now, now, 'first');
  await f.restart();
  insert.run('a', a.id, now, now, 'second');
  db.close();
  await f.restart();
  assert.deepEqual(
    f.sent,
    ['first', 'second'].map(body => ({ chatId: 'A', text: '[Automation succeeded] watch\n' + body })),
  );
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.attempts, 2);
});

test('M1 digest continuations persist across restart and only the final complete part acknowledges the item', async t => {
  const f = await fixture(t);
  const text = 'first '.repeat(335) + 'second '.repeat(300) + 'last marker';
  f.buffer('long', undefined, text);
  const pieces: string[] = [];
  for (let i = 0; i < 3; i++) {
    const b = await f.api.generateBriefing({ deliver: true });
    const piece = b.sections!.digestItems[0]!.summary;
    assert.equal(b.renderedText, '# Briefing\n\n## Digest\n### ops\n- long: ' + piece);
    pieces.push(piece);
    assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, i === 2 ? 0 : 1);
    if (!i) await f.restart();
  }
  assert.equal(pieces.join(''), text);
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.attempts, 0);
});

test('H2 H4 a real routine child retains its parent route through the reporting turn and Telegram tool', async t => {
  let spawned = false;
  let toolUsed = false;
  const model = await gateway(async (body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const user = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user')?.content);
    if (!spawned && user?.includes('START_ROUTINE_CHILD')) {
      spawned = true;
      res.end(
        toolCalls({
          id: 'launch',
          name: 'task',
          arguments: {
            background: true,
            kind: 'explore',
            description: 'child audit',
            prompt: 'CHILD_PROBE',
          },
        }),
      );
    } else if (body.messages.at(-1)?.role === 'user' && user?.includes('Background task finished')) {
      res.end(toolCalls({ id: 'search', name: 'tool_search', arguments: { query: 'telegram' } }));
    } else if (!toolUsed && user?.includes('Background task finished')) {
      toolUsed = true;
      res.end(
        toolCalls({ id: 'child-telegram', name: 'telegram_send', arguments: { text: 'child message' } }),
      );
    } else res.end(streamed('done'));
  });
  t.after(() => model.close());
  const f = await fixture(t, model.env());
  const owner = await f.core.root();
  const auto = await f.core.automations.create({
    conversationId: owner,
    name: 'restricted',
    mode: 'agent',
    prompt: 'START_ROUTINE_CHILD',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    delivery: 'digest',
    deliveryChannel: 'telegram',
    deliveryTarget: 'B',
    topic: 'ops',
  });
  await f.core.automations.runNow({ id: auto.id });
  await until(
    async () => (await f.core.proactivity.ledger({ sourceKind: 'task' })).entries.length === 2,
    'missing task report or Telegram decision',
  );
  const children = f.ctx.use('task').listTasks(owner);
  assert.deepEqual(
    children.map(c => c.outreachOrigin),
    ['routine:' + auto.id],
  );
  assert.equal(f.attempts, 0);
  assert.equal(f.notices().length, 0);
  const items = (await f.core.proactivity.digestItems({})).items;
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map(d => [d.deliveryChannel, d.deliveryTarget, d.topic]),
    Array(3).fill(['telegram', 'B', 'ops']),
  );
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['B'],
  );
  assert.equal(f.sent[0]!.text.match(/child message/g)?.length, 1);
  assert.equal(f.sent[0]!.text.match(/Background task completed/g)?.length, 1);
  assert.equal(f.events().length, 0);
  assert.equal(f.notices().length, 0);
});
