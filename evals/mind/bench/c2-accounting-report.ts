import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compactC2Accounting, c2AccountingMarkdown } from './c2-accounting-results.js';

const item = process.argv[2]!, directory = process.argv[3]!;
assert.ok(['backbone', 'brier', 'experiences'].includes(item));
const report = JSON.parse(await readFile(join(directory, `${item}.json`), 'utf8'));
assert.equal(report.issue, 'WIVYN-202');
const result = compactC2Accounting(report);
const ledger = JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8'));
result.usageByModel = Object.fromEntries([...new Set<string>(ledger.calls.filter((r: any) => r.item === item).map((r: any) => r.model))].map(model => {
  const rows = ledger.calls.filter((r: any) => r.item === item && r.model === model);
  return [model, { requests: rows.length, inputTokens: rows.reduce((s: number, r: any) => s + (r.inputTokens ?? 0), 0), outputTokens: rows.reduce((s: number, r: any) => s + (r.outputTokens ?? 0), 0), knownReasoningTokens: rows.reduce((s: number, r: any) => s + (r.reasoningTokens ?? 0), 0), unknownInputOutputRequests: rows.filter((r: any) => r.inputTokens === null || r.outputTokens === null).length, unknownReasoningRequests: rows.filter((r: any) => r.reasoningTokens === null).length, reserved: rows.filter((r: any) => r.inputTokens === null || r.outputTokens === null).reduce((s: number, r: any) => s + r.reservation, 0) }];
}));
// Retain at most three examples per reason across all three completed item artifacts.
const priorExamples: Record<string, number> = {};
for (const prior of ['backbone', 'brier', 'experiences'].slice(0, ['backbone', 'brier', 'experiences'].indexOf(item))) {
  const previous = JSON.parse(await readFile(`evals/mind/bench/results/c2-accounting-${prior}.json`, 'utf8'));
  for (const [reason, examples] of Object.entries(previous.rejectionExamples) as [string, any[]][]) priorExamples[reason] = (priorExamples[reason] ?? 0) + examples.length;
}
for (const [reason, count] of Object.entries(priorExamples)) result.rejectionExamples[reason] = (result.rejectionExamples[reason] ?? []).slice(0, Math.max(0, 3 - count));
const encoded = JSON.stringify(result, null, 2) + '\n';
assert.ok(Buffer.byteLength(encoded) <= 1000000);
await writeFile(`evals/mind/bench/results/c2-accounting-${item}.json`, encoded);
const markdown = c2AccountingMarkdown(result) + `\nEstimate: ${JSON.stringify(result.estimate)}. Actual by model: \`${JSON.stringify(result.usageByModel)}\`. Shared input+output fuse50,000,000; cumulative \`${JSON.stringify(result.cumulative)}\`.\n`;
await writeFile(join(directory, `${item}-report.md`), markdown);
console.log(JSON.stringify({ item, bytes: Buffer.byteLength(encoded), complete: result.complete, instances: Object.keys(result.accounting), usage: result.usageByModel }));
