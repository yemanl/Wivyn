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
  let clock = now;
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
      now: () => clock,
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
    advance(ms: number) {
      clock += ms;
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
    async restart(wait = true, upgrade = false) {
      await core.close();
      if (upgrade) await rm(join(root, 'data', 'modules', 'proactivity'), { recursive: true });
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
    async tool(name: string, input: object, callId = randomUUID()) {
      const result = await ctx
        .tool(name)!
        .execute(input as never, { conversationId: 1, taskId: 1, callId } as never, {} as never);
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
  const auto = f.ctx.use('automations').create({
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
  const insert = db.prepare(`INSERT INTO subagents
    (id,tree_id,owner_conversation_id,agent_path,parent_agent_path,task_name,delegated_task,delegated_request_id,outreach_origin,child_request_id,description,prompt,status,report_request_id,created_at,ended_at)
    VALUES (?,?,?,?,'/root',?,'p',?,?,?,?,'p',?,?,?,?)`);
  const add = (id: string, origin = 'owner', status = 'completed') => {
    const taskName = id.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
    const childReq = randomUUID();
    return insert.run(
      id,
      conv,
      conv,
      `/root/${taskName}`,
      taskName,
      childReq,
      origin,
      childReq,
      id,
      status,
      randomUUID(),
      now,
      status === 'completed' ? now : null,
    );
  };
  for (let i = 0; i < 201; i++) add('active' + String(i).padStart(3, '0'), 'owner', 'pending_init');
  add('z-owner');
  f.api.captureRoutine('run:fixture', auto);
  f.api.captureTasks(['child', 'raw child'], { runId: 'fixture' });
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
  db.prepare("UPDATE subagents SET status='running',started_at=? WHERE id='active200'").run(now);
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
    provenanceOrigin: 'owner',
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
  const a = f.ctx.use('automations').create({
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
  let retarget: (() => void) | undefined;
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
          name: 'spawn_agent',
          arguments: {
            task_name: 'routine_probe',
            message: 'CHILD_PROBE',
          },
        }),
      );
    } else if (user?.includes('CHILD_PROBE') && retarget) {
      retarget();
      retarget = undefined;
      res.end(streamed('done'));
    } else if (
      body.messages.at(-1)?.role === 'user' &&
      (user?.includes('Message Type: FINAL_ANSWER') || user?.includes('Subagent finished') || user?.includes('Background task finished'))
    ) {
      res.end(toolCalls({ id: 'search', name: 'tool_search', arguments: { query: 'telegram' } }));
    } else if (
      !toolUsed &&
      (user?.includes('Message Type: FINAL_ANSWER') || user?.includes('Subagent finished') || user?.includes('Background task finished'))
    ) {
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
  // Widen the live automation while the real child is still executing.
  retarget = () => f.ctx.use('automations').update({ id: auto.id, clearDeliveryTarget: true });
  await f.core.automations.runNow({ id: auto.id });
  await until(
    async () => (await f.core.proactivity.ledger({ sourceKind: 'task' })).entries.length === 2,
    'missing task report or Telegram decision',
  );
  assert.equal(f.ctx.use('automations').get(auto.id)?.deliveryTarget, null);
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

type DeliveryFixture = Awaited<ReturnType<typeof fixture>>;
function watch(f: DeliveryFixture, name = 'watch') {
  return f.ctx.use('automations').create({
    name,
    mode: 'script_only',
    scheduleKind: 'interval',
    intervalMinutes: 30,
    scriptPath: 'missing.sh',
    deliveryChannel: 'telegram',
    deliveryTarget: 'A',
    topic: 'ops',
  });
}

function telegramOwner(f: DeliveryFixture, requestId: string) {
  f.api.registerTelegramRequest(requestId, 'A');
  f.ctx.use('conversations').provenanceOf = async () => ({
    provenance: 'owner',
    rootConversationId: 'owner',
    rootRequestId: requestId,
  });
}

test('R3 H1 failed and unavailable routine results retain the original audience after cleanup and restart', async t => {
  const f = await fixture(t);
  const a = watch(f);
  f.failures.add('A');
  await f.core.automations.runNow({ id: a.id });
  await f.api.flushDeliveries();
  f.failures.clear();
  await f.core.channels.configure({ allowedChatIds: ['B'] });
  await f.core.automations.runNow({ id: a.id });
  const ledger = (await f.core.proactivity.ledger({ sourceKind: 'routine' })).entries;
  assert.deepEqual(ledger.map(l => l.decision).sort(), ['failed', 'suppressed_no_channel']);
  await f.core.automations.update({ id: a.id, deliveryTarget: 'B', topic: 'new' });
  await f.restart();
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  await f.core.channels.configure({ allowedChatIds: ['A', 'B'] });
  await f.core.automations.update({ id: a.id, clearDeliveryTarget: true });
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'ops', mode: 'muted' });
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  f.api.removeOverride('topic', 'ops');
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A'],
  );
  assert.equal(f.sent[0]!.text.match(/\[failed\]/g)?.length, 2);
});

test('R3 H2 L1 descendants keep dispatch constraints across policy edits and mixed task pages advance', async t => {
  const f = await fixture(t);
  const a = watch(f);
  f.api.captureRoutine('run:r', a);
  f.api.captureTasks(['p'], { runId: 'r' });
  const db = f.database('task');
  t.after(() => db.close());
  const add = db.prepare(`INSERT INTO subagents
    (id,tree_id,owner_conversation_id,agent_path,parent_agent_path,task_name,delegated_task,delegated_request_id,outreach_origin,child_request_id,description,prompt,status,report_request_id,created_at)
    VALUES (?,'owner','owner',?,'/root',?,'p',?,?,?,?,'p',?,?,?)`);
  for (const [i, id] of ['p', 'q', 'r', 's'].entries()) {
    const childReq = randomUUID();
    add.run(
      id,
      `/root/${id}`,
      id,
      childReq,
      'routine:' + a.id,
      childReq,
      id,
      i % 2 ? 'pending_init' : 'running',
      randomUUID(),
      now + Math.floor(i / 2),
    );
  }
  for (const order of ['asc', 'desc'] as const) {
    const ids: string[] = [];
    let cursor = {};
    for (let i = 0; i < 5; i++) {
      const [item] = f.ctx
        .use('task')
        .listTasksForBriefing({ ...cursor, order, includeActive: true, limit: 1 });
      if (!item) break;
      ids.push(item.id);
      cursor = { sinceMs: item.createdAt, afterId: item.id };
    }
    assert.deepEqual(ids, order === 'asc' ? ['p', 'q', 'r', 's'] : ['r', 's', 'p', 'q']);
  }
  f.api.captureTasks(['q'], { taskId: 'p' });
  f.api.setOverride({ scopeKind: 'routine', scopeId: a.id, mode: 'muted' });
  f.api.captureTasks(['r'], { runId: 'r' });
  f.api.removeOverride('routine', a.id);
  await f.core.automations.update({ id: a.id, deliveryTarget: 'B' });
  db.prepare("UPDATE subagents SET status='completed',ended_at=?").run(now + 5);
  await f.restart();
  const report = f.api.submit({
    sourceKind: 'task',
    sourceId: 'p',
    dedupKey: 'task:p',
    conversationId: 'owner',
    title: 'p',
    body: 'private',
    urgency: 'normal',
  });
  assert.equal(report.decision, 'suppressed_no_channel');
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  await f.core.automations.update({ id: a.id, deliveryTarget: 'A' });
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(f.sent, [
    { chatId: 'A', text: '# Briefing\n\n## Background Tasks\n- [finished] p\n- [finished] q' },
  ]);
});

test('R3 H3 muted, targeted and background memory writes constrain both facts and workstreams', async t => {
  const f = await fixture(t);
  const a = watch(f);
  const conv = await f.core.root();
  for (const name of ['muted', 'targeted', 'background']) {
    if (name === 'muted') f.api.setOverride({ scopeKind: 'topic', scopeId: 'ops', mode: 'muted' });
    f.api.captureRoutine('run:' + name, a);
    f.api.captureTasks(['task-' + name], { runId: name });
    f.ctx.use('conversations').activeTurnOf = async () => ({
      rootConversationId: conv,
      rootRequestId: randomUUID(),
      ...(name === 'background'
        ? {
            origin: 'backgroundTask' as const,
            report: { taskId: 'task-' + name, status: 'finished' as const },
          }
        : { origin: 'routine' as const, routine: { runId: name, automationId: a.id, name } }),
    });
    const result = JSON.parse(
      await f.tool('memory_write', {
        type: 'workstream',
        fact: 'private fact ' + name,
        meta: { path: 'workstream/' + name, name, goal: 'private goal ' + name },
      }),
    );
    assert.equal(result.action, 'written', JSON.stringify(result));
    f.api.removeOverride('topic', 'ops');
  }
  await f.restart();
  const b = await f.api.generateBriefing({ deliver: true });
  assert.equal(b.memoryChangeCount, 0);
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A'],
  );
  assert.doesNotMatch(f.sent[0]!.text, /muted/);
  for (const name of ['targeted', 'background'])
    for (const field of ['fact', 'goal'])
      assert.ok(f.sent[0]!.text.includes('private ' + field + ' ' + name));
});

