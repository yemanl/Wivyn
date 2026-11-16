type Usage = { day: number; kind: string; input: number; output: number; fault: string | null };
type Compaction = { task: string; day: number; elapsedMs: number; degraded: boolean };
export function numericSummary(values: readonly number[]) {
  const ordered = [...values].sort((a, b) => a - b), n = ordered.length;
  const mean = n ? ordered.reduce((sum, value) => sum + value, 0) / n : null;
  const percentile = (fraction: number) => ordered[Math.max(0, Math.ceil(n * fraction) - 1)] ?? null;
  return { n, min: ordered[0] ?? null, max: ordered.at(-1) ?? null, mean, populationSD: mean === null ? null : Math.sqrt(ordered.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n), p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}
export function usageSummary(usage: readonly Usage[]) {
  const totals: Record<string, { requests: number; inputTokens: number; outputTokens: number; faults: Record<string, number> }> = {};
  for (const row of usage) {
    const group = totals[row.kind] ??= { requests: 0, inputTokens: 0, outputTokens: 0, faults: {} };
    group.requests++; group.inputTokens += row.input; group.outputTokens += row.output;
    if (row.fault) group.faults[row.fault] = (group.faults[row.fault] ?? 0) + 1;
  }
  return totals;
}
function compactionSummary(rows: readonly Compaction[]) {
  const summarize = (items: readonly Compaction[]) => ({ calls: items.length, triggers: new Set(items.map(row => row.task)).size, degraded: items.filter(row => row.degraded).length, elapsedMs: numericSummary(items.map(row => row.elapsedMs)) });
  return { ...summarize(rows), byDay: [...new Set(rows.map(row => row.day))].sort((a, b) => a - b).map(day => ({ day, ...summarize(rows.filter(row => row.day === day)) })) };
}
function flatten(value: unknown, prefix = ''): Record<string, number> {
  if (typeof value === 'number') return { [prefix]: value };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.assign({}, ...Object.entries(value).map(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key)));
}
function growth(snapshots: readonly Record<string, any>[]) {
  const points = snapshots.map(row => ({ day: row.day as number, values: flatten({ counts: row.counts, tables: row.tables, baseline: row.baseline, compactionTriggers: row.compactionTriggers, turnStatuses: row.turnStatuses }) }));
  if (points.length < 2) return [];
  const first = points[0]!, last = points.at(-1)!, ten = points.find(row => row.day === 10), ninety = points.find(row => row.day === 90);
  return Object.keys(first.values).flatMap(field => {
    const values = points.map(row => row.values[field]);
    if (values.some(value => value === undefined) || !values.every((value, i) => i === 0 || value! >= values[i - 1]!) || last.values[field]! <= first.values[field]!) return [];
    return [{ field, day90: ninety?.values[field] ?? null, finalDay: last.day, final: last.values[field], perDay10to90: ten && ninety ? (ninety.values[field]! - ten.values[field]!) / 80 : null }];
  });
}
function numericMood(row: Record<string, any>) {
  if (!row.mood) return row;
  const { felt: _felt, ...mood } = row.mood;
  return { ...row, mood };
}
export function aggregateSoak(data: Record<string, any>) {
  const { snapshots = [], usage = [], compactions, ...rest } = data;
  const checkpoints = (snapshots as Record<string, any>[]).filter(row => row.day % 10 === 0).map(numericMood);
  const daily = (snapshots as Record<string, any>[]).map(row => {
    const { tables: _tables, ranges: _ranges, fileBytes: _files, startupMs: _startup, ...daily } = numericMood(row);
    return daily;
  });
  return { ...rest, checkpoints, daily, monotonicGrowth: growth(snapshots), usageTotals: usageSummary(usage), compactionSummary: Array.isArray(compactions) ? compactionSummary(compactions) : null, aggregateOnly: true };
}
export function compactEvidence(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactEvidence);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, any>;
  if (Array.isArray(record.snapshots) && Array.isArray(record.usage)) return compactEvidence(aggregateSoak(record));
  return Object.fromEntries(Object.entries(record).map(([key, child]) => key === 'samples' && Array.isArray(child) && child.every(item => typeof item === 'number') ? ['sampleSummary', numericSummary(child)] : [key, compactEvidence(child)]));
}
export function serializeAggregate(value: unknown) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(text) > 1000000) throw Error('aggregate_result_exceeds_one_megabyte');
  return text;
}
