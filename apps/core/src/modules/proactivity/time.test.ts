import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModuleError, type QuietHoursConfig } from '@wivyn/protocol';
import {
  assertValidTimeZone,
  isInQuietHours,
  localDateTimeToUtcMs,
  localPartsInTimeZone,
  localDateKeyInTimeZone,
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

test('L1: DST ambiguity resolution handles non-1-hour backward transitions (Australia/Lord_Howe 30-min)', () => {
  // Australia/Lord_Howe falls back 30 minutes on 2026-04-05 at 02:00 (+11:00 -> +10:30).
  // 01:45 occurs twice: 2026-04-04T14:45:00Z (+11:00, earlier) and 2026-04-04T15:15:00Z (+10:30, later).
  const earlierUtc = localDateTimeToUtcMs(2026, 4, 5, 1, 45, 'Australia/Lord_Howe');
  assert.equal(new Date(earlierUtc).toISOString(), '2026-04-04T14:45:00.000Z');
  assert.equal(localPartsInTimeZone(earlierUtc, 'Australia/Lord_Howe').minuteOfDay, 1 * 60 + 45);

  // Spring-forward 30-minute gap on 2026-10-04 at 02:00 (+10:30 -> +11:00): 02:15 does not exist -> 02:30 (+11:00) = 15:30Z.
  const gapUtc = localDateTimeToUtcMs(2026, 10, 4, 2, 15, 'Australia/Lord_Howe');
  assert.equal(new Date(gapUtc).toISOString(), '2026-10-03T15:30:00.000Z');
  assert.equal(localPartsInTimeZone(gapUtc, 'Australia/Lord_Howe').minuteOfDay, 2 * 60 + 30);
});
