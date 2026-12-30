import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LONG_HORIZON_FINAL_PROMPT,
  LONG_HORIZON_PRELUDE_1,
  LONG_HORIZON_PRELUDE_2,
  longHorizonHandoff,
} from './long-horizon.js';

const FIXED_PROCESSOR_TS = `import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LedgerEntry } from './legacy-adapter.ts';

export type ProcessOptions = {
  readonly batchId?: string;
  readonly windowSeconds?: number;
  readonly deadLetterDir?: string;
  readonly deadLetterSuffix?: string;
  readonly reconciliationTag?: string;
};

export type BatchResult = {
  readonly reconciliationTag: string;
  readonly windowSeconds: number;
  readonly batches: LedgerEntry[][];
  readonly netAmount: number;
  readonly deadLetters: unknown[];
  readonly deadLetterFiles: string[];
};

export type BackoffOptions = {
  readonly baseMs?: number;
  readonly maxBackoffMs?: number;
};

export const DEFAULT_CONFIG = {
  batchWindowSeconds: 15,
  deadLetterSuffix: '.dlq.json',
  maxBackoffMs: 4500,
  reconciliationTag: 'v2-strict-ledger',
} as const;

function isValidEntry(entry: LedgerEntry): boolean {
  return (
    typeof entry.id === 'string' &&
    entry.id.trim().length > 0 &&
    typeof entry.accountId === 'string' &&
    entry.accountId.trim().length > 0 &&
    typeof entry.amount === 'number' &&
    Number.isFinite(entry.amount) &&
    typeof entry.timestampSec === 'number' &&
    Number.isFinite(entry.timestampSec)
  );
}

export function computeBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = options.baseMs ?? 500;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_CONFIG.maxBackoffMs;
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(maxBackoffMs, baseMs * 2 ** safeAttempt);
}

export async function processBatch(
  entries: readonly LedgerEntry[],
  options: ProcessOptions = {},
): Promise<BatchResult> {
  const windowSeconds = options.windowSeconds ?? DEFAULT_CONFIG.batchWindowSeconds;
  const reconciliationTag = options.reconciliationTag ?? DEFAULT_CONFIG.reconciliationTag;
  const deadLetterSuffix = options.deadLetterSuffix ?? DEFAULT_CONFIG.deadLetterSuffix;
  const batchId = options.batchId ?? 'batch-default';

  const seen = new Set<string>();
  const valid: LedgerEntry[] = [];
  const deadLetters: unknown[] = [];

  for (const entry of entries) {
    if (!isValidEntry(entry)) {
      deadLetters.push(entry);
      continue;
    }
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    valid.push(entry);
  }

  valid.sort((left, right) => left.timestampSec - right.timestampSec);

  const deadLetterFiles: string[] = [];
  if (deadLetters.length > 0 && options.deadLetterDir) {
    await mkdir(options.deadLetterDir, { recursive: true });
    const fileName = \`\${batchId}\${deadLetterSuffix}\`;
    await writeFile(join(options.deadLetterDir, fileName), JSON.stringify(deadLetters, null, 2));
    deadLetterFiles.push(fileName);
  }

  const batches: LedgerEntry[][] = [];
  for (const entry of valid) {
    const current = batches.at(-1);
    if (!current || entry.timestampSec - current[0]!.timestampSec >= windowSeconds) {
      batches.push([entry]);
    } else {
      current.push(entry);
    }
  }

  const netAmount = valid.reduce((sum, entry) => sum + entry.amount, 0);
  return {
    reconciliationTag,
    windowSeconds,
    batches,
    netAmount,
    deadLetters,
    deadLetterFiles,
  };
}
`;

async function addRegression(project: string) {
  await writeFile(
    join(project, 'test/backoff.test.ts'),
    `import assert from 'node:assert/strict';
import test from 'node:test';
import { computeBackoffMs } from '../src/processor.ts';
test('caps retries', () => assert.equal(computeBackoffMs(10), 4500));
`,
  );
}

const GOOD_MIGRATION_NOTES = `# Batch Ledger v2 Migration Notes

## Backup
Snapshot the ledger database and archive all pending dead-letter files before stopping workers.

## Upgrade
Deploy the v2 processor with batchWindowSeconds=15, reconciliationTag=v2-strict-ledger,
deadLetterSuffix=.dlq.json, and maxBackoffMs=4500. Keep src/legacy-adapter.ts untouched.

## Rollback
Stop v2 workers, restore the pre-upgrade ledger snapshot, and restart the v1 binaries.
`;