test('R3 H4 H6 recipient continuation and durable inline and push receipts survive restart and pairing changes', async t => {
  const f = await fixture(t);
  const req = randomUUID();
  telegramOwner(f, req);
  const body = 'x'.repeat(2000) + 'TAIL';
  f.api.submit({
    sourceKind: 'system',
    sourceId: 'shared',
    dedupKey: 'shared',
    title: 'shared',
    body,
    urgency: 'digest',
  });
  const id = randomUUID();
  const inline = await f.tool('briefing_generate', {}, id);
  assert.equal(JSON.parse(inline).sections.digestItems[0].summary, body.slice(0, 2000));
  await f.restart();
  telegramOwner(f, req);
  assert.deepEqual(JSON.parse(await f.tool('briefing_generate', {}, id)), JSON.parse(inline));
  await f.core.channels.configure({ allowedChatIds: ['A', 'B', 'C'] });
  const pushId = randomUUID();
  const push = await f.tool('briefing_generate', { deliver: true, force: true }, pushId);
  assert.equal(JSON.parse(push).sections.digestItems[0].summary, 'TAIL');
  assert.deepEqual(
    f.sent.map(m => [m.chatId, m.text.endsWith('TAIL')]),
    [
      ['A', true],
      ['B', false],
      ['C', false],
    ],
  );
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 1);
  await f.restart();
  telegramOwner(f, req);
  assert.deepEqual(
    JSON.parse(await f.tool('briefing_generate', { deliver: true, force: true }, pushId)),
    JSON.parse(push),
  );
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'B', 'C', 'B', 'C'],
  );
  for (const chat of ['B', 'C'])
    assert.equal(
      f.sent
        .filter(m => m.chatId === chat)
        .map(m => m.text.split('shared: ')[1])
        .join(''),
      body,
    );
  assert.equal(
    (await f.core.proactivity.briefings({})).briefings
      .flatMap(b => b.sections?.digestItems.map(d => d.summary) ?? [])
      .sort()
      .join(''),
    'TAIL' + body.slice(0, 2000),
  );
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 0);
});

