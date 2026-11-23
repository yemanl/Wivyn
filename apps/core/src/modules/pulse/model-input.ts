import { localDay } from '../../runtime/local-day.js';

export function localTime(at: number): string {
  const date = new Date(at);
  const offset = -date.getTimezoneOffset();
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${localDay(at).date}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

const instants = new Set([
  'at',
  'createdAt',
  'updatedAt',
  'expiredAt',
  'validFrom',
  'validUntil',
  'settleBy',
  'settledAt',
  'horizonAt',
  'created_at',
  'updated_at',
  'expired_at',
  'valid_from',
  'valid_until',
  'settle_by',
  'settled_at',
  'horizon_at',
  'first_seen',
  'last_evidence_at',
  'live_from',
]);

// Project time at the model boundary so journal rows and validation keep their original units.
export function modelInput(value: object, now: number): string {
  return JSON.stringify(
    { now: localTime(now), localDate: localDay(now).date, ...value },
    (key, item: unknown) => {
      if (instants.has(key) && typeof item === 'number') return localTime(item);
      if (key === 'recentAccess' && Array.isArray(item)) return item.map(at => localTime(at));
      return item;
    },
  );
}
