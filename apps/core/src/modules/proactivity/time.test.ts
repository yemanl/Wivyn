import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModuleError, type QuietHoursConfig } from '@wivyn/protocol';
import {
  assertValidTimeZone,
  isInQuietHours,
  localDateKeyInTimeZone,
  localPartsInTimeZone,
  quietWindowStartMs,
  slotScheduledMsInTimeZone,
  startOfDayMsInTimeZone,
} from './time.js';

test('assertValidTimeZone accepts valid IANA zones and rejects invalid ones with invalid_timezone', () => {
  assert.equal(assertValidTimeZone('UTC'), 'UTC');
  assert.equal(assertValidTimeZone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.equal(assertValidTimeZone('America/Los_Angeles'), 'America/Los_Angeles');

  for (const bad of ['', '   ', 'Mars/Phobos', 'Not/A_Zone', 'GMT+99']) {
    assert.throws(
      () => assertValidTimeZone(bad),
      err => err instanceof ModuleError && err.code === 'invalid_timezone',
      `Expected invalid_timezone for ${JSON.stringify(bad)}`,
    );
  }
});

test('isInQuietHours evaluates overnight, daytime, equal-boundary, disabled, and cross-timezone ranges', () => {
  // 2026-06-15T15:00:00Z -> 23:00 in Asia/Shanghai (UTC+8), 08:00 in America/Los_Angeles (PDT, UTC-7), 15:00 in UTC.
  const t15Utc = Date.parse('2026-06-15T15:00:00Z');
  const shanghaiNight: QuietHoursConfig = {
    enabled: true,
    startMinute: 23 * 60,
    endMinute: 8 * 60,
    timezone: 'Asia/Shanghai',
  };
  const laNight: QuietHoursConfig = {
    enabled: true,
    startMinute: 23 * 60,
    endMinute: 8 * 60,
    timezone: 'America/Los_Angeles',
  };
  const utcNight: QuietHoursConfig = {
    enabled: true,
    startMinute: 23 * 60,
    endMinute: 8 * 60,
    timezone: 'UTC',
  };

  assert.equal(isInQuietHours(t15Utc - 60_000, shanghaiNight), false); // 22:59 Shanghai
  assert.equal(isInQuietHours(t15Utc, shanghaiNight), true); // 23:00 Shanghai (inclusive)
  assert.equal(isInQuietHours(t15Utc, laNight), false); // 08:00 LA (exclusive end)
  assert.equal(isInQuietHours(t15Utc - 60_000, laNight), true); // 07:59 LA
  assert.equal(isInQuietHours(t15Utc, utcNight), false); // 15:00 UTC

  // Daytime quiet window 13:00-15:00 UTC
  const daytime: QuietHoursConfig = {
    enabled: true,
    startMinute: 13 * 60,
    endMinute: 15 * 60,
    timezone: 'UTC',
  };
  assert.equal(isInQuietHours(Date.parse('2026-06-15T12:59:00Z'), daytime), false);
  assert.equal(isInQuietHours(Date.parse('2026-06-15T13:00:00Z'), daytime), true);
  assert.equal(isInQuietHours(Date.parse('2026-06-15T14:59:00Z'), daytime), true);
  assert.equal(isInQuietHours(Date.parse('2026-06-15T15:00:00Z'), daytime), false);

  // Disabled & equal boundary
  assert.equal(isInQuietHours(t15Utc, { ...shanghaiNight, enabled: false }), false);
  assert.equal(
    isInQuietHours(t15Utc, { enabled: true, startMinute: 600, endMinute: 600, timezone: 'UTC' }),
    false,
  );
});

test('timezone math handles DST spring-forward and fall-back transitions accurately', () => {
  const tz = 'America/Los_Angeles';

  // Spring forward: 2026-03-08 02:00 PST (10:00Z) jumps to 03:00 PDT (10:00Z).
  const beforeJump = Date.parse('2026-03-08T09:59:00Z'); // 01:59 PST
  const atJump = Date.parse('2026-03-08T10:00:00Z'); // 03:00 PDT
  assert.equal(localPartsInTimeZone(beforeJump, tz).hour, 1);
  assert.equal(localPartsInTimeZone(beforeJump, tz).minute, 59);
  assert.equal(localPartsInTimeZone(atJump, tz).hour, 3);
  assert.equal(localPartsInTimeZone(atJump, tz).minute, 0);

  // Local midnight on 2026-03-08 is 08:00Z; next day 2026-03-09 midnight is 07:00Z (23-hour day!).
  const mar8Start = startOfDayMsInTimeZone(atJump, tz);
  const mar9Start = startOfDayMsInTimeZone(Date.parse('2026-03-09T12:00:00Z'), tz);
  assert.equal(mar8Start, Date.parse('2026-03-08T08:00:00Z'));
  assert.equal(mar9Start, Date.parse('2026-03-09T07:00:00Z'));
  assert.equal((mar9Start - mar8Start) / 3_600_000, 23);

  // Morning briefing slot 08:30 PDT on 2026-03-08 is 15:30Z.
  assert.equal(
    slotScheduledMsInTimeZone('2026-03-08', 8 * 60 + 30, tz),
    Date.parse('2026-03-08T15:30:00Z'),
  );
  // Nonexistent 02:30 gap time resolves cleanly to 03:00 PDT (10:00Z).
  assert.equal(
    slotScheduledMsInTimeZone('2026-03-08', 2 * 60 + 30, tz),
    Date.parse('2026-03-08T10:00:00Z'),
  );

  // Overnight quiet window 23:00-08:00 checked at 03:00 PDT started on 2026-03-07 23:00 PST (2026-03-08T07:00:00Z).
  const laQuiet: QuietHoursConfig = { enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: tz };
  assert.equal(isInQuietHours(atJump, laQuiet), true);
  assert.equal(quietWindowStartMs(atJump, laQuiet), Date.parse('2026-03-08T07:00:00Z'));

  // Fall back: 2026-11-01 02:00 PDT (09:00Z) falls back to 01:00 PST (09:00Z).
  const nov1Start = startOfDayMsInTimeZone(Date.parse('2026-11-01T15:00:00Z'), tz);
  const nov2Start = startOfDayMsInTimeZone(Date.parse('2026-11-02T15:00:00Z'), tz);
  assert.equal(nov1Start, Date.parse('2026-11-01T07:00:00Z'));
  assert.equal(nov2Start, Date.parse('2026-11-02T08:00:00Z'));
  assert.equal((nov2Start - nov1Start) / 3_600_000, 25);
  assert.equal(localDateKeyInTimeZone(Date.parse('2026-11-01T07:00:00Z'), tz), '2026-11-01');
  // Ambiguous 01:30 on 2026-11-01 resolves to earlier occurrence (08:30Z, PDT).
  assert.equal(
    slotScheduledMsInTimeZone('2026-11-01', 1 * 60 + 30, tz),
    Date.parse('2026-11-01T08:30:00Z'),
  );
  // Morning briefing 08:30 PST on 2026-11-01 is 16:30Z.
  assert.equal(
    slotScheduledMsInTimeZone('2026-11-01', 8 * 60 + 30, tz),
    Date.parse('2026-11-01T16:30:00Z'),
  );
});
