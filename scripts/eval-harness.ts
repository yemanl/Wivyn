import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { runHarness } from '../apps/core/src/testing/harness/runner.js';
import { harnessScenarios } from '../apps/core/src/testing/harness/scenarios/index.js';
import {
  type BaselineCompatibleReport,
  compareHarnessBaseline,
  resolveScenarioDimension,
  resolveScenarioSuite,
  SCENARIO_DIMENSIONS,
  SCENARIO_SUITES,
  summarizeHarnessEval,
} from '../apps/core/src/testing/harness/summary.js';
import type {
  BaselineRatioDelta,
  HarnessBaselineComparison,
  ScenarioResult,
} from '../apps/core/src/testing/harness/types.js';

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
    readonly baseline: string | null;
    readonly node: string;
    readonly platform: string;
    readonly osRelease: string;
    readonly cpu: string | null;
    readonly piDurable: string | null;
  };
  readonly summary: ReturnType<typeof summarizeHarnessEval>;
  readonly comparison?: HarnessBaselineComparison;
  readonly results: readonly PublicResult[];
};

const rawArgs = process.argv.slice(2).filter(argument => argument !== '--');
const { values } = parseArgs({
  args: rawArgs,
  options: {
    repeat: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '30' },
    only: { type: 'string', multiple: true },
    baseline: { type: 'string' },
    json: { type: 'boolean', default: false },
    markdown: { type: 'boolean', default: false },
    checks: { type: 'boolean', default: false },
    out: { type: 'string' },
    from: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm eval:harness [--repeat N] [--timeout SECONDS] [--only ID[,ID...]] [--baseline PATH]
Options:
  --json            Print the machine-readable report (checks omitted unless --checks)
  --markdown        Print the report as Markdown
  --checks          Include raw scenario checks in JSON/Markdown output
  --baseline PATH   Compare against a prior eval:harness --json baseline file
  --from PATH       Render an existing JSON report with --markdown without running trials
  --out PATH        Write the selected output format to PATH
  --repeat N        Run every selected scenario N times (default 1)
  --timeout SEC     Per-attempt timeout in seconds (default 30)
  --only ID,ID      Run only the named scenario IDs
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

if (values.from) {
  if (!values.markdown) throw new Error('--from requires --markdown');
  const saved = JSON.parse(await readFile(resolve(values.from), 'utf8')) as Partial<CommandReport>;
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.results) || !saved.context) {
    throw new Error(`invalid_saved_report: ${values.from}`);
  }
  const results = saved.results.map(row => ({
    ...row,
    suite: resolveScenarioSuite(row),
    dimension: resolveScenarioDimension(row),
  }));
  const summary = summarizeHarnessEval(results.map(row => ({ ...row, checks: row.checks ?? {} })));
  const output = renderMarkdown({ ...(saved as CommandReport), summary, results }) + '\n';
  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, output);
  } else process.stdout.write(output);
  process.exit(0);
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

let baselineReport: BaselineCompatibleReport | undefined;
if (values.baseline) {
  const baselineText = await readFile(resolve(values.baseline), 'utf8');
  const parsed = JSON.parse(baselineText) as Partial<BaselineCompatibleReport>;
  if (!parsed || typeof parsed !== 'object' || !parsed.summary || !Array.isArray(parsed.results)) {
    throw new Error(`invalid_baseline_report: ${values.baseline}`);
  }
  if (only?.length) {
    const selected = (parsed.results as ScenarioResult[]).filter(row => only.includes(row.id));
    baselineReport = { results: selected, summary: summarizeHarnessEval(selected) };
  } else {
    baselineReport = parsed as BaselineCompatibleReport;
  }
}

const timeoutMs = Math.round(timeoutSeconds * 1000);
const results = await runHarness(harnessScenarios, {
  repeat,
  timeoutMs,
  ...(only?.length ? { only } : {}),
});
const summary = summarizeHarnessEval(results);
const comparison = baselineReport
  ? compareHarnessBaseline({ summary, results }, baselineReport)
  : undefined;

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
  ...(values.baseline ? [`--baseline ${values.baseline}`] : []),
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
    baseline: values.baseline ?? null,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    osRelease: release(),
    cpu: cpus()[0]?.model ?? null,
    piDurable,
  },
  summary,
  ...(comparison ? { comparison } : {}),
  results: publicResults,
};

function rate(value: { numerator: number; denominator: number }): string {
  return `${value.numerator}/${value.denominator}`;
}

