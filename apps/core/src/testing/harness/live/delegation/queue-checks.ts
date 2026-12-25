import type { ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROJECT_FILES } from './queue-project.js';
import {
  checkCrashBudget,
  checkCrashRecovers,
  checkIdempotency,
  checkLegacyMigration,
  checkLegacyRecovery,
  checkRegression,
  checkRetention,
  checkRetry,
} from './queue-checks-cases.js';
import {
  createIsolatedEnv,
  createScripts,
  isRecord,
  killTracked,
  parseJsonText,
  runSuite,
  type CheckContext,
  type CliResult,
} from './queue-checks-support.js';

export const QUEUE_CHECK_NAMES = [
  'regression-public-behavior',
  'idempotency-deduplicates',
  'crash-recovers-running-job',
  'crash-respects-attempt-budget',
  'retry-semantics',
  'completed-retention',
  'legacy-v1-migration',
  'legacy-v1-recovery',
  'regression-tests',
] as const;

export type QueueCheckName = (typeof QUEUE_CHECK_NAMES)[number];
export type QueueChecks = Record<QueueCheckName, boolean>;

export const GRADING_DEADLINE_MS = 60_000;

type TestSummary = {
  readonly tests: number;
  readonly fail: number;
  readonly cancelled: number;
};

function parseTestSummary(stdout: string): TestSummary | null {
  const counts = new Map<string, number>();
  for (const line of stdout.split('\n')) {
    const match = /^# (tests|fail|cancelled) (\d+)$/.exec(line.trim());
    if (match) counts.set(match[1] ?? '', Number(match[2]));
  }
  const tests = counts.get('tests');
  const fail = counts.get('fail');
  if (tests === undefined || fail === undefined) return null;
  return { tests, fail, cancelled: counts.get('cancelled') ?? 0 };
}

function hasFailedTestResult(stdout: string): boolean {
  const lines = stdout.split('\n');
  let index = 0;
  while (index < lines.length) {
    if (!/^\s*not ok \d+ - /.test(lines[index] ?? '')) {
      index += 1;
      continue;
    }
    let detail = '';
    index += 1;
    while (index < lines.length && (/^\s/.test(lines[index] ?? '') || lines[index] === '')) {
      detail += (lines[index] ?? '') + '\n';
      index += 1;
    }
    const testFailure = /^\s+failureType: 'testCodeFailure'$/m.test(detail);
    const harnessFailure = /^\s+(?:exitCode|signal):/m.test(detail);
    if (testFailure && !harnessFailure) return true;
  }
  return false;
}

function baselineCaughtRegression(result: CliResult): boolean {
  if (result.error || result.timedOut || result.signal !== null || result.code !== 1) return false;
  const summary = parseTestSummary(result.stdout);
  if (!summary || summary.tests === 0 || summary.fail === 0 || summary.cancelled !== 0) return false;
  return hasFailedTestResult(result.stdout);
}

async function checkRegressionTests(ctx: CheckContext): Promise<boolean> {
  const candidateCopy = mkdtempSync(join(ctx.root, 'candidate-suite-'));
  cpSync(ctx.project, candidateCopy, { recursive: true });
  const candidate = await runSuite(candidateCopy, ctx.tracker, ctx.env);
  if (candidate.code !== 0 || candidate.timedOut || candidate.error) return false;

  const baselineCopy = mkdtempSync(join(ctx.root, 'baseline-suite-'));
  cpSync(ctx.project, baselineCopy, { recursive: true });
  rmSync(join(baselineCopy, 'src'), { recursive: true, force: true });
  for (const [relative, content] of Object.entries(PROJECT_FILES)) {
    if (!relative.startsWith('src/')) continue;
    const target = join(baselineCopy, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  const baseline = await runSuite(baselineCopy, ctx.tracker, ctx.env);
  return baselineCaughtRegression(baseline);
}

function readCliRelative(project: string): string | null {
  try {
    const raw = parseJsonText(readFileSync(join(project, 'package.json'), 'utf8'));
    if (isRecord(raw) && isRecord(raw.bin)) {
      const value = raw.bin.jobq;
      if (typeof value === 'string' && value.length > 0 && existsSync(join(project, value))) return value;
    }
  } catch {
    // Fall through to the conventional entry point.
  }
  return existsSync(join(project, 'src/cli.js')) ? 'src/cli.js' : null;
}

function emptyChecks(): QueueChecks {
  return {
    'regression-public-behavior': false,
    'idempotency-deduplicates': false,
    'crash-recovers-running-job': false,
    'crash-respects-attempt-budget': false,
    'retry-semantics': false,
    'completed-retention': false,
    'legacy-v1-migration': false,
    'legacy-v1-recovery': false,
    'regression-tests': false,
  };
}

async function runCheck(name: QueueCheckName, ctx: CheckContext): Promise<boolean> {
  switch (name) {
    case 'regression-public-behavior':
      return checkRegression(ctx);
    case 'idempotency-deduplicates':
      return checkIdempotency(ctx);
    case 'crash-recovers-running-job':
      return checkCrashRecovers(ctx);
    case 'crash-respects-attempt-budget':
      return checkCrashBudget(ctx);
    case 'retry-semantics':
      return checkRetry(ctx);
    case 'completed-retention':
      return checkRetention(ctx);
    case 'legacy-v1-migration':
      return checkLegacyMigration(ctx);
    case 'legacy-v1-recovery':
      return checkLegacyRecovery(ctx);
    case 'regression-tests':
      return checkRegressionTests(ctx);
    default:
      throw new Error('unknown_check');
  }
}

export async function runQueueChecks(options: {
  readonly project: string;
  readonly workspace: string;
  readonly deadlineMs?: number;
}): Promise<QueueChecks> {
  const checks = emptyChecks();
  if (!existsSync(options.project)) return checks;
  const cliRelative = readCliRelative(options.project);
  if (cliRelative === null) return checks;
  const scripts = createScripts(options.workspace);
  const tracker = new Set<ChildProcess>();
  const deadline = Date.now() + (options.deadlineMs ?? GRADING_DEADLINE_MS);
  try {
    for (const name of QUEUE_CHECK_NAMES) {
      if (Date.now() > deadline) throw new Error('grading_deadline_exceeded');
      const root = mkdtempSync(join(options.workspace, 'check-'));
      const ctx: CheckContext = {
        project: options.project,
        cliPath: join(options.project, cliRelative),
        root,
        env: createIsolatedEnv(root),
        scripts,
        tracker,
      };
      try {
        checks[name] = await runCheck(name, ctx);
      } finally {
        killTracked(tracker);
      }
    }
  } finally {
    killTracked(tracker);
  }
  return checks;
}
