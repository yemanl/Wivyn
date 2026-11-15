export function localDay(at: number | string): { date: string; start: number; nextStart: number } {
  const instant = typeof at === 'string' ? new Date(`${at}T12:00:00`) : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('invalid_local_day');
  const year = instant.getFullYear(), month = instant.getMonth(), day = instant.getDate();
  const start = new Date(instant); start.setHours(0, 0, 0, 0);
  const next = new Date(start); next.setDate(next.getDate() + 1); next.setHours(0, 0, 0, 0);
  return { date: `${String(year).padStart(4,'0')}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`, start: start.getTime(), nextStart: next.getTime() };
}
