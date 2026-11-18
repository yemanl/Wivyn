import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { boundedSampleParts } from './bounded-samples.js';
import { usageByModel } from './batch-usage.js';

const [input, output] = process.argv.slice(2);
assert.ok(input && output, 'Provide the completed temporary run and a separate aggregate path.');
const report = JSON.parse(await readFile(input, 'utf8'));
const prior = JSON.parse(await readFile(new URL('./results/memory-language-terra.json', import.meta.url), 'utf8'));
assert.equal(report.issue, 'WIVYN-218');
assert.equal(report.source.coreTree, '25827b526716bb3ebb1369398f3b1d59ed94a770');
const historicalVoids = prior.failures.map(({ language, rep }: { language: string; rep: number }) => {
  const instance = `memory-${language}-${rep}`;
  const calls = prior.usage.filter((row: any) => row.instance === instance);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((row: any) => row.httpStatus === 429));
  return { instance, at: new Date(calls[0].startedAt).toISOString(), reason: 'http_429', step: 'foreground_turn_1', requests: 4, inputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
});
assert.equal(historicalVoids.length, 10);
const writeBounded = async (path: string, value: unknown) => {
  const text = JSON.stringify(value, null, 2) + '\n';
  assert.ok(Buffer.byteLength(text) <= 1_000_000, `${path} exceeds 1 MB`);
  await writeFile(path, text);
};
const { usage, missedRecallSamples, active: _active, results, failures, ...metadata } = report;
const stem = output.replace(/\.json$/, '');
const rawPrefix = basename(input, '.json') + '-anomaly-';
const anomalyFiles = (await readdir(dirname(input))).filter(name => name.startsWith(rawPrefix) && name.endsWith('.json')).sort((a,b) => a.localeCompare(b, 'en', { numeric: true }));
const samples = missedRecallSamples.flatMap((value: unknown, index: number) => boundedSampleParts({ kind: 'missedRecall', value }, `memory-missed-${index+1}`));
const sampleFiles: string[] = [];
for (const name of anomalyFiles) {
  const path = `${stem}-anomaly-${sampleFiles.length+1}.json`;
  await writeBounded(path, JSON.parse(await readFile(join(dirname(input), name), 'utf8')));
  sampleFiles.push(basename(path));
}
let page: unknown[] = [];
let recallFile = 0;
const flushRecall = async () => {
  if (!page.length) return;
  const path = `${stem}-recall-${++recallFile}.json`;
  await writeBounded(path, page);
  sampleFiles.push(basename(path));
  page = [];
};
for (const sample of samples) {
  if (Buffer.byteLength(JSON.stringify([...page, sample], null, 2)) > 900_000) await flushRecall();
  page.push(sample);
}
await flushRecall();
await writeBounded(output, {
  ...metadata, historicalVoids, sampleFiles,
  completedByLanguage: Object.fromEntries(['zh','en'].map(lang => [lang, results.filter((row: any) => row.language === lang).length])),
  followUpQuestions: [...results, ...failures].map(({language, rep, followUpQuestions}: any) => ({language, rep, count: followUpQuestions ?? null})),
  failures: failures.map(({ language, rep, error, injections, targets }: any) => ({ language, rep, error, observedInjections: injections.length, judgedTargets: targets.length })),
  usageByModel: usageByModel(usage, [report.foreground, report.mind]),
});
