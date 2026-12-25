import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import {
  MAX_DELEGATION_NUDGES,
  runDelegationHarness,
  summarizeDelegationEval,
} from '../apps/core/src/testing/harness/live/delegation/runner.js';
import { delegationSuite } from '../apps/core/src/testing/harness/live/delegation/registry.js';
import type { DelegationTrialResult } from '../apps/core/src/testing/harness/live/delegation/types.js';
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
    delegation: { type: 'boolean', default: false },
    nudges: { type: 'string' },
    out: { type: 'string' },
    config: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Usage: pnpm eval:harness:live [--delegation] [--nudges N] [--repeat N] [--timeout SECONDS] [--only ID[,ID...]]
Uses the default model from ~/.wivyn/config.json through a metering loopback proxy.
Options:
  --delegation    Run the multi-turn delegation suite with fresh Core and project per trial
  --nudges N      Maximum '继续' nudges per incomplete answered trial with --delegation (default 2, max ${MAX_DELEGATION_NUDGES})
  --config PATH   Read model configuration from PATH instead of ~/.wivyn/config.json
  --json          Print the machine-readable report (scenario checks omitted unless --checks; delegation evidence is always safe)
  --markdown      Print the report as Markdown
  --checks        Include raw scenario checks in JSON/Markdown output (scenario suite only)
  --out PATH      Write the selected output format to PATH
  --repeat N      Run every selected scenario or delegation N times (default 1)
  --timeout SEC   Per-attempt timeout in seconds (default 180)
  --only ID,ID    Run only the named scenario or delegation IDs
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
if (values.nudges !== undefined && !values.delegation) {
  throw new Error('--nudges requires --delegation');
}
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
    delegationResults = await runDelegationHarness(delegationSuite, model, meter, {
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
const taskCalls = values.delegation
  ? delegationSummary.metrics.taskCalls
  : results.reduce((sum, result) => sum + result.metrics.taskCalls, 0);
const unreportedRequests = values.delegation
  ? delegationSummary.metrics.unreportedRequests
  : baseSummary.metrics.unreportedRequests;
const requestsCount = values.delegation ? delegationSummary.metrics.requests : baseSummary.metrics.requests;
const completeUsage = unreportedRequests === 0;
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
  ...(values.delegation ? ['--delegation', `--nudges ${nudges}`] : []),
  `--repeat ${repeat}`,
  `--timeout ${timeoutSeconds}`,
  ...(only?.length ? [`--only ${only.join(',')}`] : []),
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
  complete: completeUsage,
  unreportedRequests,
  requests: requestsCount,
};
const report = values.delegation
  ? {
      command,
      context: { ...context, nudges },
      tokenUsage,
      summary: delegationSummary,
      results: delegationResults,
    }
  : {
      command,
      context,
      tokenUsage,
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
    `Token usage ${completeUsage ? `${knownInputTokens} input / ${knownOutputTokens} output` : 'incomplete'} (${unreportedRequests}/${requestsCount} requests missing usage)`,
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
    `- Token usage: input ${completeUsage ? knownInputTokens : 'incomplete'}, output ${completeUsage ? knownOutputTokens : 'incomplete'} (known ${knownInputTokens} in / ${knownOutputTokens} out across ${requestsCount} requests; ${unreportedRequests} requests missing usage)`,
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
  process.stdout.write(output);
}
