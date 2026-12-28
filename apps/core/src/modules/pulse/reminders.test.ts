import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QuietHoursConfig, Reminder } from '@wivyn/protocol';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { defaultTimeZone, isInQuietHours } from '../proactivity/time.js';

function localTime(hour: number, minute: number): number {
  return new Date(2026, 10, 21, hour, minute, 0, 0).getTime();
}

test('isInQuietHours handles overnight, daytime, disabled, and equal-boundary ranges', () => {
  const tz = defaultTimeZone();
  const defaultQuiet: QuietHoursConfig = { enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: tz };
  assert.equal(isInQuietHours(localTime(22, 59), defaultQuiet), false);
  assert.equal(isInQuietHours(localTime(23, 0), defaultQuiet), true);
  assert.equal(isInQuietHours(localTime(2, 30), defaultQuiet), true);
  assert.equal(isInQuietHours(localTime(7, 59), defaultQuiet), true);
  assert.equal(isInQuietHours(localTime(8, 0), defaultQuiet), false);

  const daytime: QuietHoursConfig = { enabled: true, startMinute: 13 * 60, endMinute: 15 * 60, timezone: tz };
  assert.equal(isInQuietHours(localTime(12, 59), daytime), false);
  assert.equal(isInQuietHours(localTime(13, 0), daytime), true);
  assert.equal(isInQuietHours(localTime(14, 59), daytime), true);
  assert.equal(isInQuietHours(localTime(15, 0), daytime), false);

  assert.equal(isInQuietHours(localTime(2, 0), { ...defaultQuiet, enabled: false }), false);
  assert.equal(isInQuietHours(localTime(2, 0), { enabled: true, startMinute: 600, endMinute: 600, timezone: tz }), false);
});

test('reminders persist, fire on schedule, honor proactivity quiet hours when requested, and can be dismissed or cancelled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-reminders-'));
  let now = localTime(2, 0);
  let ctx!: ModuleContext;
  const extra = [
    defineModule(c => ({
      name: 'fixture-reminders',
      start() {
        ctx = c;
      },
    })),
  ];
  let core = await openCore(root, { now: () => now, extra });
  const firedEvents = () =>
    core.events.filter(e => e.module === 'pulse' && e.event === 'reminder').map(e => e.payload as Reminder);
  try {
    const initialPrefs = await core.proactivity.preferences({});
    assert.equal(initialPrefs.preferences.quietHours.enabled, true);
    assert.equal(initialPrefs.preferences.quietHours.startMinute, 23 * 60);
    assert.equal(initialPrefs.preferences.quietHours.endMinute, 8 * 60);

    const conversationId = await core.root();
    // Explicit alarm fires even during quiet hours (respectQuietHours = false -> urgency 'urgent').
    const explicit = await core.pulse.reminderCreate({
      title: '检查构建结果',
      body: '看看 nightly 有没有跑绿',
      dueAt: new Date(localTime(2, 10)).toISOString(),
      conversationId,
      respectQuietHours: false,
    });
    // Background reminder respects quiet hours and waits until 08:00.
    const quietRespecting = await core.pulse.reminderCreate({
      title: '早安',
      body: '昨晚有个新想法',
      dueAt: new Date(localTime(2, 10)).toISOString(),
      respectQuietHours: true,
    });
    // Cancelled reminder never fires.
    const toCancel = await core.pulse.reminderCreate({
      title: '不用提醒了',
      dueAt: new Date(localTime(2, 10)).toISOString(),
    });
    assert.deepEqual(await core.pulse.reminderCancel({ id: toCancel.id }), { cancelled: true });

    await ctx.use('pulse').drainDue();
    assert.equal(firedEvents().length, 0);

    // Advance to 02:10: only the explicit reminder fires.
    now = localTime(2, 10);
    await ctx.use('pulse').drainDue();
    const fired = firedEvents();
    assert.equal(fired.length, 1);
    assert.equal(fired[0]!.id, explicit.id);
    assert.equal(fired[0]!.status, 'fired');
    assert.equal(fired[0]!.conversationId, conversationId);

    // Survives restart and still holds the quiet-hours-deferred reminder.
    await core.close();
    core = await openCore(root, { now: () => now, extra });

    const active = await core.pulse.reminders({});
    assert.deepEqual(
      active.reminders.map(r => [r.id, r.status]),
      [
        [explicit.id, 'fired'],
        [quietRespecting.id, 'pending'],
      ],
    );

    // Dismiss the fired reminder.
    assert.deepEqual(await core.pulse.reminderDismiss({ id: explicit.id }), { dismissed: true });

    // Advance past quiet hours (08:00): the deferred reminder now fires.
    now = localTime(8, 0);
    await ctx.use('pulse').drainDue();
    const firedAfterRestart = firedEvents();
    assert.equal(firedAfterRestart.length, 1);
    assert.equal(firedAfterRestart[0]!.id, quietRespecting.id);
    assert.equal(firedAfterRestart[0]!.status, 'fired');

    // Update quiet hours via proactivity and verify persistence.
    const updated = await core.proactivity.updatePreferences({
      quietHours: { enabled: true, startMinute: 24 * 60 - 30, endMinute: 9 * 60 },
    });
    assert.equal(updated.preferences.quietHours.startMinute, 23 * 60 + 30);
    assert.equal(updated.preferences.quietHours.endMinute, 9 * 60);
    assert.deepEqual((await core.proactivity.preferences({})).preferences.quietHours, updated.preferences.quietHours);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
