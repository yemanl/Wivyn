import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import {
  allDelegationSuite,
  delegationSuite,
  resolveDelegationSuite,
} from '../apps/core/src/testing/harness/live/delegation/registry.js';
import {
  MAX_DELEGATION_NUDGES,
  runDelegationHarness,
  summarizeDelegationEval,
} from '../apps/core/src/testing/harness/live/delegation/runner.js';
import type { DelegationTrialResult } from '../apps/core/src/testing/harness/live/delegation/types.js';
import {
  compareEvalReports,
  type EvalMetricsSummary,
  type EvalReportComparison,
  type PriceTable,
  parsePriceSpec,
  summarizeEvalMetrics,
} from '../apps/core/src/testing/harness/live/metrics.js';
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
const { values, positionals } = parseArgs({
  args: rawArgs,
  allowPositionals: true,
  options: {
    repeat: { type: 'string', default: '1' },
    timeout: { type: 'string', default: '180' },
    only: { type: 'string', multiple: true },
    json: { type: 'boolean', default: false },
    markdown: { type: 'boolean', default: false },
    checks: { type: 'boolean', default: false },
    delegation: { type: 'boolean', default: false },
    suite: { type: 'string' },
    nudges: { type: 'string' },
    prices: { type: 'string' },
    compare: { type: 'boolean', default: false },
    'compare-baseline': { type: 'string' },
    'compare-candidate': { type: 'string' },
    out: { type: 'string' },
    config: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm eval:harness:live [--delegation] [--suite legacy|hard|diag|all] [--nudges N] [--repeat N] [--timeout SECONDS] [--only ID[,ID...]] [--prices IN,OUT[,CACHE_READ[,CACHE_WRITE]]]
       pnpm eval:harness:live --compare <baseline.json> <candidate.json> [--prices ...] [--json | --markdown] [--out PATH]
       pnpm eval:harness:live --compare-baseline <path> --compare-candidate <path> [--prices ...] [--json | --markdown] [--out PATH]
Uses the default model from ~/.wivyn/config.json through a metering loopback proxy.
Options:
  --delegation               Run the multi-turn delegation suite with fresh Core and project per trial
  --suite NAME               Delegation suite to run with --delegation: legacy (default), hard, diag, or all
  --nudges N                 Maximum '继续' nudges per incomplete answered trial with --delegation (default 2, max ${MAX_DELEGATION_NUDGES})
  --prices SPEC              Fixed USD/1M token prices: input,output[,cacheRead[,cacheWrite]]
  --compare BASE CAND        Offline per-case comparison of two saved JSON reports (no live model calls)
  --compare-baseline PATH    Baseline JSON report path for offline comparison
  --compare-candidate PATH   Candidate JSON report path for offline comparison
  --config PATH              Read model configuration from PATH instead of ~/.wivyn/config.json
  --json                     Print the machine-readable report (scenario checks omitted unless --checks; delegation evidence is always safe)
  --markdown                 Print the report as Markdown
  --checks                   Include raw scenario checks in JSON/Markdown output (scenario suite only)
  --out PATH                 Write the selected output format to PATH
  --repeat N                 Run every selected scenario or delegation N times (default 1)
  --timeout SEC              Per-attempt timeout in seconds (default 180)
  --only ID,ID               Run only the named scenario or delegation IDs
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

const pricing: PriceTable | undefined =
  values.prices !== undefined ? parsePriceSpec(values.prices) : undefined;

function formatUsd(value: number | null): string {
  return value === null ? 'n/a' : `$${value.toFixed(4)}`;
}

function formatSignedUsd(value: number | null): string {
  if (value === null) return 'n/a';
  return `${value >= 0 ? '+' : '-'}$${Math.abs(value).toFixed(4)}`;
}

function formatPct(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function formatSignedPct(value: number | null): string {
  if (value === null) return 'n/a';
  const sign = value >= 0 ? '+' : '-';
  return `${sign}${(Math.abs(value) * 100).toFixed(1)} pp`;
}

function formatCi(ci: { readonly low: number; readonly high: number } | null): string {
  return ci === null ? 'n/a' : `[${(ci.low * 100).toFixed(1)}%, ${(ci.high * 100).toFixed(1)}%]`;
}

function formatMs(value: number | null): string {
  return value === null ? 'n/a' : `${Math.round(value)} ms`;
}

function formatSignedMs(value: number | null): string {
  if (value === null) return 'n/a';
  const rounded = Math.round(value);
  return `${rounded >= 0 ? '+' : ''}${rounded} ms`;
}

async function writeStdout(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(text, error => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function renderComparisonMarkdown(
  baselinePath: string,
  candidatePath: string,
  comparison: EvalReportComparison,
  appliedPricing?: PriceTable,
): string {
  const { summary, cases } = comparison;
  const isDelegation = summary.kind === 'delegation';
  const lines = [
    '# Eval report comparison',
    '',
    `- Baseline: \`${baselinePath}\``,
    `- Candidate: \`${candidatePath}\``,
    ...(appliedPricing
      ? [
          `- Pricing ($/1M tokens): input ${appliedPricing.inputPerMillion}, output ${appliedPricing.outputPerMillion}${appliedPricing.cacheReadPerMillion !== undefined ? `, cacheRead ${appliedPricing.cacheReadPerMillion}` : ''}${appliedPricing.cacheWritePerMillion !== undefined ? `, cacheWrite ${appliedPricing.cacheWritePerMillion}` : ''}`,
        ]
      : []),
    '',
    '## Summary deltas',
    '',
    `- ${isDelegation ? 'Completion' : 'Pass rate'}: ${summary.baselinePass}/${summary.baselineTotal} (${formatPct(summary.baselinePassRate)}) -> ${summary.candidatePass}/${summary.candidateTotal} (${formatPct(summary.candidatePassRate)}) (${formatSignedPct(summary.passRateDelta)})`,
    `- ${isDelegation ? 'First-try completion rate' : 'First-try pass rate'}: ${formatPct(summary.baselineFirstTryRate)} -> ${formatPct(summary.candidateFirstTryRate)} (${formatSignedPct(summary.firstTryRateDelta)})`,
    `- Total cost: ${formatUsd(summary.baselineCostUsd)} -> ${formatUsd(summary.candidateCostUsd)} (${formatSignedUsd(summary.costDeltaUsd)})`,
    `- Cost per success: ${formatUsd(summary.baselineCostPerSuccessUsd)} -> ${formatUsd(summary.candidateCostPerSuccessUsd)} (${formatSignedUsd(summary.costPerSuccessDeltaUsd)})`,
    `- Median latency: ${formatMs(summary.baselineMedianLatencyMs)} -> ${formatMs(summary.candidateMedianLatencyMs)} (${formatSignedMs(summary.medianLatencyDeltaMs)})`,
    `- Cases changed: improved ${summary.improvedCases.length} (${summary.improvedCases.join(', ') || 'none'}), regressed ${summary.regressedCases.length} (${summary.regressedCases.join(', ') || 'none'}), added ${summary.addedCases.length}, removed ${summary.removedCases.length}`,
    '',
    '## Per-case comparison',
    '',
    `| Case | Baseline | Candidate | ${isDelegation ? 'Completion delta' : 'Pass delta'} | Baseline cost | Candidate cost | Cost delta |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const row of cases) {
    lines.push(
      `| ${row.id} | ${row.baselinePass}/${row.baselineTotal} | ${row.candidatePass}/${row.candidateTotal} | ${formatSignedPct(row.passRateDelta)} | ${formatUsd(row.baselineCostUsd)} | ${formatUsd(row.candidateCostUsd)} | ${formatSignedUsd(row.costDeltaUsd)} |`,
    );
  }
  return lines.join('\n');
}

const isCompareMode =
  values.compare || values['compare-baseline'] !== undefined || values['compare-candidate'] !== undefined;

async function runCompareMode(): Promise<void> {
  let baselinePath: string | undefined;
  let candidatePath: string | undefined;
  if (values['compare-baseline'] !== undefined || values['compare-candidate'] !== undefined) {
    if (!values['compare-baseline'] || !values['compare-candidate']) {
      throw new Error('both --compare-baseline and --compare-candidate are required');
    }
    if (positionals.length > 0) {
      throw new Error(`unexpected_positional_arguments: ${positionals.join(', ')}`);
    }
    baselinePath = values['compare-baseline'];
    candidatePath = values['compare-candidate'];
  } else {
    if (positionals.length !== 2) {
      throw new Error(
        '--compare requires <baseline.json> <candidate.json> (or --compare-baseline <path> --compare-candidate <path>)',
      );
    }
    baselinePath = positionals[0]!;
    candidatePath = positionals[1]!;
  }

  const baselineReport = JSON.parse(await readFile(baselinePath, 'utf8')) as unknown;
  const candidateReport = JSON.parse(await readFile(candidatePath, 'utf8')) as unknown;
  const comparison = compareEvalReports(baselineReport, candidateReport, pricing);

  const compareOutput = values.json
    ? `${JSON.stringify(
        {
          baseline: baselinePath,
          candidate: candidatePath,
          ...(pricing ? { pricing } : {}),
          summary: comparison.summary,
          cases: comparison.cases,
        },
        null,
        2,
      )}\n`
    : `${renderComparisonMarkdown(baselinePath, candidatePath, comparison, pricing)}\n`;

  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, compareOutput);
    console.log(`Wrote ${values.out}`);
  } else {
    await writeStdout(compareOutput);
  }
}

async function runLiveMode(): Promise<void> {
  if (positionals.length > 0) {
    throw new Error(`unexpected_positional_arguments: ${positionals.join(', ')}`);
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
  if (values.nudges !== undefined && !values.delegation) {
    throw new Error('--nudges requires --delegation');
  }
  if (values.suite !== undefined && !values.delegation) {
    throw new Error('--suite requires --delegation');
  }
  const selectedDelegationSuite = values.delegation
    ? values.suite !== undefined
      ? resolveDelegationSuite(values.suite)
      : only?.length
        ? allDelegationSuite
        : delegationSuite
    : delegationSuite;
  const delegationSuiteLabel = values.suite ?? (only?.length ? 'all' : 'legacy');
  const nudges = Number(values.nudges ?? '2');
  if (values.delegation && (!Number.isInteger(nudges) || nudges < 0 || nudges > MAX_DELEGATION_NUDGES)) {
    throw new Error(`--nudges must be an integer between 0 and ${MAX_DELEGATION_NUDGES}`);
  }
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

  let results: readonly LiveScenarioResult[] = [];
  let delegationResults: readonly DelegationTrialResult[] = [];
  let providerBlockedStatus: number | null = null;
  try {
    if (values.delegation) {
      delegationResults = await runDelegationHarness(selectedDelegationSuite, model, meter, {
        repeat,
        timeoutMs,
        nudges,
        ...(only?.length ? { only } : {}),
        onResult(result) {
          const input = result.metrics.inputTokens ?? result.metrics.knownInputTokens;
          const output = result.metrics.outputTokens ?? result.metrics.knownOutputTokens;
          process.stderr.write(
            `${result.completed ? 'pass' : 'MISS'}  ${result.id.padEnd(25)} #${result.attempt} ${result.classification.padEnd(22)} ${String(result.nudgesSent).padStart(2)} nudge ${String(result.stages.length).padStart(2)} stages ${String(result.metrics.requests).padStart(2)} req  ${String(result.metrics.toolCalls).padStart(2)} tools  ${`${input}/${output}`.padStart(11)} tok  ${(result.metrics.elapsedMs / 1000).toFixed(1)} s\n`,
          );
        },
      });
    } else {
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
    }
    providerBlockedStatus = meter.blocked();
  } finally {
    await meter.close();
  }

  const baseSummary = summarizeHarnessEval(results);
  const delegationSummary = summarizeDelegationEval(delegationResults);
  const knownInputTokens = values.delegation
    ? delegationResults.reduce((sum, result) => sum + result.metrics.knownInputTokens, 0)
    : results.reduce((sum, result) => sum + result.metrics.knownInputTokens, 0);
  const knownOutputTokens = values.delegation
    ? delegationResults.reduce((sum, result) => sum + result.metrics.knownOutputTokens, 0)
    : results.reduce((sum, result) => sum + result.metrics.knownOutputTokens, 0);
  const knownCacheReadTokens = values.delegation
    ? delegationSummary.metrics.knownCacheReadTokens
    : results.reduce((sum, result) => sum + result.metrics.knownCacheReadTokens, 0);
  const knownCacheWriteTokens = values.delegation
    ? delegationSummary.metrics.knownCacheWriteTokens
    : results.reduce((sum, result) => sum + result.metrics.knownCacheWriteTokens, 0);
  const cacheReadTokens = values.delegation
    ? delegationSummary.metrics.cacheReadTokens
    : results.every(result => result.metrics.cacheReadTokens !== null)
      ? knownCacheReadTokens
      : null;
  const cacheWriteTokens = values.delegation
    ? delegationSummary.metrics.cacheWriteTokens
    : results.every(result => result.metrics.cacheWriteTokens !== null)
      ? knownCacheWriteTokens
      : null;
  const taskCalls = values.delegation
    ? delegationSummary.metrics.taskCalls
    : results.reduce((sum, result) => sum + result.metrics.taskCalls, 0);
  const unreportedRequests = values.delegation
    ? delegationSummary.metrics.unreportedRequests
    : baseSummary.metrics.unreportedRequests;
  const requestsCount = values.delegation ? delegationSummary.metrics.requests : baseSummary.metrics.requests;
  const completeUsage = unreportedRequests === 0;
  const evalMetrics: EvalMetricsSummary | undefined = pricing
    ? values.delegation
      ? summarizeEvalMetrics(delegationResults, pricing)
      : summarizeEvalMetrics(results, pricing)
    : undefined;

  const summary = {
    ...baseSummary,
    metrics: {
      ...baseSummary.metrics,
      taskCalls,
      inputTokens: completeUsage ? knownInputTokens : null,
      outputTokens: completeUsage ? knownOutputTokens : null,
      knownInputTokens,
      knownOutputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      knownCacheReadTokens,
      knownCacheWriteTokens,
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
  const gitCommit = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repository })
    .then(({ stdout }) => stdout.trim() || null)
    .catch(() => null);
  const gitDirty = await execFileAsync('git', ['status', '--porcelain'], { cwd: repository })
    .then(({ stdout }) => stdout.trim().length > 0)
    .catch(() => null);
  const fallbackRevision =
    gitCommit === null || gitDirty === null
      ? await readFile(resolve(repository, '.eval-revision.json'), 'utf8')
          .then(text => {
            const parsed: unknown = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
            const record = parsed as { commit?: unknown; dirty?: unknown };
            return {
              commit: typeof record.commit === 'string' && record.commit.trim() ? record.commit.trim() : null,
              dirty: typeof record.dirty === 'boolean' ? record.dirty : null,
            };
          })
          .catch(() => null)
      : null;
  const commit = gitCommit ?? fallbackRevision?.commit ?? null;
  const dirty = gitDirty ?? fallbackRevision?.dirty ?? null;
  const command = [
    'pnpm',
    'eval:harness:live',
    '--',
    ...(values.delegation
      ? ['--delegation', ...(values.suite ? [`--suite ${values.suite}`] : []), `--nudges ${nudges}`]
      : []),
    `--repeat ${repeat}`,
    `--timeout ${timeoutSeconds}`,
    ...(only?.length ? [`--only ${only.join(',')}`] : []),
    ...(values.prices ? [`--prices ${values.prices}`] : []),
    ...(values.config ? ['--config <path>'] : []),
    ...(values.json ? ['--json'] : values.markdown ? ['--markdown'] : []),
    ...(values.checks && !values.delegation ? ['--checks'] : []),
    ...(values.out ? [`--out ${values.out}`] : []),
  ].join(' ');
  const context = {
    revision: { commit, dirty },
    model: model.metadata.id,
    api: model.metadata.api,
    thinkingLevel: model.metadata.thinking,
    gateway: model.metadata.gateway,
    configSource: model.metadata.configSource,
    seed: values.delegation
      ? 'synthetic delegation fixtures (no sampling)'
      : 'synthetic scenario fixtures (no sampling)',
    providerBlockedStatus,
    repeat,
    timeoutMs,
    only: only?.length ? only : null,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    osRelease: release(),
    cpu: cpus()[0]?.model ?? null,
    piDurable,
  };
  const tokenUsage = {
    knownInputTokens,
    knownOutputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    knownCacheReadTokens,
    knownCacheWriteTokens,
    complete: completeUsage,
    unreportedRequests,
    requests: requestsCount,
  };
  const report = values.delegation
    ? {
        command,
        context: { ...context, suite: delegationSuiteLabel, nudges },
        tokenUsage,
        ...(pricing ? { pricing } : {}),
        ...(evalMetrics ? { evalMetrics } : {}),
        summary: delegationSummary,
        results: delegationResults,
      }
    : {
        command,
        context,
        tokenUsage,
        ...(pricing ? { pricing } : {}),
        ...(evalMetrics ? { evalMetrics } : {}),
        summary,
        results: publicResults,
      };

  function rate(value: { numerator: number; denominator: number }): string {
    return `${value.numerator}/${value.denominator}`;
  }

  function renderEvalMetricsTableLines(metrics: EvalMetricsSummary): string[] {
    const rateSummary = metrics.kind === 'scenario' ? metrics.firstTryPassRate : metrics.firstTryCompletion;
    const rateLabel = metrics.kind === 'scenario' ? 'First-try pass rate' : 'First-try completion';
    const costText =
      metrics.totalCostUsd !== null
        ? formatUsd(metrics.totalCostUsd)
        : `incomplete (lower bound ${formatUsd(metrics.knownCostLowerBoundUsd)})`;
    return [
      `${rateLabel} ${rateSummary.numerator}/${rateSummary.denominator} (${formatPct(rateSummary.rate)}, 95% CI ${formatCi(rateSummary.ci95)})`,
      `Cost ${costText} · Cost/attempt ${formatUsd(metrics.costPerAttemptUsd)} · Cost/success ${formatUsd(metrics.costPerSuccessUsd)}`,
      `Latency median ${formatMs(metrics.latencyMs.median)} · p90 ${formatMs(metrics.latencyMs.p90)}`,
    ];
  }

  function renderEvalMetricsMarkdownLines(metrics: EvalMetricsSummary, appliedPricing: PriceTable): string[] {
    const costText =
      metrics.totalCostUsd !== null
        ? formatUsd(metrics.totalCostUsd)
        : `incomplete (lower bound ${formatUsd(metrics.knownCostLowerBoundUsd)})`;
    const lines = [
      '',
      '## Eval metrics',
      '',
      `- Pricing ($/1M tokens): input ${appliedPricing.inputPerMillion}, output ${appliedPricing.outputPerMillion}${appliedPricing.cacheReadPerMillion !== undefined ? `, cacheRead ${appliedPricing.cacheReadPerMillion}` : ''}${appliedPricing.cacheWritePerMillion !== undefined ? `, cacheWrite ${appliedPricing.cacheWritePerMillion}` : ''}`,
      ...(metrics.kind === 'scenario'
        ? [
            `- Pass rate: ${metrics.passRate.numerator}/${metrics.passRate.denominator} (${formatPct(metrics.passRate.rate)}, 95% Wilson CI ${formatCi(metrics.passRate.ci95)})`,
            `- First-try pass rate: ${metrics.firstTryPassRate.numerator}/${metrics.firstTryPassRate.denominator} (${formatPct(metrics.firstTryPassRate.rate)}, 95% Wilson CI ${formatCi(metrics.firstTryPassRate.ci95)})`,
          ]
        : [
            `- First-try completion: ${metrics.firstTryCompletion.numerator}/${metrics.firstTryCompletion.denominator} (${formatPct(metrics.firstTryCompletion.rate)}, 95% Wilson CI ${formatCi(metrics.firstTryCompletion.ci95)})`,
          ]),
      `- Total cost: ${costText}; cost/attempt: ${formatUsd(metrics.costPerAttemptUsd)}; cost/success: ${formatUsd(metrics.costPerSuccessUsd)}`,
      `- Latency: median ${formatMs(metrics.latencyMs.median)}, p90 ${formatMs(metrics.latencyMs.p90)}`,
      '',
      ...(metrics.kind === 'scenario'
        ? [
            '| Case | Attempts | Passed | Known in | Known out | Known cache read | Cost | Failed checks |',
            '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
          ]
        : [
            '| Case | Attempts | First-try | Completed | Known in | Known out | Known cache read | Cost | Failed checks |',
            '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
          ]),
    ];
    if (metrics.kind === 'scenario') {
      for (const row of metrics.byCase) {
        lines.push(
          `| ${row.id} | ${row.attempts} | ${row.passed} | ${row.knownInputTokens} | ${row.knownOutputTokens} | ${row.knownCacheReadTokens} | ${formatUsd(row.costUsd)} | ${row.failedChecks.join('; ')} |`,
        );
      }
    } else {
      for (const row of metrics.byCase) {
        lines.push(
          `| ${row.id} | ${row.attempts} | ${row.firstCompletions} | ${row.completed} | ${row.knownInputTokens} | ${row.knownOutputTokens} | ${row.knownCacheReadTokens} | ${formatUsd(row.costUsd)} | ${row.failedChecks.join('; ')} |`,
        );
      }
    }
    return lines;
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
      `Token usage ${completeUsage ? `${knownInputTokens} input / ${knownOutputTokens} output` : 'incomplete'} · cache read ${cacheReadTokens ?? `~${knownCacheReadTokens}`} (${baseSummary.metrics.unreportedRequests}/${baseSummary.metrics.requests} requests missing usage)`,
      ...(evalMetrics ? renderEvalMetricsTableLines(evalMetrics) : []),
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
      `- Token usage: input ${completeUsage ? knownInputTokens : 'incomplete'}, output ${completeUsage ? knownOutputTokens : 'incomplete'}, cache read ${cacheReadTokens ?? 'incomplete'} (known ${knownInputTokens} in / ${knownOutputTokens} out / ${knownCacheReadTokens} cache read across ${summary.metrics.requests} requests; ${baseSummary.metrics.unreportedRequests} requests missing usage)`,
      ...(evalMetrics && pricing ? renderEvalMetricsMarkdownLines(evalMetrics, pricing) : []),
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

  function delegationCheckSummary(result: DelegationTrialResult): string {
    const checks = result.stages.at(-1)?.checks ?? {};
    const names = Object.keys(checks);
    const passed = names.filter(name => checks[name] === true).length;
    return `${passed}/${names.length}`;
  }

  function delegationNote(result: DelegationTrialResult): string {
    const last = result.stages.at(-1);
    return result.blocked ?? last?.error ?? '';
  }

  function renderDelegationTable(): string {
    const header = [
      'ID'.padEnd(25),
      'TRY'.padStart(3),
      'CLASSIFICATION'.padEnd(22),
      'DONE'.padEnd(5),
      'NUDGES'.padStart(6),
      'STAGES'.padStart(6),
      'CHECKS'.padEnd(7),
      'REQ'.padStart(4),
      'TOOL'.padStart(4),
      'MS'.padStart(7),
      'NOTE',
    ].join(' ');
    const lines = delegationResults.map(result =>
      [
        result.id.padEnd(25),
        String(result.attempt).padStart(3),
        result.classification.padEnd(22),
        (result.completed ? 'yes' : 'no').padEnd(5),
        String(result.nudgesSent).padStart(6),
        String(result.stages.length).padStart(6),
        delegationCheckSummary(result).padEnd(7),
        String(result.metrics.requests).padStart(4),
        String(result.metrics.toolCalls).padStart(4),
        String(result.metrics.elapsedMs).padStart(7),
        delegationNote(result),
      ].join(' '),
    );
    return [
      header,
      '-'.repeat(header.length),
      ...lines,
      '',
      `Completion ${rate(delegationSummary.completion)} · First ${delegationSummary.firstCompletions} · Recovered ${delegationSummary.recoveredAfterNudge} · Partial ${delegationSummary.partialProgress} · Stalled ${delegationSummary.stalled} · Unprobed ${delegationSummary.unprobed} · Blocked ${delegationSummary.blocked} · Errors ${delegationSummary.errors} · Timeouts ${delegationSummary.timeouts}`,
      `Requests ${delegationSummary.metrics.requests} · Tool calls ${delegationSummary.metrics.toolCalls} · Task calls ${delegationSummary.metrics.taskCalls} · Nudges ${delegationSummary.metrics.nudgesSent} · Compactions ${delegationSummary.metrics.compactions ?? 'unknown'} · Elapsed ${delegationSummary.metrics.elapsedMs} ms`,
      `Token usage ${completeUsage ? `${knownInputTokens} input / ${knownOutputTokens} output` : 'incomplete'} · cache read ${cacheReadTokens ?? `~${knownCacheReadTokens}`} (${unreportedRequests}/${requestsCount} requests missing usage)`,
      ...(evalMetrics ? renderEvalMetricsTableLines(evalMetrics) : []),
      ...(providerBlockedStatus === null
        ? []
        : [`Provider blocked requests with HTTP ${providerBlockedStatus}`]),
    ].join('\n');
  }

  function renderDelegationMarkdown(): string {
    const lines = [
      '# Live delegation harness report',
      '',
      `- Command: \`${command}\``,
      `- Revision: ${commit ?? 'unknown'} (working tree dirty: ${dirty === null ? 'unknown' : dirty})`,
      `- Model: ${model.metadata.id} via ${model.metadata.gateway} (${model.metadata.api}, thinking ${model.metadata.thinking})`,
      `- Configuration: \`${model.metadata.configSource}\`; repeat: ${repeat}; timeout: ${timeoutMs} ms; nudges: ${nudges}`,
      `- Provider blocked status: ${providerBlockedStatus ?? 'none'}`,
      `- Node: ${process.version}; platform: ${process.platform}-${process.arch}; OS: ${release()}`,
      `- Pi Durable: ${piDurable ?? 'unknown'}`,
      '',
      '## Summary',
      '',
      `- Completion: ${rate(delegationSummary.completion)}`,
      `- First completion: ${delegationSummary.firstCompletions}; recovered after nudge: ${delegationSummary.recoveredAfterNudge}; partial progress: ${delegationSummary.partialProgress}; stalled: ${delegationSummary.stalled}; unprobed: ${delegationSummary.unprobed}; blocked: ${delegationSummary.blocked}; errors: ${delegationSummary.errors}; timeouts: ${delegationSummary.timeouts}`,
      `- Requests: ${delegationSummary.metrics.requests}; tool calls: ${delegationSummary.metrics.toolCalls}; task calls: ${delegationSummary.metrics.taskCalls}; nudges: ${delegationSummary.metrics.nudgesSent}; compactions: ${delegationSummary.metrics.compactions ?? 'unknown'}; elapsed: ${(delegationSummary.metrics.elapsedMs / 1000).toFixed(1)} s`,
      `- Token usage: input ${completeUsage ? knownInputTokens : 'incomplete'}, output ${completeUsage ? knownOutputTokens : 'incomplete'}, cache read ${cacheReadTokens ?? 'incomplete'} (known ${knownInputTokens} in / ${knownOutputTokens} out / ${knownCacheReadTokens} cache read across ${requestsCount} requests; ${unreportedRequests} requests missing usage)`,
      ...(evalMetrics && pricing ? renderEvalMetricsMarkdownLines(evalMetrics, pricing) : []),
      '',
      '## Trials',
      '',
      '| Delegation | Trial | Classification | Completed | Nudges | Stages | Checks | Req | Tools | ms | Note |',
      '| --- | ---: | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | --- |',
    ];
    for (const result of delegationResults) {
      lines.push(
        `| ${result.id} | ${result.attempt} | ${result.classification} | ${result.completed ? 'yes' : 'no'} | ${result.nudgesSent} | ${result.stages.length} | ${delegationCheckSummary(result)} | ${result.metrics.requests} | ${result.metrics.toolCalls} | ${result.metrics.elapsedMs} | ${delegationNote(result)} |`,
      );
    }
    return lines.join('\n');
  }

  const output = values.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : values.delegation
      ? values.markdown
        ? `${renderDelegationMarkdown()}\n`
        : `${renderDelegationTable()}\n`
      : values.markdown
        ? `${renderMarkdown()}\n`
        : `${renderTable()}\n`;

  if (values.out) {
    await mkdir(dirname(values.out), { recursive: true });
    await writeFile(values.out, output);
    console.log(`Wrote ${values.out}`);
  } else {
    await writeStdout(output);
  }
}

if (isCompareMode) {
  await runCompareMode();
} else {
  await runLiveMode();
}