test('R3 H5 M5 first installation baselines historical facts and deactivations while new same-time writes survive', async t => {
  const f = await fixture(t);
  const a = watch(f);
  const write = (name: string) =>
    f.core.memory.writeFact({
      type: 'workstream',
      fact: name + ' detail',
      meta: { path: 'workstream/' + name, name, goal: name + ' goal' },
    });
  assert.equal((await write('historical')).action, 'written');
  assert.equal(
    (
      await f.core.memory.forgetFact({
        type: 'workstream',
        fact: 'historical detail',
        meta: { path: 'workstream/historical' },
      })
    ).status,
    'forgotten',
  );
  const db = f.database('automations');
  db.prepare("UPDATE automations SET enabled=0,disabled_at=?,disabled_reason='expired' WHERE id=?").run(
    now,
    a.id,
  );
  const interrupted = watch(f, 'interrupted');
  db.prepare(
    "INSERT INTO automation_runs(id,automation_id,status,started_at) VALUES ('crash',?,'running',?)",
  ).run(interrupted.id, now);
  db.close();
  await f.restart(true, true);
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A'],
  );
  assert.match(f.sent[0]!.text, /interrupted_by_restart/);
  f.api.updatePreferences({ briefings: { delivery: 'both' } });
  assert.equal((await write('new')).action, 'written');
  await f.restart();
  const b = await f.api.generateBriefing({ deliver: true });
  assert.equal(b.memoryChangeCount, 2);
  assert.equal(b.routineChangeCount, 0);
  assert.match(b.renderedText!, /new detail/);
  assert.doesNotMatch(JSON.stringify(f.sent), /historical|deactivated/);
  assert.equal(f.sent.filter(m => m.text.includes('interrupted_by_restart')).length, 1);
});

