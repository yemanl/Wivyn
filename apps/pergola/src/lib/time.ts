// Display only: times are shown in the owner's local zone unless a caller passes another.
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
// Intl's zh-CN numeric dates read "10/21"; Chinese prose wants "10月21日".
const day = (at: number) => { const d = new Date(at); return `${d.getMonth() + 1}月${d.getDate()}日`; };
const dayWithYear = (at: number) => `${new Date(at).getFullYear()}年${day(at)}`;

const startOfDay = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
const DAY_MS = 86_400_000;

/** "刚刚", "12 分钟前", "14:20", "昨天 14:20", "10月20日", "2025年3月2日". */
export function relativeTime(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  const ago = now - at;
  if (ago >= 0 && ago < 60_000) return '刚刚';
  if (ago >= 0 && ago < 3_600_000) return `${Math.floor(ago / 60_000)} 分钟前`;
  const today = startOfDay(now);
  if (at >= today && at < today + DAY_MS) return clock.format(at);
  if (at >= today - DAY_MS && at < today) return `昨天 ${clock.format(at)}`;
  return new Date(at).getFullYear() === new Date(now).getFullYear() ? day(at) : dayWithYear(at);
}

/** A future moment, for "next run": "今天 08:00", "明天 08:00", "10月24日 08:00". */
export function upcomingTime(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  const today = startOfDay(now);
  const prefix = at < today + DAY_MS ? '今天' : at < today + 2 * DAY_MS ? '明天' : day(at);
  return `${prefix} ${clock.format(at)}`;
}

export const isToday = (iso: string, now = Date.now()) => Date.parse(iso) >= startOfDay(now);

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
