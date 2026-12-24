import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { runLiveHarness } from '../apps/core/src/testing/harness/live/runner.js';
import { liveScenarios } from '../apps/core/src/testing/harness/live/scenarios.js';
import { loadLiveModel } from '../apps/core/src/testing/harness/live/support.js';
import type { LiveScenarioResult } from '../apps/core/src/testing/harness/live/types.js';
import { summarizeHarnessEval } from '../apps/core/src/testing/harness/summary.js';
import { liveMeter } from '../evals/mind/live/meter.js';

type PublicResult = Omit<LiveScenarioResult, 'checks'> & {
  readonly checks?: Readonly<Record<string, unknown>>;
};

const rawArgs = process.argv.slice(2).filter(argument => argument !== '--');
const { values } = parseArgs({
  args: rawArgs,
  options: {
    repeat: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '180' },
    only: { type: 'string', multiple: true },
    json: { type: 'boolean', default: false },
    markdown: { type: 'boolean', default: false },
    checks: { type: 'boolean', default: false },
    out: { type: 'string' },
    config: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm eval:harness:live [--repeat N] [--timeout SECONDS] [--only ID[,ID...]]
Uses the default model from ~/.wivyn/config.json through a metering loopback proxy.
Options:
  --config PATH   Read model configuration from PATH instead of ~/.wivyn/config.json
  --json          Print the machine-readable report (checks omitted unless --checks)
  --markdown      Print the report as Markdown
  --checks        Include raw scenario checks in JSON/Markdown output
  --out PATH      Write the selected output format to PATH
  --repeat N      Run every selected scenario N times (default 1)
  --timeout SEC   Per-attempt timeout in seconds (default 180)
  --only ID,ID    Run only the named scenario IDs
Live calls use the configured provider and may incur usage.`);
  process.exit(0);
}

if (values.json && values.markdown) throw new Error('choose_either_json_or_markdown');
if (values.json && values.out && !values.out.endsWith('.json')) {
  throw new Error('json_output_path_must_end_with_.json');
}
if (values.markdown && values.out && !values.out.endsWith('.md')) {
  throw new Error('markdown_output_path_must_end_with_.md');
}

const repeat = Number(values.repeat);
const timeoutSeconds = Number(values.timeout);
if (!Number.isInteger(repeat) || repeat < 1) {
  throw new Error('--repeat must be a positive integer');
}
if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
  throw new Error('--timeout must be a positive number of seconds');
}
const only = values.only
  ?.flatMap(value => value.split(','))
  .map(value => value.trim())
  .filter(Boolean);
const timeoutMs = Math.round(timeoutSeconds * 1000);
const model = await loadLiveModel(values.config);
for (const key of Object.keys(process.env)) {
  if (
    key.startsWith('WIVYN_MODEL_') ||
    ['WIVYN_CHANNEL', 'WIVYN_DATA_DIRECTORY', 'WIVYN_WEB_API_KEY', 'WIVYN_OFF', 'WIVYN_HOME'].includes(key)
  ) {
    delete process.env[key];
  }
}
const meter = await liveMeter(new URL(model.config.gateway.baseUrl), model.metadata.api, {
  stopOnLimit: true,
});

let results: readonly LiveScenarioResult[];
let providerBlockedStatus: number | null = null;
try {
  results = await runLiveHarness(liveScenarios, model, meter, {
    repeat,
    timeoutMs,
    ...(only?.length ? { only } : {}),
    onResult(result) {
      const input = result.metrics.inputTokens ?? result.metrics.knownInputTokens;
      const output = result.metrics.outputTokens ?? result.metrics.knownOutputTokens;
      process.stderr.write(
        `${result.passed ? 'pass' : 'FAIL'}  ${result.id.padEnd(25)} ${result.classification.padEnd(18)} ${String(result.metrics.requests).padStart(2)} req  ${String(result.metrics.toolCalls).padStart(2)} tools  ${`${input}/${output}`.padStart(11)} tok  ${(result.metrics.elapsedMs / 1000).toFixed(1)} s\n`,
      );
    },
  });
  providerBlockedStatus = meter.blocked();
} finally {
  await meter.close();
}

const baseSummary = summarizeHarnessEval(results);
const knownInputTokens = results.reduce((sum, result) => sum + result.metrics.knownInputTokens, 0);
const knownOutputTokens = results.reduce((sum, result) => sum + result.metrics.knownOutputTokens, 0);
const taskCalls = results.reduce((sum, result) => sum + result.metrics.taskCalls, 0);
const completeUsage = baseSummary.metrics.unreportedRequests === 0;
const summary = {
  ...baseSummary,
  metrics: {
    ...baseSummary.metrics,
    taskCalls,
    inputTokens: completeUsage ? knownInputTokens : null,
    outputTokens: completeUsage ? knownOutputTokens : null,
  },
};
const publicResults: readonly PublicResult[] = results.map(result => {
  const { checks, ...rest } = result;
  return values.checks ? { ...rest, checks } : rest;
});
const piDurable = await readFile(resolve(import.meta.dirname, '../apps/core/package.json'), 'utf8').then(
  text => {
    const manifest = JSON.parse(text) as { dependencies?: Record<string, string> };
    return manifest.dependencies?.['@earendil-works/pi-durable'] ?? null;
  },
  () => null,
);
const execFileAsync = promisify(execFile);
const repository = resolve(import.meta.dirname, '..');
const commit = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repository })
  .then(({ stdout }) => stdout.trim() || null)
  .catch(() => null);
const dirty = await execFileAsync('git', ['status', '--porcelain'], { cwd: repository })
  .then(({ stdout }) => stdout.trim().length > 0)
  .catch(() => null);
const command = [
  'pnpm',
  'eval:harness:live',
  '--',
  `--repeat ${repeat}`,
  `--timeout ${timeoutSeconds}`,
  ...(only?.length ? [`--only ${only.join(',')}`] : []),
  ...(values.config ? ['--config <path>'] : []),
  ...(values.json ? ['--json'] : values.markdown ? ['--markdown'] : []),
  ...(values.checks ? ['--checks'] : []),
  ...(values.out ? [`--out ${values.out}`] : []),
].join(' ');
const report = {
  command,
  context: {
    revision: { commit, dirty },
    model: model.metadata.id,
    api: model.metadata.api,
    thinkingLevel: model.metadata.thinking,
    gateway: model.metadata.gateway,
    configSource: model.metadata.configSource,
    seed: 'synthetic scenario fixtures (no sampling)',
    providerBlockedStatus,
    repeat,
    timeoutMs,
    only: only?.length ? only : null,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    osRelease: release(),
    cpu: cpus()[0]?.model ?? null,
    piDurable,
  },
  tokenUsage: {
    knownInputTokens,
    knownOutputTokens,
    complete: completeUsage,
    unreportedRequests: baseSummary.metrics.unreportedRequests,
    requests: baseSummary.metrics.requests,
  },
  summary,
  results: publicResults,
};

function rate(value: { numerator: number; denominator: number }): string {
  return `${value.numerator}/${value.denominator}`;
}

function renderTable(): string {
  const header = [
    'ID'.padEnd(25),
    'ROLE'.padEnd(11),
    'CLASSIFICATION'.padEnd(20),
    'PASS'.padEnd(5),
    'REQ'.padStart(4),
    'IN'.padStart(7),
    'OUT'.padStart(7),
    'TOOL'.padStart(5),
    'MS'.padStart(7),
    'REASONS',
  ].join(' ');
  const lines = results.map(result =>
    [
      result.id.padEnd(25),
      result.role.padEnd(11),
      result.classification.padEnd(20),
      (result.passed ? 'yes' : 'no').padEnd(5),
      String(result.metrics.requests).padStart(4),
      String(result.metrics.inputTokens ?? `~${result.metrics.knownInputTokens}`).padStart(7),
      String(result.metrics.outputTokens ?? `~${result.metrics.knownOutputTokens}`).padStart(7),
      String(result.metrics.toolCalls).padStart(5),
      String(result.metrics.elapsedMs).padStart(7),
      result.reasons.join(','),
    ].join(' '),
  );
  return [
    header,
    '-'.repeat(header.length),
    ...lines,
    '',
    `Passed ${summary.passed}/${summary.total} (${summary.failed} baseline failures or gaps)`,
    `Completion ${rate(summary.completion)} · Premature stop ${rate(summary.prematureStop)} · Overrun ${rate(summary.overrun)}`,
    `False completion ${rate(summary.falseCompletion)} · Duplicate side effect ${rate(summary.duplicateSideEffect)}`,
    `Recovery defects ${rate(summary.recoveryDefects)} · Attribution defects ${rate(summary.attributionDefects)} · Unverified reviews ${rate(summary.unverifiedReviews)}`,
    `Requests ${summary.metrics.requests} · Tool calls ${summary.metrics.toolCalls} · Task calls ${taskCalls} · Timeouts ${summary.metrics.timeouts} · Elapsed ${summary.metrics.elapsedMs} ms`,
    `Token usage ${completeUsage ? `${knownInputTokens} input / ${knownOutputTokens} output` : 'incomplete'} (${baseSummary.metrics.unreportedRequests}/${baseSummary.metrics.requests} requests missing usage)`,
    ...(providerBlockedStatus === null
      ? []
      : [`Provider blocked requests with HTTP ${providerBlockedStatus}`]),
  ].join('\n');
}

function renderMarkdown(): string {
  const lines = [
    '# Live model harness report',
    '',
    `- Command: \`${command}\``,
    `- Revision: ${commit ?? 'unknown'} (working tree dirty: ${dirty === null ? 'unknown' : dirty})`,
    `- Model: ${model.metadata.id} via ${model.metadata.gateway} (${model.metadata.api}, thinking ${model.metadata.thinking})`,
    `- Configuration: \`${model.metadata.configSource}\`; repeat: ${repeat}; timeout: ${timeoutMs} ms`,
    `- Seed: synthetic scenario fixtures (no sampling)`,
    `- Seed: synthetic scenario fixtures (no sampling)`,
    `- Provider blocked status: ${providerBlockedStatus ?? 'none'}`,
    `- Node: ${process.version}; platform: ${process.platform}-${process.arch}; OS: ${release()}`,
    `- Pi Durable: ${piDurable ?? 'unknown'}`,
    '',
    '## Summary',
    '',
    `- Passed: ${summary.passed}/${summary.total}`,
    `- Completion: ${rate(summary.completion)}`,
    `- Premature stop: ${rate(summary.prematureStop)}`,
    `- Overrun: ${rate(summary.overrun)}`,
    `- False completion: ${rate(summary.falseCompletion)}`,
    `- Duplicate side effect: ${rate(summary.duplicateSideEffect)}`,
    `- Recovery defects: ${rate(summary.recoveryDefects)}`,
    `- Attribution defects: ${rate(summary.attributionDefects)}`,
    `- Unverified reviews: ${rate(summary.unverifiedReviews)}`,
    `- Requests: ${summary.metrics.requests}; tool calls: ${summary.metrics.toolCalls}; task calls: ${taskCalls}; timeouts: ${summary.metrics.timeouts}; elapsed: ${(summary.metrics.elapsedMs / 1000).toFixed(1)} s`,
    `- Token usage: input ${completeUsage ? knownInputTokens : 'incomplete'}, output ${completeUsage ? knownOutputTokens : 'incomplete'} (known ${knownInputTokens} in / ${knownOutputTokens} out across ${summary.metrics.requests} requests; ${baseSummary.metrics.unreportedRequests} requests missing usage)`,
    '',
    '## Scenarios',
    '',
    '| Scenario | Group | Role | Classification | Passed | Status | Req | Input tok | Output tok | Tools | ms | Reasons |',
    '| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const result of results) {
    const input =
      result.metrics.inputTokens === null
        ? `~${result.metrics.knownInputTokens}`
        : String(result.metrics.inputTokens);
    const output =
      result.metrics.outputTokens === null
        ? `~${result.metrics.knownOutputTokens}`
        : String(result.metrics.outputTokens);
    lines.push(
      `| ${result.id} | ${result.group} | ${result.role} | ${result.classification} | ${result.passed ? 'yes' : 'no'} | ${result.piStatus} | ${result.metrics.requests} | ${input} | ${output} | ${result.metrics.toolCalls} | ${result.metrics.elapsedMs} | ${result.reasons.join('; ')} |`,
    );
  }
  if (values.checks) {
    lines.push('', '## Checks', '');
    for (const result of results) {
      lines.push(`### ${result.id}`, '', '```json', JSON.stringify(result.checks, null, 2), '```', '');
    }
  }
  return lines.join('\n');
}

const output = values.json
  ? `${JSON.stringify(report, null, 2)}\n`
  : values.markdown
    ? `${renderMarkdown()}\n`
    : `${renderTable()}\n`;

if (values.out) {
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, output);
  console.log(`Wrote ${values.out}`);
} else {
  process.stdout.write(output);
}