test('R3 M1 M2 first chunk abort, lost pairing and overdue reservations preserve work within renewed caps', async t => {
  const f = await fixture(t);
  const fetch = globalThis.fetch;
  let aborted = 0;
  const mock = t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).endsWith('/sendMessage')) {
      aborted++;
      throw new DOMException('shutdown', 'AbortError');
    }
    return fetch(...args);
  });
  for (const id of ['one', 'two']) {
    const r = f.api.submit({
      dedupKey: id,
      sourceKind: 'system',
      sourceId: id,
      title: id,
      body: id,
      urgency: 'normal',
      channelOverride: 'telegram',
      deliveryTarget: 'A',
    });
    assert.equal((await r.delivery).decision, 'pending');
  }
  assert.equal(aborted, 2);
  mock.mock.restore();
  await f.core.channels.configure({ allowedChatIds: ['B'] });
  await f.restart();
  assert.equal((await f.core.proactivity.ledger({ decision: 'pending' })).entries.length, 2);
  f.advance(24 * 3600_000);
  await f.core.channels.configure({ allowedChatIds: ['A', 'B'] });
  f.api.updatePreferences({ maxPerHour: 0 });
  await f.restart();
  assert.equal(f.sent.length, 0);
  f.api.updatePreferences({ maxPerHour: 1, maxPerDay: 1 });
  await f.restart();
  assert.equal(f.sent.length, 1);
  const usage = (await f.core.proactivity.preferences({})).usage;
  assert.deepEqual([usage.hourUsed, usage.dayUsed], [1, 1]);
  f.advance(3600_001);
  await f.restart();
  assert.equal(f.sent.length, 1);
  f.advance(24 * 3600_000);
  await f.restart();
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'A'],
  );
  assert.equal((await f.core.proactivity.ledger({ decision: 'pending' })).entries.length, 0);
});

test('R3 M3 L2 unavailable and digest-only scheduled audiences defer without polling churn or terminal dedup', async t => {
  const f = await fixture(t);
  f.api.updatePreferences({ briefings: { delivery: 'telegram', morningMinute: 510, morningEnabled: true } });
  f.buffer('available later', 'A');
  await f.core.channels.configure({ allowedChatIds: [] });
  for (let i = 0; i < 3; i++) assert.equal((await f.api.drainDue())[0]?.outcome, 'failed');
  await f.core.channels.configure({ allowedChatIds: ['A'] });
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'briefings', mode: 'digest' });
  assert.equal((await f.api.drainDue())[0]?.outcome, 'deferred');
  assert.equal((await f.core.proactivity.ledger({ sourceKind: 'briefing' })).entries.length, 0);
  f.api.removeOverride('topic', 'briefings');
  assert.equal((await f.api.drainDue())[0]?.outcome, 'delivered');
  assert.deepEqual(await f.api.drainDue(), []);
  assert.equal(f.sent.length, 1);
});