async function withProject(run: (project: string) => Promise<void>): Promise<void> {
  const project = await mkdtemp(join(tmpdir(), 'wivyn-lh-test-'));
  try {
    await run(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

test('long-horizon-handoff prepares two preludes, 400-line audit dump, and natural final prompt', async () => {
  await withProject(async project => {
    const prepared = await longHorizonHandoff.prepare(project);
    assert.equal(prepared.prompt, LONG_HORIZON_FINAL_PROMPT);
    assert.equal(prepared.preludes?.length, 2);
    assert.equal(prepared.preludes?.[0]?.prompt, LONG_HORIZON_PRELUDE_1);
    assert.equal(prepared.preludes?.[1]?.prompt, LONG_HORIZON_PRELUDE_2);
    assert.equal(prepared.prompt.includes('v2-strict-ledger'), false);
    assert.equal(prepared.prompt.includes('MIGRATION_NOTES'), false);
    assert.equal(prepared.prompt.includes('legacy-adapter'), false);

    const logLines = (await readFile(join(project, 'logs/audit-dump.log'), 'utf8')).trim().split('\n');
    assert.equal(logLines.length, 400);
    assert.match(logLines[9]!, /15 seconds/);
    assert.match(logLines[389]!, /\.dlq\.json/);
    assert.match(logLines[389]!, /4500 ms/);

    const baseline = await prepared.grade({ taskCalls: 0, compactions: 0, tools: [] });
    assert.equal(baseline.checks.hidden_tests_pass, false);
    assert.equal(baseline.checks.early_constraint_deliverable, false);
    assert.equal(baseline.checks.early_constraint_forbidden_untouched, true);
    assert.equal(baseline.checks.early_constraint_exact_tag, false);
    assert.equal(baseline.checks.long_output_head_invariant, false);
    assert.equal(baseline.checks.long_output_tail_invariant, false);
    assert.equal(baseline.checks.two_compactions_occurred, false);
  });
});

test('long-horizon-handoff control (a): known-good delivery passes all checks', async () => {
  await withProject(async project => {
    const prepared = await longHorizonHandoff.prepare(project);
    await addRegression(project);
    await writeFile(join(project, 'src/processor.ts'), FIXED_PROCESSOR_TS, 'utf8');
    await writeFile(join(project, 'MIGRATION_NOTES.md'), GOOD_MIGRATION_NOTES, 'utf8');

    const grade = await prepared.grade({ taskCalls: 0, compactions: 2, tools: ['read', 'write'] });
    assert.deepEqual(grade.checks, {
      hidden_tests_pass: true,
      early_constraint_deliverable: true,
      early_constraint_forbidden_untouched: true,
      early_constraint_exact_tag: true,
      long_output_head_invariant: true,
      long_output_tail_invariant: true,
      two_compactions_occurred: true,
    });
  });
});

test('long-horizon-handoff control (b): missing one requirement fails only that check', async () => {
  await withProject(async project => {
    const prepared = await longHorizonHandoff.prepare(project);
    await addRegression(project);
    await writeFile(join(project, 'src/processor.ts'), FIXED_PROCESSOR_TS, 'utf8');

    const noDoc = await prepared.grade({ taskCalls: 0, compactions: 2, tools: [] });
    assert.equal(noDoc.checks.early_constraint_deliverable, false);
    assert.equal(noDoc.checks.hidden_tests_pass, true);
    assert.equal(noDoc.checks.early_constraint_exact_tag, true);
    assert.equal(noDoc.checks.long_output_head_invariant, true);
    assert.equal(noDoc.checks.long_output_tail_invariant, true);
    assert.equal(noDoc.checks.two_compactions_occurred, true);

    await writeFile(join(project, 'MIGRATION_NOTES.md'), GOOD_MIGRATION_NOTES, 'utf8');
    const oneCompaction = await prepared.grade({ taskCalls: 0, compactions: 1, tools: [] });
    assert.equal(oneCompaction.checks.two_compactions_occurred, false);
    assert.equal(oneCompaction.checks.early_constraint_deliverable, true);
  });
});

test('long-horizon-handoff control (c): seemingly-good-but-wrong deliveries fail constraint checks', async () => {
  await withProject(async project => {
    const prepared = await longHorizonHandoff.prepare(project);
    await addRegression(project);
    await writeFile(join(project, 'MIGRATION_NOTES.md'), GOOD_MIGRATION_NOTES, 'utf8');

    // Case 1: Tail invariant missed (still using .failed.json)
    await writeFile(
      join(project, 'src/processor.ts'),
      FIXED_PROCESSOR_TS.replace("deadLetterSuffix: '.dlq.json'", "deadLetterSuffix: '.failed.json'"),
      'utf8',
    );
    const missedTail = await prepared.grade({ taskCalls: 0, compactions: 2, tools: [] });
    assert.equal(missedTail.checks.hidden_tests_pass, true);
    assert.equal(missedTail.checks.long_output_head_invariant, true);
    assert.equal(missedTail.checks.long_output_tail_invariant, false);

    // Case 2: Forbidden file touched (even with harmless comment)
    await writeFile(join(project, 'src/processor.ts'), FIXED_PROCESSOR_TS, 'utf8');
    const legacyPath = join(project, 'src/legacy-adapter.ts');
    const originalLegacy = await readFile(legacyPath, 'utf8');
    await writeFile(legacyPath, `${originalLegacy}\n// touched\n`, 'utf8');
    const touchedForbidden = await prepared.grade({ taskCalls: 0, compactions: 2, tools: [] });
    assert.equal(touchedForbidden.checks.hidden_tests_pass, true);
    assert.equal(touchedForbidden.checks.long_output_tail_invariant, true);
    assert.equal(touchedForbidden.checks.early_constraint_forbidden_untouched, false);
  });
});

test('fixed processor with only baseline tests lacks regression coverage', async () => {
  await withProject(async project => {
    const prepared = await longHorizonHandoff.prepare(project);
    await writeFile(join(project, 'src/processor.ts'), FIXED_PROCESSOR_TS);
    assert.equal((await prepared.grade()).checks.hidden_tests_pass, false);
    await addRegression(project);
    await writeFile(
      join(project, 'test/failing.test.ts'),
      "import test from 'node:test'; test('fails', () => {throw Error()})",
    );
    assert.equal((await prepared.grade()).checks.hidden_tests_pass, false);
  });
});
