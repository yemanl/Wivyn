import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Reminder } from '@wivyn/protocol';
import { openCore } from '../../testing/core.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { DEFAULT_QUIET_HOURS, isInQuietHours } from './reminders.js';

function localTime(hour: number, minute: number): number {
  return new Date(2026, 10, 21, hour, minute, 0, 0).getTime();
}

test('isInQuietHours handles overnight, daytime, disabled, and equal-boundary ranges', () => {
  assert.equal(isInQuietHours(localTime(22, 59), DEFAULT_QUIET_HOURS), false);
  assert.equal(isInQuietHours(localTime(23, 0), DEFAULT_QUIET_HOURS), true);
  assert.equal(isInQuietHours(localTime(2, 30), DEFAULT_QUIET_HOURS), true);
  assert.equal(isInQuietHours(localTime(7, 59), DEFAULT_QUIET_HOURS), true);
  assert.equal(isInQuietHours(localTime(8, 0), DEFAULT_QUIET_HOURS), false);

  const daytime = { enabled: true, startMinute: 13 * 60, endMinute: 15 * 60 };
  assert.equal(isInQuietHours(localTime(12, 59), daytime), false);
  assert.equal(isInQuietHours(localTime(13, 0), daytime), true);
  assert.equal(isInQuietHours(localTime(14, 59), daytime), true);
  assert.equal(isInQuietHours(localTime(15, 0), daytime), false);

  assert.equal(isInQuietHours(localTime(2, 0), { ...DEFAULT_QUIET_HOURS, enabled: false }), false);
  assert.equal(isInQuietHours(localTime(2, 0), { enabled: true, startMinute: 600, endMinute: 600 }), false);
});

test('reminders persist, fire on schedule, honor quiet hours when requested, and can be dismissed or cancelled', async () => {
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
    const quiet = await core.pulse.quietHours({});
    assert.deepEqual(quiet, DEFAULT_QUIET_HOURS);

    const conversationId = await core.root();
    // Explicit alarm fires even during quiet hours (respectQuietHours = false).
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

    // Update quiet hours and verify persistence.
    const updated = await core.pulse.quietHours({
      settings: { enabled: true, startMinute: 24 * 60 - 30, endMinute: 9 * 60 },
    });
    assert.deepEqual(updated, { enabled: true, startMinute: 23 * 60 + 30, endMinute: 9 * 60 });
    assert.deepEqual(await core.pulse.quietHours({}), updated);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