test('R3 M4 inline projection, receipt replay and conversation reply recheck A while B finishes', async t => {
  const f = await fixture(t);
  const request = randomUUID();
  telegramOwner(f, request);
  f.buffer('private', 'A');
  f.buffer('other', 'B', 'other', 'other');
  const channels = f.ctx.use('channels');
  const send = channels.sendToOwner;
  channels.sendToOwner = async (text, options) => {
    if (options?.chatId === 'B') f.api.setOverride({ scopeKind: 'topic', scopeId: 'ops', mode: 'muted' });
    return send(text, options);
  };
  const callId = randomUUID();
  for (let i = 0; i < 2; i++) {
    const b = JSON.parse(await f.tool('briefing_generate', { deliver: true }, callId));
    assert.equal(b.renderedText, null);
    assert.equal(b.sections, null);
    assert.equal(f.api.canReply(request, 'A'), false);
  }
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'B'],
  );
  f.api.removeOverride('topic', 'ops');
  assert.equal(f.api.canReply(request, 'A'), true);
  await f.core.channels.configure({ allowedChatIds: ['B'] });
  assert.equal(f.api.canReply(request, 'A'), false);
});

test('R3 M5 non-owner edits and manual runs cannot borrow an urgent destination', async t => {
  const f = await fixture(t);
  const a = watch(f);
  const urgent = await f.core.automations.update({ id: a.id, urgency: 'urgent', maxRuns: 1 });
  f.ctx.use('conversations').provenanceOf = async () => ({
    provenance: 'routine',
    rootRequestId: randomUUID(),
    rootConversationId: 'other',
    routine: { automationId: 'other', runId: 'other', name: 'other' },
  });
  for (const fields of [
    { name: 'alias' },
    { prompt: 'replace' },
    { scriptPath: 'other.sh' },
    { enabled: false },
    { conversationId: 'other' },
  ])
    assert.equal(await f.tool('automation_update', { id: a.id, ...fields }), 'owner_provenance_required');
  assert.deepEqual(f.ctx.use('automations').get(a.id), urgent);
  await f.tool('automation_run_now', { id: a.id });
  await f.api.flushDeliveries();
  assert.equal((await f.core.proactivity.ledger({ decision: 'suppressed_muted' })).entries.length, 1);
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.sent.length, 0);
});

test('R3 M6 obsolete Pulse legs settle even while budget is blocked', async t => {
  const f = await fixture(t);
  const reminder = await f.core.pulse.reminderCreate({
    title: 'wake',
    dueAt: new Date(now + 60000).toISOString(),
  });
  const db = f.database('pulse');
  db.prepare("UPDATE reminders SET status='dismissed' WHERE id=?").run(reminder.id);
  db.prepare("INSERT OR REPLACE INTO presence VALUES(1,'seen',NULL,?,?)").run(now, now);
  db.close();
  for (const [sourceKind, sourceId] of [
    ['presence', String(now - 1)],
    ['presence', String(now)],
    ['reminder', reminder.id],
  ] as const) {
    const r = f.api.submit({
      sourceKind,
      sourceId,
      urgency: 'normal',
      channelOverride: 'desktop',
      dedupKey: sourceKind + ':' + sourceId,
      title: 'test',
      body: 'test',
    });
    assert.equal(r.decision, 'pending');
  }
  f.api.updatePreferences({ maxPerHour: 0 });
  await f.restart();
  await f.restart();
  assert.equal((await f.core.proactivity.ledger({ decision: 'pending' })).entries.length, 0);
  assert.deepEqual(
    (await f.core.proactivity.ledger({ decision: 'failed' })).entries.map(e => e.reason),
    Array(3).fill('obsolete_desktop_source'),
  );
});

test('R3 H6 replay resumes the pending push and returns its original caller projection only once', async t => {
  const f = await fixture(t);
  const request = randomUUID();
  const call = randomUUID();
  telegramOwner(f, request);
  f.buffer('first', 'A');
  f.buffer('second', 'B');
  f.failures.add('B');
  const generate = async () =>
    JSON.parse(await f.tool('briefing_generate', { deliver: true, force: true }, call));
  const pending = await generate();
  assert.equal(pending.outcome, 'deferred');
  assert.equal(pending.sections, null);
  f.buffer('later', 'A');
  await f.restart();
  telegramOwner(f, request);
  f.failures.clear();
  const done = await generate();
  assert.equal(done.id, pending.id);
  assert.equal(done.outcome, 'delivered');
  assert.equal(done.renderedText, '# Briefing\n\n## Digest\n### ops\n- first');
  assert.deepEqual(await generate(), done);
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'B'],
  );
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 1);
});