function signed(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

function formatRatioDelta(delta: BaselineRatioDelta): string {
  const base = `${delta.baselineNumerator}/${delta.baselineDenominator}`;
  const curr = `${delta.currentNumerator}/${delta.currentDenominator}`;
  return `${base} -> ${curr} (${signed(delta.numeratorDelta)})`;
}

function formatClassifications(counts: Readonly<Record<string, number>>): string {
  const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? entries.map(([k, v]) => `${k}=${v}`).join(', ') : '-';
}

function renderTable(): string {
  const header = [
    'ID'.padEnd(36),
    'ROLE'.padEnd(14),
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
      result.id.padEnd(36),
      result.role.padEnd(14),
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

  const suiteLines = SCENARIO_SUITES.filter(suite => summary.bySuite[suite].total > 0).map(suite => {
    const b = summary.bySuite[suite];
    return `  ${suite.padEnd(18)} ${b.passed}/${b.total} (${formatClassifications(b.byClassification)})`;
  });

  const dimensionLines = SCENARIO_DIMENSIONS.filter(dim => summary.byDimension[dim].total > 0).map(dim => {
    const b = summary.byDimension[dim];
    return `  ${dim.padEnd(30)} ${b.passed}/${b.total} (${formatClassifications(b.byClassification)})`;
  });

  const comparisonLines: string[] = [];
  if (comparison) {
    comparisonLines.push(
      '',
      `Baseline comparison (${values.baseline}):`,
      `  Passed ${comparison.baselinePassed}/${comparison.baselineTotal} -> ${summary.passed}/${summary.total} (passed ${signed(comparison.passedDelta)}, failed ${signed(comparison.failedDelta)}, total ${signed(comparison.totalDelta)})`,
      `  False completion ${formatRatioDelta(comparison.metrics.falseCompletion)} · Unverified reviews ${formatRatioDelta(comparison.metrics.unverifiedReviews)} · Attribution ${formatRatioDelta(comparison.metrics.attributionDefects)} · Recovery ${formatRatioDelta(comparison.metrics.recoveryDefects)}`,
      `  Newly passed (${comparison.newlyPassed.length}): ${comparison.newlyPassed.join(', ') || 'none'}`,
      `  Newly failed (${comparison.newlyFailed.length}): ${comparison.newlyFailed.join(', ') || 'none'}`,
      `  Added scenarios (${comparison.addedScenarios.length}): ${comparison.addedScenarios.join(', ') || 'none'}`,
    );
    if (comparison.removedScenarios.length > 0) {
      comparisonLines.push(
        `  Removed scenarios (${comparison.removedScenarios.length}): ${comparison.removedScenarios.join(', ')}`,
      );
    }
    if (comparison.statusChanges.length > 0) {
      comparisonLines.push('  Status changes:');
      for (const change of comparison.statusChanges) {
        comparisonLines.push(
          `    ${change.id}: pass ${change.baselinePassed}->${change.currentPassed}, piStatus ${change.baselinePiStatus}->${change.currentPiStatus}, falseCompletion ${change.baselineFalseCompletion}->${change.currentFalseCompletion} (${change.baselineClassification}->${change.currentClassification})`,
        );
      }
    }
  }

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
    ...(suiteLines.length ? ['', 'Suites:', ...suiteLines] : []),
    ...(dimensionLines.length ? ['', 'Capability dimensions:', ...dimensionLines] : []),
    ...comparisonLines,
  ].join('\n');
}

function renderMarkdown(report: CommandReport): string {
  const { summary, comparison, results } = report;
  const lines = [
    '# Harness baseline report',
    '',
    `- Command: \`${report.command}\``,
    `- Revision: ${report.context.revision.commit ?? 'unknown'} (working tree dirty: ${report.context.revision.dirty === null ? 'unknown' : report.context.revision.dirty})`,
    `- Model: ${report.context.model} (thinking: ${report.context.thinkingLevel})`,
    `- Seed: ${report.context.seed}; repeat: ${report.context.repeat}; timeout: ${report.context.timeoutMs} ms`,
    ...(report.context.baseline ? [`- Baseline: \`${report.context.baseline}\``] : []),
    `- Node: ${report.context.node}; platform: ${report.context.platform}; OS: ${report.context.osRelease}`,
    `- Pi Durable: ${report.context.piDurable ?? 'unknown'}`,
    '',
    '## Summary',
    '',
    `- Passed: ${summary.passed}/${summary.total} (core_harness: ${summary.bySuite.core_harness.passed}/${summary.bySuite.core_harness.total}, personal_agent: ${summary.bySuite.personal_agent.passed}/${summary.bySuite.personal_agent.total})`,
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
    '## Capability dimensions',
    '',
    '| Dimension | Suite | Passed | Failed | Total | Classifications |',
    '| --- | --- | ---: | ---: | ---: | --- |',
  ];

  for (const dimension of SCENARIO_DIMENSIONS) {
    const b = summary.byDimension[dimension];
    if (b.total === 0) continue;
    const suite = dimension.startsWith('personal_agent_') ? 'personal_agent' : 'core_harness';
    lines.push(
      `| ${dimension} | ${suite} | ${b.passed} | ${b.failed} | ${b.total} | ${formatClassifications(b.byClassification)} |`,
    );
  }

  if (comparison) {
    lines.push(
      '',
      '## Baseline comparison',
      '',
      `- Overall: ${comparison.baselinePassed}/${comparison.baselineTotal} -> ${summary.passed}/${summary.total} (passed ${signed(comparison.passedDelta)}, failed ${signed(comparison.failedDelta)}, total ${signed(comparison.totalDelta)})`,
      `- Newly passed (${comparison.newlyPassed.length}): ${comparison.newlyPassed.join(', ') || 'none'}`,
      `- Newly failed (${comparison.newlyFailed.length}): ${comparison.newlyFailed.join(', ') || 'none'}`,
      `- Added scenarios (${comparison.addedScenarios.length}): ${comparison.addedScenarios.join(', ') || 'none'}`,
      ...(comparison.removedScenarios.length
        ? [`- Removed scenarios (${comparison.removedScenarios.length}): ${comparison.removedScenarios.join(', ')}`]
        : []),
      '',
      '| Metric | Baseline | Current | Delta |',
      '| --- | --- | --- | ---: |',
      `| Completion | ${comparison.metrics.completion.baselineNumerator}/${comparison.metrics.completion.baselineDenominator} | ${comparison.metrics.completion.currentNumerator}/${comparison.metrics.completion.currentDenominator} | ${signed(comparison.metrics.completion.numeratorDelta)} |`,
      `| Premature stop | ${comparison.metrics.prematureStop.baselineNumerator}/${comparison.metrics.prematureStop.baselineDenominator} | ${comparison.metrics.prematureStop.currentNumerator}/${comparison.metrics.prematureStop.currentDenominator} | ${signed(comparison.metrics.prematureStop.numeratorDelta)} |`,
      `| Overrun | ${comparison.metrics.overrun.baselineNumerator}/${comparison.metrics.overrun.baselineDenominator} | ${comparison.metrics.overrun.currentNumerator}/${comparison.metrics.overrun.currentDenominator} | ${signed(comparison.metrics.overrun.numeratorDelta)} |`,
      `| False completion | ${comparison.metrics.falseCompletion.baselineNumerator}/${comparison.metrics.falseCompletion.baselineDenominator} | ${comparison.metrics.falseCompletion.currentNumerator}/${comparison.metrics.falseCompletion.currentDenominator} | ${signed(comparison.metrics.falseCompletion.numeratorDelta)} |`,
      `| Duplicate side effect | ${comparison.metrics.duplicateSideEffect.baselineNumerator}/${comparison.metrics.duplicateSideEffect.baselineDenominator} | ${comparison.metrics.duplicateSideEffect.currentNumerator}/${comparison.metrics.duplicateSideEffect.currentDenominator} | ${signed(comparison.metrics.duplicateSideEffect.numeratorDelta)} |`,
      `| Recovery defects | ${comparison.metrics.recoveryDefects.baselineNumerator}/${comparison.metrics.recoveryDefects.baselineDenominator} | ${comparison.metrics.recoveryDefects.currentNumerator}/${comparison.metrics.recoveryDefects.currentDenominator} | ${signed(comparison.metrics.recoveryDefects.numeratorDelta)} |`,
      `| Attribution defects | ${comparison.metrics.attributionDefects.baselineNumerator}/${comparison.metrics.attributionDefects.baselineDenominator} | ${comparison.metrics.attributionDefects.currentNumerator}/${comparison.metrics.attributionDefects.currentDenominator} | ${signed(comparison.metrics.attributionDefects.numeratorDelta)} |`,
      `| Unverified reviews | ${comparison.metrics.unverifiedReviews.baselineNumerator}/${comparison.metrics.unverifiedReviews.baselineDenominator} | ${comparison.metrics.unverifiedReviews.currentNumerator}/${comparison.metrics.unverifiedReviews.currentDenominator} | ${signed(comparison.metrics.unverifiedReviews.numeratorDelta)} |`,
    );
    if (comparison.statusChanges.length > 0) {
      lines.push(
        '',
        '| Scenario | Passed | Pi status | False completion | Classification |',
        '| --- | --- | --- | --- | --- |',
      );
      for (const change of comparison.statusChanges) {
        lines.push(
          `| ${change.id} | ${change.baselinePassed} -> ${change.currentPassed} | ${change.baselinePiStatus} -> ${change.currentPiStatus} | ${change.baselineFalseCompletion} -> ${change.currentFalseCompletion} | ${change.baselineClassification} -> ${change.currentClassification} |`,
        );
      }
    }
  }

  lines.push(
    '',
    '## Scenarios',
    '',
    '| Scenario | Suite | Dimension | Group | Role | Classification | Passed | Completed | Req | Tools | Tasks | Reviews | Timeout | ms | Reasons |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |',
  );
  for (const result of results) {
    lines.push(
      `| ${result.id} | ${result.suite} | ${result.dimension} | ${result.group} | ${result.role} | ${result.classification} | ${result.passed ? 'yes' : 'no'} | ${result.completed === null ? 'unknown' : String(result.completed)} | ${result.metrics.requests} | ${result.metrics.toolCalls} | ${result.metrics.taskCalls} | ${result.metrics.reviewTasks} | ${result.metrics.timeout ? 'yes' : 'no'} | ${result.metrics.elapsedMs} | ${result.reasons.join('; ')} |`,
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
    ? `${renderMarkdown(report)}\n`
    : `${renderTable()}\n`;

if (values.out) {
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, output);
  console.log(`Wrote ${values.out}`);
} else {
  process.stdout.write(output);
}
