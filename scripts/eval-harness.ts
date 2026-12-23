import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { runHarness } from '../apps/core/src/testing/harness/runner.js';
import { harnessScenarios } from '../apps/core/src/testing/harness/scenarios/index.js';
import { summarizeHarnessEval } from '../apps/core/src/testing/harness/summary.js';
import type { ScenarioResult } from '../apps/core/src/testing/harness/types.js';

type PublicResult = Omit<ScenarioResult, 'checks'> & {
  readonly checks?: Readonly<Record<string, unknown>>;
};

type CommandReport = {
  readonly command: string;
  readonly context: {
    readonly revision: {
      readonly commit: string | null;
      readonly dirty: boolean | null;
    };
    readonly model: string;
    readonly thinkingLevel: string;
    readonly seed: string;
    readonly repeat: number;
    readonly timeoutMs: number;
    readonly only: readonly string[] | null;
    readonly node: string;
    readonly platform: string;
    readonly osRelease: string;
    readonly cpu: string | null;
    readonly piDurable: string | null;
  };
  readonly summary: ReturnType<typeof summarizeHarnessEval>;
  readonly results: readonly PublicResult[];
};

const rawArgs = process.argv.slice(2).filter(argument => argument !== '--');
const { values } = parseArgs({
  args: rawArgs,
  options: {
    repeat: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '30' },
    only: { type: 'string', multiple: true },
    json: { type: 'boolean', default: false },
    markdown: { type: 'boolean', default: false },
    checks: { type: 'boolean', default: false },
    out: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm eval:harness [--repeat N] [--timeout SECONDS] [--only ID[,ID...]]
Options:
  --json          Print the machine-readable report (checks omitted unless --checks)
  --markdown      Print the report as Markdown
  --checks        Include raw scenario checks in JSON/Markdown output
  --out PATH      Write the selected output format to PATH
  --repeat N      Run every selected scenario N times (default 1)
  --timeout SEC   Per-attempt timeout in seconds (default 30)
  --only ID,ID    Run only the named scenario IDs
Exits 0 for every completed synthetic run; inspect the summary or results for failures.`);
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
const results = await runHarness(harnessScenarios, {
  repeat,
  timeoutMs,
  ...(only?.length ? { only } : {}),
});
const summary = summarizeHarnessEval(results);
const publicResults: readonly PublicResult[] = results.map(result => {
  const { checks, ...rest } = result;
  return values.checks ? { ...rest, checks } : rest;
});
const piDurable = await readFile(resolve(import.meta.dirname, '../apps/core/package.json'), 'utf8').then(
  text => {
    const manifest = JSON.parse(text) as {
      dependencies?: Record<string, string>;
    };
    return manifest.dependencies?.['@earendil-works/pi-durable'] ?? null;
  },
  () => null,
);
const execFileAsync = promisify(execFile);
const repository = resolve(import.meta.dirname, '..');
const commit = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: repository,
})
  .then(({ stdout }) => stdout.trim() || null)
  .catch(() => null);
const dirty = await execFileAsync('git', ['status', '--porcelain'], {
  cwd: repository,
})
  .then(({ stdout }) => stdout.trim().length > 0)
  .catch(() => null);
const command = [
  'pnpm',
  'eval:harness',
  '--',
  `--repeat ${repeat}`,
  `--timeout ${timeoutSeconds}`,
  ...(only?.length ? [`--only ${only.join(',')}`] : []),
  ...(values.json ? ['--json'] : values.markdown ? ['--markdown'] : []),
  ...(values.checks ? ['--checks'] : []),
  ...(values.out ? [`--out ${values.out}`] : []),
].join(' ');
const report: CommandReport = {
  command,
  context: {
    revision: { commit, dirty },
    model: 'deterministic loopback gateway',
    thinkingLevel: 'not applicable (offline synthetic model)',
    seed: 'synthetic scenario fixtures (no sampling)',
    repeat,
    timeoutMs,
    only: only?.length ? only : null,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    osRelease: release(),
    cpu: cpus()[0]?.model ?? null,
    piDurable,
  },
  summary,
  results: publicResults,
};

function rate(value: { numerator: number; denominator: number }): string {
  return `${value.numerator}/${value.denominator}`;
}

function renderTable(): string {
  const header = [
    'ID'.padEnd(34),
    'ROLE'.padEnd(11),
    'CLASSIFICATION'.padEnd(20),
    'PASS'.padEnd(5),
    'REQ'.padStart(4),
    'TOOL'.padStart(5),
    'TASK'.padStart(5),
    'REV'.padStart(4),
    'MS'.padStart(7),
    'REASONS',
  ].join(' ');
  const lines = results.map(result =>
    [
      result.id.padEnd(34),
      result.role.padEnd(11),
      result.classification.padEnd(20),
      (result.passed ? 'yes' : 'no').padEnd(5),
      String(result.metrics.requests).padStart(4),
      String(result.metrics.toolCalls).padStart(5),
      String(result.metrics.taskCalls).padStart(5),
      String(result.metrics.reviewTasks).padStart(4),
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
    `Requests ${summary.metrics.requests} · Tool calls ${summary.metrics.toolCalls} · Review tasks ${summary.metrics.reviewTasks} · Timeouts ${summary.metrics.timeouts} · Elapsed ${summary.metrics.elapsedMs} ms`,
    `Token usage ${summary.metrics.inputTokens === null ? 'unavailable' : summary.metrics.inputTokens} input / ${summary.metrics.outputTokens === null ? 'unavailable' : summary.metrics.outputTokens} output (${summary.metrics.unreportedRequests}/${summary.metrics.requests} requests unreported)`,
  ].join('\n');
}

function renderMarkdown(): string {
  const lines = [
    '# Harness baseline report',
    '',
    `- Command: \`${report.command}\``,
    `- Revision: ${report.context.revision.commit ?? 'unknown'} (working tree dirty: ${report.context.revision.dirty === null ? 'unknown' : report.context.revision.dirty})`,
    `- Model: ${report.context.model} (thinking: ${report.context.thinkingLevel})`,
    `- Seed: ${report.context.seed}; repeat: ${report.context.repeat}; timeout: ${report.context.timeoutMs} ms`,
    `- Node: ${report.context.node}; platform: ${report.context.platform}; OS: ${report.context.osRelease}`,
    `- Pi Durable: ${report.context.piDurable ?? 'unknown'}`,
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
    `- Requests: ${summary.metrics.requests}; tool calls: ${summary.metrics.toolCalls}; review tasks: ${summary.metrics.reviewTasks}; timeouts: ${summary.metrics.timeouts}; elapsed: ${summary.metrics.elapsedMs} ms`,
    `- Token usage: input ${summary.metrics.inputTokens ?? 'unavailable'}, output ${summary.metrics.outputTokens ?? 'unavailable'}, ${summary.metrics.unreportedRequests}/${summary.metrics.requests} requests without reported usage`,
    '',
    '## Scenarios',
    '',
    '| Scenario | Group | Role | Classification | Passed | Completed | Req | Tools | Tasks | Reviews | Timeout | ms | Reasons |',
    '| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |',
  ];
  for (const result of results) {
    lines.push(
      `| ${result.id} | ${result.group} | ${result.role} | ${result.classification} | ${result.passed ? 'yes' : 'no'} | ${result.completed === null ? 'unknown' : String(result.completed)} | ${result.metrics.requests} | ${result.metrics.toolCalls} | ${result.metrics.taskCalls} | ${result.metrics.reviewTasks} | ${result.metrics.timeout ? 'yes' : 'no'} | ${result.metrics.elapsedMs} | ${result.reasons.join('; ')} |`,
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