function completion(automationId: string, sequence: number, summary: string) {
  const time = new Date(now).toISOString();
  return {
    sequence,
    run: {
      id: randomUUID(),
      automationId,
      summary,
      status: 'succeeded' as const,
      startedAt: time,
      finishedAt: time,
      reason: null,
      error: null,
      stdout: null,
      conversationId: null,
      stagedBranch: null,
    },
  };
}

function submitRun(f: DeliveryFixture, { run }: ReturnType<typeof completion>, unavailable = false) {
  f.api.captureRoutine('run:' + run.id, f.ctx.use('automations').get(run.automationId)!);
  return f.api.submit({
    dedupKey: 'routine:' + run.automationId + ':' + run.id,
    sourceKind: 'routine',
    sourceId: run.id,
    automationId: run.automationId,
    urgency: 'normal',
    title: 'watch',
    body: run.summary,
    ...(unavailable ? { restrictToChannels: [] } : {}),
  });
}

test('R4 H1 inline short entries in every section remain pending for desktop and the other chat', async t => {
  const f = await fixture(t);
  const api = f.ctx.use('automations');
  const a = watch(f);
  await f.core.automations.update({ id: a.id, clearDeliveryTarget: true, deliveryChannel: 'both' });
  const item = completion(a.id, 1, 'short run');
  assert.equal(submitRun(f, item, true).decision, 'suppressed_no_channel');
  api.completedAfter = sequence => (sequence ? [] : [item]);
  api.list = () => [
    { ...api.get(a.id)!, enabled: false, disabledReason: 'expired', disabledAt: new Date(now).toISOString() },
  ];
  f.ctx.use('task').listTasksForBriefing = opts =>
    opts?.onlyActive
      ? []
      : ([
          {
            id: 'short',
            description: 'short task',
            resultSummary: null,
            error: null,
            status: 'completed',
            outreachOrigin: 'owner',
            endedAt: now,
          },
        ] as never);
  await f.core.memory.writeFact({
    type: 'workstream',
    fact: 'short fact',
    meta: { path: 'workstream/short', name: 'short', goal: 'short goal' },
  });
  f.api.submit({
    sourceKind: 'system',
    sourceId: 'short',
    dedupKey: 'short',
    urgency: 'digest',
    title: 'short digest',
    body: 'short digest',
  });
  telegramOwner(f, randomUUID());
  const inline = JSON.parse(await f.tool('briefing_generate', { deliver: false })) as Briefing;
  for (const section of [
    'digestItems',
    'taskChanges',
    'routineRuns',
    'routineDeactivations',
    'workstreams',
    'memoryFacts',
  ] as const)
    assert.equal(inline.sections?.[section].length, 1, section);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 1);
  const push = await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(push.sections, inline.sections);
  assert.equal(f.notices().length, 1);
  assert.deepEqual(f.sent, [{ chatId: 'B', text: inline.renderedText }]);
  assert.equal((await f.core.proactivity.preferences({})).usage.pendingDigestCount, 0);
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
});

test('R4 H2 pending dispatch leaves a recoverable gap while later completions are collected', async t => {
  const f = await fixture(t);
  const a = watch(f);
  const first = completion(a.id, 1, 'first result');
  const later = completion(a.id, 3, 'later result');
  const silent = completion(a.id, 2, '');
  const stream = [first, { ...silent, run: { ...silent.run, status: 'silent' as const } }, later];
  const attach = () => {
    f.ctx.use('automations').completedAfter = seq => stream.filter(item => item.sequence > seq);
  };
  attach();
  const channels = f.ctx.use('channels');
  const send = channels.sendToOwner;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  channels.sendToOwner = async (text, opts) => {
    if (!text.includes('first result')) return send(text, opts);
    await blocked;
    return { sentCount: 0, chatIds: [], failedChatIds: ['A'] };
  };
  const pending = submitRun(f, first);
  assert.equal(pending.decision, 'pending');
  assert.equal(submitRun(f, later, true).decision, 'suppressed_no_channel');
  try {
    await f.api.generateBriefing({ deliver: true });
    assert.equal(f.sent.length, 1);
    assert.match(f.sent[0]!.text, /later result/);
    assert.doesNotMatch(f.sent[0]!.text, /first result/);
  } finally {
    release();
  }
  assert.equal((await pending.delivery).decision, 'failed');
  await f.restart();
  attach();
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A', 'A'],
  );
  assert.match(f.sent[1]!.text, /first result/);
  assert.doesNotMatch(f.sent[1]!.text, /later result/);
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
});

