import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, type ModuleEvent } from '@wivyn/protocol';
import { schedule as protocolSchedule } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import scheduleModule from './index.js';
import {
  computeDeadlineReminderOffsets,
  detectConflicts,
  planDay,
  rescheduleWithCascade,
} from './planner.js';
import { DEFAULT_SCHEDULE_PREFS, HOUR_MS, MINUTE_MS } from './schema.js';
import { openScheduleStore } from './store.js';

function localMs(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function localIso(year: number, month: number, day: number, hour: number, minute = 0): string {
  return new Date(localMs(year, month, day, hour, minute)).toISOString();
}

test('SQLite persistence stores items, blocks, and prefs across reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-schedule-store-'));
  const now = () => localMs(2026, 11, 25, 8, 30);
  try {
    const store1 = openScheduleStore(dir, now);
    assert.deepEqual(store1.getPrefs(), DEFAULT_SCHEDULE_PREFS);

    const updatedPrefs = store1.setPrefs({ bufferMinutes: 10, eventKitCalendarName: 'Study' });
    assert.equal(updatedPrefs.bufferMinutes, 10);
    assert.equal(updatedPrefs.eventKitCalendarName, 'Study');

    const item = store1.upsertItem({
      kind: 'deadline',
      title: 'Compiler Lab 3',
      notes: 'From QQ course group notice',
      dueAt: localIso(2026, 11, 27, 23, 59),
      durationMinutes: 90,
      priority: 'urgent',
      energy: 'high',
      checklist: ['Finish lexer tests', 'Write report PDF', 'Upload to Canvas'],
      source: 'quick_capture',
      sourceSnippet: '老师通知：周五晚23:59前提交实验三',
    });

    const block = store1.upsertBlock({
      itemId: item.id,
      title: 'Compiler Lab 3 — Lexer',
      startAt: localIso(2026, 11, 25, 9, 30),
      endAt: localIso(2026, 11, 25, 11, 0),
      locked: true,
    });
    store1.close();

    const store2 = openScheduleStore(dir, now);
    try {
      const reloadedItem = store2.getItem(item.id);
      assert.ok(reloadedItem);
      assert.equal(reloadedItem.title, 'Compiler Lab 3');
      assert.deepEqual(reloadedItem.checklist, [
        'Finish lexer tests',
        'Write report PDF',
        'Upload to Canvas',
      ]);
      assert.equal(reloadedItem.priority, 'urgent');
      assert.equal(reloadedItem.source, 'quick_capture');

      const reloadedBlock = store2.getBlock(block.id);
      assert.ok(reloadedBlock);
      assert.equal(reloadedBlock.itemId, item.id);
      assert.equal(reloadedBlock.locked, true);

      const reloadedPrefs = store2.getPrefs();
      assert.equal(reloadedPrefs.bufferMinutes, 10);
      assert.equal(reloadedPrefs.eventKitCalendarName, 'Study');
    } finally {
      store2.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectConflicts flags overlapping active items and blocks while honoring excludeId and status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-schedule-conflicts-'));
  const now = () => localMs(2026, 11, 25, 8, 0);
  const store = openScheduleStore(dir, now);
  try {
    const meeting = store.upsertItem({
      kind: 'event',
      title: 'Advisor Sync',
      startAt: localIso(2026, 11, 25, 10, 0),
      endAt: localIso(2026, 11, 25, 11, 0),
    });
    store.upsertItem({
      kind: 'event',
      title: 'Cancelled Talk',
      startAt: localIso(2026, 11, 25, 10, 0),
      endAt: localIso(2026, 11, 25, 11, 0),
      status: 'cancelled',
    });
    const block = store.upsertBlock({
      title: 'Deep Focus',
      startAt: localIso(2026, 11, 25, 10, 30),
      endAt: localIso(2026, 11, 25, 11, 30),
    });
    store.upsertBlock({
      title: 'Skipped Block',
      startAt: localIso(2026, 11, 25, 10, 30),
      endAt: localIso(2026, 11, 25, 11, 30),
      status: 'skipped',
    });

    const items = store.listItems({ includeCompleted: true });
    const blocks = store.listBlocks({ includeSkipped: true });

    const hits = detectConflicts(items, blocks, localMs(2026, 11, 25, 10, 15), localMs(2026, 11, 25, 10, 45));
    assert.equal(hits.length, 2);
    assert.equal(hits[0]!.id, meeting.id);
    assert.equal(hits[0]!.overlapMinutes, 30);
    assert.equal(hits[1]!.id, block.id);
    assert.equal(hits[1]!.overlapMinutes, 15);

    const excluded = detectConflicts(
      items,
      blocks,
      localMs(2026, 11, 25, 10, 15),
      localMs(2026, 11, 25, 10, 45),
      meeting.id,
    );
    assert.equal(excluded.length, 1);
    assert.equal(excluded[0]!.id, block.id);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('planDay respects buffers, fixed events, locked blocks, high-energy window, and capacity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-schedule-plan-'));
  const now = () => localMs(2026, 11, 25, 8, 0);
  const store = openScheduleStore(dir, now);
  try {
    const prefs = store.setPrefs({
      dayStartMinute: 9 * 60,
      dayEndMinute: 14 * 60,
      bufferMinutes: 15,
      highEnergyStartMinute: 9 * 60 + 30,
      highEnergyEndMinute: 12 * 60,
    });

    // Fixed event from 11:00 to 12:00.
    store.upsertItem({
      kind: 'event',
      title: 'Algorithms Lecture',
      startAt: localIso(2026, 11, 25, 11, 0),
      endAt: localIso(2026, 11, 25, 12, 0),
    });

    const highEnergyTask = store.upsertItem({
      kind: 'task',
      title: 'Write Proof Section',
      durationMinutes: 60,
      priority: 'high',
      energy: 'high',
    });
    const lowEnergyTask = store.upsertItem({
      kind: 'task',
      title: 'Submit Reimbursement Form',
      durationMinutes: 45,
      priority: 'normal',
      energy: 'low',
    });
    const tooLongTask = store.upsertItem({
      kind: 'task',
      title: 'Full Codebase Rewrite',
      durationMinutes: 300,
      priority: 'low',
      energy: 'medium',
    });

    const lockedBlock = store.upsertBlock({
      title: 'Lunch Break',
      startAt: localIso(2026, 11, 25, 12, 15),
      endAt: localIso(2026, 11, 25, 12, 45),
      locked: true,
    });

    const plan = planDay('2026-11-25', store.listItems(), [lockedBlock], prefs);
    assert.equal(plan.applied, false);
    assert.equal(plan.blocks.length, 2);
    assert.deepEqual(plan.unplacedIds, [tooLongTask.id]);

    const highPlaced = plan.blocks.find(b => b.itemId === highEnergyTask.id);
    const lowPlaced = plan.blocks.find(b => b.itemId === lowEnergyTask.id);
    assert.ok(highPlaced);
    assert.ok(lowPlaced);

    // High-energy task lands inside 09:30-10:45 (15m buffer before 11:00 lecture).
    assert.equal(Date.parse(highPlaced.startAt), localMs(2026, 11, 25, 9, 30));
    assert.equal(Date.parse(highPlaced.endAt), localMs(2026, 11, 25, 10, 30));

    // Low-energy task lands after locked lunch + 15m buffer (13:00-13:45), outside high-energy window.
    assert.equal(Date.parse(lowPlaced.startAt), localMs(2026, 11, 25, 13, 0));
    assert.equal(Date.parse(lowPlaced.endAt), localMs(2026, 11, 25, 13, 45));
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('rescheduleWithCascade pushes overlapping unlocked blocks around fixed events', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-schedule-cascade-'));
  const now = () => localMs(2026, 11, 25, 8, 0);
  const store = openScheduleStore(dir, now);
  try {
    // Fixed event at 11:00-12:00.
    store.upsertItem({
      kind: 'event',
      title: 'Lab Seminar',
      startAt: localIso(2026, 11, 25, 11, 0),
      endAt: localIso(2026, 11, 25, 12, 0),
    });

    const blockA = store.upsertBlock({
      title: 'Block A',
      startAt: localIso(2026, 11, 25, 9, 0),
      endAt: localIso(2026, 11, 25, 10, 0),
    });
    const blockB = store.upsertBlock({
      title: 'Block B',
      startAt: localIso(2026, 11, 25, 10, 0),
      endAt: localIso(2026, 11, 25, 10, 45),
    });
    const blockC = store.upsertBlock({
      title: 'Block C',
      startAt: localIso(2026, 11, 25, 12, 15),
      endAt: localIso(2026, 11, 25, 13, 15),
    });

    // Shift Block A +45m to 09:45-10:45 -> collides with Block B (10:00-10:45).
    // Block B cannot fit before 11:00 fixed seminar, so it jumps to 12:15-13:00.
    // That collides with Block C (12:15-13:15), cascading Block C to 13:15-14:15!
    const result = rescheduleWithCascade(store, blockA.id, 'block', { shiftMinutes: 45 });
    assert.equal(Date.parse(result.targetStartAt), localMs(2026, 11, 25, 9, 45));
    assert.equal(Date.parse(result.targetEndAt), localMs(2026, 11, 25, 10, 45));
    assert.equal(result.conflicts.length, 0);
    assert.equal(result.movedBlocks.length, 2);

    const movedB = store.getBlock(blockB.id)!;
    const movedC = store.getBlock(blockC.id)!;
    assert.equal(Date.parse(movedB.startAt), localMs(2026, 11, 25, 12, 15));
    assert.equal(Date.parse(movedB.endAt), localMs(2026, 11, 25, 13, 0));
    assert.equal(Date.parse(movedC.startAt), localMs(2026, 11, 25, 13, 15));
    assert.equal(Date.parse(movedC.endAt), localMs(2026, 11, 25, 14, 15));
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('computeDeadlineReminderOffsets produces stepped future reminders by priority', () => {
  const nowMs = localMs(2026, 11, 25, 10, 0);
  const dueFar = localMs(2026, 11, 28, 20, 0);

  const urgent = computeDeadlineReminderOffsets(dueFar, 'urgent', nowMs);
  assert.deepEqual(
    urgent.map(r => r.atMs),
    [dueFar - 48 * HOUR_MS, localMs(2026, 11, 28, 9, 0), dueFar - 2 * HOUR_MS],
  );

  const normal = computeDeadlineReminderOffsets(dueFar, 'normal', nowMs);
  assert.deepEqual(
    normal.map(r => r.atMs),
    [dueFar - 24 * HOUR_MS, dueFar - 2 * HOUR_MS],
  );

  // Only future offsets survive when deadline is soon (4 hours away).
  const dueSoon = nowMs + 4 * HOUR_MS;
  const soonHigh = computeDeadlineReminderOffsets(dueSoon, 'high', nowMs);
  assert.deepEqual(
    soonHigh.map(r => r.atMs),
    [dueSoon - 2 * HOUR_MS],
  );

  // Past deadline yields none.
  assert.deepEqual(computeDeadlineReminderOffsets(nowMs - MINUTE_MS, 'urgent', nowMs), []);
});

test('EventKit outbox queues writes, applies acks, and inbound sync avoids echo loops', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-schedule-ek-'));
  const now = () => localMs(2026, 11, 25, 8, 0);
  const store = openScheduleStore(dir, now);
  try {
    const ev = store.upsertItem({
      kind: 'event',
      title: 'TA Office Hours',
      location: 'Gates 402',
      startAt: localIso(2026, 11, 25, 15, 0),
      endAt: localIso(2026, 11, 25, 16, 0),
    });

    const pending1 = store.pendingEventKitWrites();
    assert.equal(pending1.length, 1);
    assert.equal(pending1[0]!.op, 'upsert');
    assert.equal(pending1[0]!.entityKind, 'item');
    assert.equal(pending1[0]!.entityId, ev.id);
    assert.equal(pending1[0]!.externalId, null);

    // Ack writes back externalId and clears outbox.
    const ackRes = store.ackEventKitWrites([{ id: pending1[0]!.id, externalId: 'ek-event-101', ok: true }]);
    assert.equal(ackRes.acknowledged, 1);
    assert.equal(store.pendingEventKitWrites().length, 0);
    assert.equal(store.getItem(ev.id)?.externalId, 'ek-event-101');

    // Deleting synced item enqueues a delete outbox op with externalId.
    assert.equal(store.deleteItem(ev.id), true);
    const pendingDel = store.pendingEventKitWrites();
    assert.equal(pendingDel.length, 1);
    assert.equal(pendingDel[0]!.op, 'delete');
    assert.equal(pendingDel[0]!.externalId, 'ek-event-101');
    store.ackEventKitWrites([{ id: pendingDel[0]!.id, ok: true }]);
    assert.equal(store.pendingEventKitWrites().length, 0);

    // Inbound EventKit sync creates/updates/deletes without re-enqueuing outbox entries!
    const sync1 = store.syncFromEventKit([
      {
        externalId: 'ek-apple-1',
        title: 'Dentist',
        location: 'Downtown Clinic',
        startAt: localIso(2026, 11, 26, 14, 0),
        endAt: localIso(2026, 11, 26, 15, 0),
      },
    ]);
    assert.deepEqual(sync1, { created: 1, updated: 0, deleted: 0 });
    assert.equal(store.pendingEventKitWrites().length, 0);
    assert.equal(store.getItemByExternalId('ek-apple-1')?.source, 'eventkit');

    const sync2 = store.syncFromEventKit(
      [
        {
          externalId: 'ek-apple-1',
          title: 'Dentist (Rescheduled)',
          startAt: localIso(2026, 11, 26, 16, 0),
          endAt: localIso(2026, 11, 26, 17, 0),
        },
      ],
      [],
    );
    assert.deepEqual(sync2, { created: 0, updated: 1, deleted: 0 });
    assert.equal(store.getItemByExternalId('ek-apple-1')?.title, 'Dentist (Rescheduled)');
    assert.equal(store.pendingEventKitWrites().length, 0);

    const sync3 = store.syncFromEventKit([], ['ek-apple-1']);
    assert.deepEqual(sync3, { created: 0, updated: 0, deleted: 1 });
    assert.equal(store.getItemByExternalId('ek-apple-1'), null);
    assert.equal(store.pendingEventKitWrites().length, 0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('schedule module integrates via protocol contract, ModuleApis, prompt section, and tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-schedule-rt-'));
  const events: ModuleEvent[] = [];
  const now = () => localMs(2026, 11, 25, 9, 0);
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now,
    onEvent: e => events.push(e),
    modules: [
      defineModule(() => ({
        name: 'conversations',
        api: {
          idOf: async () => 'root-conv',
          inputState: async () => ({ root: true }),
        },
      })),
      scheduleModule,
      defineModule(c => ({
        name: 'fixture-schedule',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  const client = createClient(protocolSchedule, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    const api = ctx.use('schedule');
    // Empty prompt summary returns undefined.
    assert.equal(api.promptSummary(now()), undefined);
    const scheduleExt = host.extension('schedule');
    const guideSection = scheduleExt?.sections?.find(s => s.key === 'schedule_guide');
    assert.ok(guideSection, 'schedule module must expose static schedule_guide section');
    const guideText = await guideSection.render({} as never, BACKGROUND_CONTEXT);
    assert.ok(typeof guideText === 'string' && guideText.includes('tool_search') && guideText.includes('schedule_capture'));

    // Tool metadata check: effect: 'none', zero waitsOnOwner.
    const tools = new Map(ctx.tools().map(t => [t.name, t]));
    assert.equal(tools.get('schedule_capture')?.effect, 'none');
    assert.equal(tools.get('schedule_overview')?.effect, 'none');
    assert.equal(tools.get('schedule_plan_day')?.effect, 'none');
    assert.equal(tools.get('schedule_update')?.effect, 'none');

    // Batch capture via API: 1 fixed event + 1 urgent deadline within 48h + 1 task.
    const captured = api.captureItems([
      {
        kind: 'event',
        title: 'OS Seminar',
        location: 'Bldg 3',
        startAt: localIso(2026, 11, 25, 14, 0),
        endAt: localIso(2026, 11, 25, 15, 30),
        source: 'chat',
      },
      {
        kind: 'deadline',
        title: 'Submit OS Homework 5',
        dueAt: localIso(2026, 11, 26, 23, 59),
        durationMinutes: 60,
        priority: 'urgent',
        energy: 'high',
        checklist: ['Run grade script', 'Zip submission'],
        source: 'quick_capture',
      },
    ]);
    assert.equal(captured.items.length, 2);
    assert.ok(captured.reminderSuggestions.length >= 2);

    // Plan and apply via protocol client (validating protocol input/output schemas!).
    const planned = await client.planDay({ date: '2026-11-25', apply: true });
    assert.equal(planned.applied, true);
    assert.equal(planned.blocks.length, 1);

    // Prompt section is populated, <= 1200 chars, and stays byte-identical across intra-day clock ticks
    // (anchored to local day boundaries instead of a sliding 48h clock).
    const prompt = api.promptSummary(now());
    assert.ok(prompt);
    assert.ok(prompt.length <= 1_200);
    assert.match(prompt, /OS Seminar/);
    assert.match(prompt, /Submit OS Homework 5/);
    const laterSameDay = api.promptSummary(now() + 6 * 60 * 60 * 1000);
    assert.equal(laterSameDay, prompt, 'schedule promptSummary must stay cache-stable within the same local day');

    // Overview + EventKit writes + prefs over protocol client.
    const overview = await client.overview({ date: '2026-11-25', days: 2 });
    assert.equal(overview.blocks.length, 1);
    assert.ok(overview.deadlines.some(d => d.title === 'Submit OS Homework 5'));

    const writes = await client.pendingEventKitWrites({});
    assert.ok(writes.writes.length >= 2);
    const acked = await client.ackEventKitWrites({
      acks: writes.writes.map((w, i) => ({ id: w.id, externalId: `ek-${i}`, ok: true })),
    });
    assert.equal(acked.acknowledged, writes.writes.length);

    const updatedPrefs = await client.prefs({ prefs: { bufferMinutes: 20 } });
    assert.equal(updatedPrefs.bufferMinutes, 20);
    assert.ok(events.some(e => e.module === 'schedule' && e.event === 'changed'));
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
