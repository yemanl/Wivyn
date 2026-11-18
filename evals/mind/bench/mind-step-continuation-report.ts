import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { stats } from './c2-common.js';
import { aggregateScores } from './mind-step-score.js';
import { usageByModel } from './batch-usage.js';

const [historicalPath, runPath, output] = process.argv.slice(2);
assert.ok(historicalPath && runPath && output, 'Provide the original batch 15 raw run, the batch 16 continuation, and the output path.');
const [before, archived, history, run] = await Promise.all([
  readFile(new URL('./results/mind-step-before.json', import.meta.url), 'utf8'),
  readFile(new URL('./results/mind-step-after.json', import.meta.url), 'utf8'),
  readFile(historicalPath, 'utf8'), readFile(runPath, 'utf8'),
].map(async file => JSON.parse(await file)));
const [luna, terra]: [string, string] = archived.models;
const key = (row: any) => `${row.case}:${row.rep}`;
const prior = history.results.filter((row: any) => row.model === terra);
assert.deepEqual(history.source, archived.source);
for (const model of [luna!, terra!]) {
  const archivedCounts = structuredClone(archived.aggregate[model]);
  delete archivedCounts.perspective.rate;
  assert.deepEqual(history.aggregate[model], archivedCounts);
}
assert.equal(run.source.coreTree, archived.source.coreTree);
assert.equal(run.source.caseSha256, archived.source.caseSha256);
assert.equal(prior.length, 127);
const historicalVoids = archived.failures.filter((row: any) => row.model === terra && /429/.test(row.error)).map((row: any) => {
  const step = `step-terra-${row.case}-${row.rep}`;
  const calls = history.usage.filter((call: any) => call.instance === step);
  assert.equal(calls.length, 1);
  return { ...row, step, at: new Date(calls[0].startedAt).toISOString(), calls: calls.map((call: any) => call.index) };
});
const voidKeys = new Set(historicalVoids.map(key));
assert.equal(voidKeys.size, 243);
const measured = [...run.results, ...run.failures];
assert.equal(new Set(measured.map(key)).size, measured.length);
assert.ok(measured.every(row => row.model === terra && voidKeys.has(key(row))));
const rows = [...prior, ...run.results];
assert.equal(new Set(rows.map(key)).size, rows.length);
const fields = (rows: any[]) => Object.fromEntries([...new Set(rows.flatMap(row => Object.keys(row.fields)))].map(name => [name, aggregateScores(rows.filter(row => row.fields[name]).map(row => row.fields[name]))]));
function perspective(rows: any[]) {
  const sum = (key: string) => rows.reduce((total, row) => total + (row.perspective?.[key] ?? 0), 0);
  const total = sum('total'), correct = sum('correct');
  return { correct, incorrect: sum('incorrect'), unknown: sum('unknown'), total, rate: total ? correct / total : null,
    emptyOutputs: rows.filter(row => row.perspective?.total === 0).length };
}
const byCase = Object.fromEntries(Object.keys(before.byCase[terra]).map(id => {
  const subset = rows.filter(row => row.case === id);
  return [id, { completed: subset.length, planned: 5, fields: fields(subset), perspective: perspective(subset) }];
}));
const terraAfter = {
  completedCases: rows.length, fields: fields(rows), perspective: perspective(rows),
  badJson: rows.reduce((sum, row) => sum + row.badJson, 0), truncations: rows.reduce((sum, row) => sum + row.truncations, 0),
  outputTokensByKind: Object.fromEntries(Object.keys(archived.aggregate[terra].outputTokensByKind).map(kind => {
    const values = rows.filter(row => row.kind === kind).flatMap(row => row.outputTokens).filter((value: any) => typeof value === 'number').sort((a: number, b: number) => a-b);
    const { values: _values, ...summary } = stats(values);
    return [kind, { ...summary, p50: values[Math.ceil(values.length * 0.50) - 1] ?? null, p95: values[Math.ceil(values.length * 0.95) - 1] ?? null, maxTokens: kind === 'sleep4' ? 2000 : 6000 }];
  })),
};
const report = {
  issue: 'WIVYN-216', source: run.source, historicalSource: archived.source, machine: run.machine,
  models: archived.models, caseCount: archived.caseCount, repetitionsPerModel: archived.repetitionsPerModel,
  previousAcceptedTerra: prior.length, plannedContinuation: voidKeys.size, continuationCompleted: run.results.length,
  continuationUnmeasured: historicalVoids.filter((row: any) => !measured.some(item => key(item) === key(row))).map(key),
  failures: [...archived.failures.filter((row: any) => row.model === luna), ...run.failures],
  historicalVoids, voids: run.voids,
  before: before.aggregate, after: { [luna]: archived.aggregate[luna], [terra]: terraAfter },
  byCase: { [luna]: archived.byCase[luna], [terra]: byCase },
  usageByModel: usageByModel(run.usage, [luna!, terra!]),
};
const text = JSON.stringify(report, null, 2) + '\n';
assert.ok(Buffer.byteLength(text) < 1_000_000);
await writeFile(output, text);