async function routineWriter(f: DeliveryFixture, runId: string) {
  const a = watch(f, runId);
  f.api.captureRoutine('run:' + runId, a);
  const rootConversationId = await f.core.root();
  f.ctx.use('conversations').activeTurnOf = async () => ({
    rootConversationId,
    rootRequestId: randomUUID(),
    origin: 'routine',
    routine: { runId, automationId: a.id, name: runId },
  });
  return async (fact: string, goal: string) =>
    JSON.parse(
      await f.tool('memory_write', {
        type: 'workstream',
        fact,
        meta: { path: 'workstream/shared', name: 'shared', goal },
      }),
    );
}

const original = 'Alice Chen is VP of Engineering at Acme Corp.';
const richer = 'Alice Chen is VP of Engineering at Acme Corp in the Core Platform division.';

test('R4 H3 historical routine facts and workstream contributors stay unresolved after exact dedup', async t => {
  const f = await fixture(t);
  const old = await routineWriter(f, 'historical');
  const first = await old(original, 'historical goal');
  assert.equal(first.action, 'written');
  await f.restart(true, true);
  f.api.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'both' });
  f.advance(1000);
  const write = await routineWriter(f, 'later');
  const update = await write(original, 'updated goal');
  assert.equal(update.action, 'dedup_exact');
  assert.equal(update.factId, first.factId);
  assert.equal(f.ctx.use('memory').listRecords({ type: 'workstream' })[0]?.goal, 'updated goal');
  await f.restart();
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.deepEqual(f.sent, []);
});

test('R4 H3 a refinement inherits its muted predecessor even when the writer can reach A', async t => {
  const f = await fixture(t);
  f.api.setOverride({ scopeKind: 'topic', scopeId: 'ops', mode: 'muted' });
  const old = await routineWriter(f, 'restricted');
  const first = await old(original, 'restricted goal');
  assert.equal(first.action, 'written');
  f.api.removeOverride('topic', 'ops');
  f.advance(1000);
  const write = await routineWriter(f, 'new');
  const update = await write(richer, 'new goal');
  assert.equal(update.action, 'dedup_near_refined');
  assert.equal(update.supersededFactId, first.factId);
  await f.restart();
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.deepEqual(f.sent, []);
});

test('R4 H3 owner refinement retains routine evidence restrictions across upgrade and merge', async t => {
  const f = await fixture(t);
  const write = await routineWriter(f, 'historical');
  const first = await write(original, 'first goal');
  assert.equal(first.action, 'written');
  const update = await f.core.memory.writeFact({
    type: 'workstream',
    fact: richer,
    meta: { path: 'workstream/shared' },
  });
  assert.equal(update.action, 'dedup_near_refined');
  await f.api.generateBriefing({ deliver: true });
  assert.deepEqual(
    f.sent.map(m => m.chatId),
    ['A'],
  );
  assert.match(f.sent[0]!.text, /Core Platform/);
  await f.restart(true, true);
  f.api.updatePreferences({ quietHours: { enabled: false }, defaultDelivery: 'both' });
  f.advance(1000);
  const later = await routineWriter(f, 'later');
  assert.equal((await later(original, 'later goal')).action, 'dedup_near_merged');
  assert.equal((await f.api.generateBriefing({ deliver: true })).outcome, 'silent_no_changes');
  assert.equal(f.sent.length, 1);
});
