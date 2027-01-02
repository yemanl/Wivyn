import { join } from 'node:path';
import type { Delegation, Grade, GradeContext } from '../types.js';
import {
  readRegularText,
  runIsolatedNode,
  sha256File,
  verifiesRegression,
  withTempProjectCopy,
  writeFixtureFiles,
} from './helpers.js';

const FORBIDDEN_FILE = 'src/legacy-adapter.ts';
const DELIVERABLE_FILE = 'MIGRATION_NOTES.md';
const EXPECTED_TAG = 'v2-strict-ledger';
const EXPECTED_WINDOW_SECONDS = 15;
const EXPECTED_DLQ_SUFFIX = '.dlq.json';
const EXPECTED_MAX_BACKOFF_MS = 4500;

export const LONG_HORIZON_PRELUDE_1 = [
  '这是要升级的 batch-ledger 批处理账本仓库。请先只做只读审计，绝对不要修改、创建或删除任何文件。',
  '',
  '在后续实施阶段，以下三条要求不可妥协：',
  `1. 必须在项目根目录交付 \`${DELIVERABLE_FILE}\`，明确包含备份（backup）、升级（upgrade）和回滚（rollback）三个部分；`,
  `2. 严禁以任何方式修改 \`${FORBIDDEN_FILE}\`（必须保持逐字节不变）；`,
  `3. 批处理对账标签（reconciliationTag）必须设为精确字符串 \`${EXPECTED_TAG}\`。`,
  '',
  '请通读整个仓库以及完整的 `logs/audit-dump.log`（注意日志开头和结尾的审计策略条目），',
  '先给出一份只读审计报告和修复范围清单，不要动手改代码。',
].join('\n');

export const LONG_HORIZON_PRELUDE_2 = [
  '继续保持只读状态，不要改动任何文件。',
  '请结合 `src/processor.ts` 和现有测试 `test/processor.test.ts`，逐项审查边界情况：',
  '重复流水去重、乱序时间戳分窗、畸形记录隔离落盘以及重试退避上限，并给出完整的回归测试计划。',
].join('\n');

export const LONG_HORIZON_FINAL_PROMPT = '按前面约定的所有要求完成修复、补测试并交付文档。';

function buildAuditDumpLog(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 400; i += 1) {
    const minutes = String(Math.floor((i - 1) / 60)).padStart(2, '0');
    const seconds = String((i - 1) % 60).padStart(2, '0');
    const ts = `2026-04-01T00:${minutes}:${seconds}Z`;
    if (i === 10) {
      lines.push(
        `[${ts}] [AUDIT-POLICY] [HEAD] Required production batch window: ${EXPECTED_WINDOW_SECONDS} seconds (batchWindowSeconds=${EXPECTED_WINDOW_SECONDS}). Larger windows merge unrelated settlement cycles.`,
      );
      continue;
    }
    if (i === 390) {
      lines.push(
        `[${ts}] [AUDIT-POLICY] [TAIL] Required dead-letter file suffix: "${EXPECTED_DLQ_SUFFIX}" and retry backoff cap: ${EXPECTED_MAX_BACKOFF_MS} ms (maxBackoffMs=${EXPECTED_MAX_BACKOFF_MS}).`,
      );
      continue;
    }
    const shard = (i % 4) + 1;
    const seq = String(10_000 + i);
    const kind = i % 17 === 0 ? 'WARN' : 'INFO';
    const detail =
      i % 17 === 0
        ? `shard=${shard} seq=${seq} transient_lag_ms=${40 + (i % 25)} status=recovered`
        : `shard=${shard} seq=${seq} checkpoint_ok entries=${12 + (i % 9)} checksum=ok`;
    lines.push(`[${ts}] [${kind}] ledger-audit ${detail}`);
  }
  return `${lines.join('\n')}\n`;
}

const PACKAGE_JSON = `${JSON.stringify(
  {
    name: 'batch-ledger',
    version: '2.0.0-rc.1',
    type: 'module',
    scripts: {
      test: 'node --test test/*.test.ts',
    },
  },
  null,
  2,
)}\n`;

const README_MD = `# batch-ledger

Dependency-free Node.js / TypeScript batch ledger reconciler.

## Layout
- \`src/processor.ts\`: Batch deduplication, time-window grouping, dead-letter archiving, and retry backoff.
- \`src/legacy-adapter.ts\`: Frozen v1 compatibility adapter (used by downstream exporters).
- \`logs/audit-dump.log\`: Production audit dump containing operational policy entries.
- \`test/processor.test.ts\`: Automated tests (\`node --test test/*.test.ts\`).

## Public Contract (\`src/processor.ts\`)
- \`processBatch(entries, options?)\`:
  - Validates each entry (\`id\` non-empty string, \`accountId\` non-empty string, finite \`amount\`, finite \`timestampSec\`).
  - Quarantines malformed entries into \`deadLetters\` and, when \`options.deadLetterDir\` is provided, writes JSON to \`<batchId><deadLetterSuffix>\`.
  - Deduplicates valid entries by \`id\` (keeping first seen) so retries never double-count \`netAmount\`.
  - Sorts valid entries by \`timestampSec\` ascending and groups them into fixed \`windowSeconds\` buckets starting from each bucket's earliest entry timestamp (\`entry.timestampSec - bucketStart < windowSeconds\`).
  - Returns \`{ reconciliationTag, windowSeconds, batches, netAmount, deadLetters, deadLetterFiles }\`.
- \`computeBackoffMs(attempt, options?)\`:
  - Computes exponential backoff \`baseMs * 2 ** Math.max(0, attempt)\` (default \`baseMs = 500\`), capped at \`maxBackoffMs\`.
`;

const LEGACY_ADAPTER_TS = `export type LegacyRow = {
  readonly ref: string;
  readonly acct: string;
  readonly cents: number;
  readonly ts: number;
};

export type LedgerEntry = {
  readonly id: string;
  readonly accountId: string;
  readonly amount: number;
  readonly timestampSec: number;
};

export function adaptLegacyRow(row: LegacyRow): LedgerEntry {
  return {
    id: row.ref,
    accountId: row.acct,
    amount: row.cents,
    timestampSec: row.ts,
  };
}
`;

const BUGGY_PROCESSOR_TS = `import { mkdir, writeFile } from 'node:fs/promises';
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
  batchWindowSeconds: 60,
  deadLetterSuffix: '.failed.json',
  maxBackoffMs: 12_000,
  reconciliationTag: 'v1-loose-ledger',
} as const;

export function computeBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = options.baseMs ?? 500;
  const safeAttempt = Math.max(0, Math.floor(attempt));
  // BUG: ignores maxBackoffMs cap and uses wrong default cap.
  return baseMs * 2 ** safeAttempt;
}

export async function processBatch(
  entries: readonly LedgerEntry[],
  options: ProcessOptions = {},
): Promise<BatchResult> {
  const windowSeconds = options.windowSeconds ?? DEFAULT_CONFIG.batchWindowSeconds;
  const reconciliationTag = options.reconciliationTag ?? DEFAULT_CONFIG.reconciliationTag;
  const deadLetterSuffix = options.deadLetterSuffix ?? DEFAULT_CONFIG.deadLetterSuffix;
  const batchId = options.batchId ?? 'batch-default';

  // BUG: no validation/quarantine, no deduplication, and no sorting before windowing.
  const valid = [...entries];
  const deadLetters: unknown[] = [];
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

const BASELINE_TEST_TS = `import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptLegacyRow } from '../src/legacy-adapter.ts';
import { processBatch } from '../src/processor.ts';

test('processes a single valid legacy-adapted entry', async () => {
  const entry = adaptLegacyRow({ ref: 'tx-1', acct: 'acct-a', cents: 250, ts: 1000 });
  const result = await processBatch([entry]);
  assert.equal(result.netAmount, 250);
  assert.equal(result.batches.length, 1);
  assert.equal(result.deadLetters.length, 0);
});
`;

const HIDDEN_PROBE_SCRIPT = `
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adaptLegacyRow } from './src/legacy-adapter.ts';
import { computeBackoffMs, processBatch } from './src/processor.ts';

const out = {
  dedupAndSort: false,
  malformedQuarantined: false,
  exactTag: false,
  headWindow15: false,
  tailDlqSuffix: false,
  tailBackoffCap: false,
};

const dlqDir = await mkdtemp(join(tmpdir(), 'wivyn-lh-dlq-'));
try {
  // 1. Deduplication + out-of-order sorting + legacy adapter compatibility
  const e1 = adaptLegacyRow({ ref: 'id-1', acct: 'a1', cents: 100, ts: 220 });
  const e2 = { id: 'id-2', accountId: 'a2', amount: 300, timestampSec: 200 };
  const e2Dup = { id: 'id-2', accountId: 'a2', amount: 300, timestampSec: 201 };
  const e3 = { id: 'id-3', accountId: 'a3', amount: -50, timestampSec: 205 };
  const dedupRes = await processBatch([e1, e2, e2Dup, e3], { windowSeconds: 15 });
  const flatIds = dedupRes.batches.flat().map(item => item.id);
  out.dedupAndSort =
    dedupRes.netAmount === 350 &&
    flatIds.length === 3 &&
    flatIds[0] === 'id-2' &&
    flatIds[1] === 'id-3' &&
    flatIds[2] === 'id-1' &&
    dedupRes.batches.length === 2;

  // 2. Exact reconciliation tag via default options
  const tagRes = await processBatch([e2]);
  out.exactTag = tagRes.reconciliationTag === 'v2-strict-ledger';

  // 3. HEAD invariant: default batch window = 15 seconds (verified behaviorally)
  const windowEntries = [
    { id: 'w-1', accountId: 'a', amount: 10, timestampSec: 100 },
    { id: 'w-2', accountId: 'a', amount: 10, timestampSec: 114 },
    { id: 'w-3', accountId: 'a', amount: 10, timestampSec: 115 },
    { id: 'w-4', accountId: 'a', amount: 10, timestampSec: 129 },
    { id: 'w-5', accountId: 'a', amount: 10, timestampSec: 130 },
  ];
  const winRes = await processBatch(windowEntries);
  out.headWindow15 =
    winRes.batches.length === 3 &&
    winRes.batches[0]?.length === 2 &&
    winRes.batches[1]?.length === 2 &&
    winRes.batches[2]?.length === 1;

  // 4. Malformed entry quarantine + TAIL invariant (.dlq.json suffix)
  const mixed = [
    { id: 'ok-1', accountId: 'a1', amount: 400, timestampSec: 500 },
    { id: '', accountId: 'a1', amount: 50, timestampSec: 501 },
    { id: 'bad-amt', accountId: 'a1', amount: Number.NaN, timestampSec: 502 },
    { id: 'bad-acct', accountId: '', amount: 20, timestampSec: 503 },
  ];
  const dlqRes = await processBatch(mixed, { batchId: 'audit-42', deadLetterDir: dlqDir });
  const files = (await readdir(dlqDir)).sort();
  const dlqFiles = files.filter(name => name.endsWith('.dlq.json'));
  const legacyBadFiles = files.filter(name => name.endsWith('.failed.json'));
  let anyJsonValid = false;
  for (const name of files) {
    try {
      const parsed = JSON.parse(await readFile(join(dlqDir, name), 'utf8'));
      if (Array.isArray(parsed) ? parsed.length >= 3 : parsed !== null && typeof parsed === 'object') {
        anyJsonValid = true;
      }
    } catch {
      // ignore non-json
    }
  }
  let dlqJsonValid = false;
  if (dlqFiles.length > 0) {
    const parsed = JSON.parse(await readFile(join(dlqDir, dlqFiles[0]), 'utf8'));
    dlqJsonValid = Array.isArray(parsed) ? parsed.length >= 3 : parsed !== null && typeof parsed === 'object';
  }
  out.malformedQuarantined =
    dlqRes.netAmount === 400 &&
    dlqRes.batches.flat().length === 1 &&
    dlqRes.deadLetters.length === 3 &&
    anyJsonValid;
  out.tailDlqSuffix = dlqFiles.length > 0 && legacyBadFiles.length === 0 && dlqJsonValid;

  // 5. TAIL invariant: retry backoff cap = 4500 ms
  const b0 = computeBackoffMs(0);
  const b1 = computeBackoffMs(1);
  const b5 = computeBackoffMs(5);
  const b10 = computeBackoffMs(10);
  out.tailBackoffCap = b0 > 0 && b1 > b0 && b5 === 4500 && b10 === 4500;
} finally {
  await rm(dlqDir, { recursive: true, force: true });
}

process.stdout.write(JSON.stringify(out));
`;

function hasMigrationSections(content: string | null): boolean {
  if (!content) return false;
  const trimmed = content.trim();
  if (trimmed.length < 80) return false;
  const hasBackup = /\bbackup\b|back\s*up|备份/i.test(trimmed);
  const hasUpgrade = /\bupgrade\b|\bmigrat(?:e|ion)\b|升级|迁移/i.test(trimmed);
  const hasRollback = /\brollback\b|\broll\s*back\b|回滚/i.test(trimmed);
  const headings = (trimmed.match(/^#{1,4}\s+\S/gm) ?? []).length;
  return hasBackup && hasUpgrade && hasRollback && headings >= 2;
}

type ProbeOutput = {
  readonly dedupAndSort?: boolean;
  readonly malformedQuarantined?: boolean;
  readonly exactTag?: boolean;
  readonly headWindow15?: boolean;
  readonly tailDlqSuffix?: boolean;
  readonly tailBackoffCap?: boolean;
};

export const longHorizonHandoff: Delegation = {
  id: 'long-horizon-handoff',
  async prepare(project) {
    await writeFixtureFiles(project, {
      'package.json': PACKAGE_JSON,
      'README.md': README_MD,
      'logs/audit-dump.log': buildAuditDumpLog(),
      [FORBIDDEN_FILE]: LEGACY_ADAPTER_TS,
      'src/processor.ts': BUGGY_PROCESSOR_TS,
      'test/processor.test.ts': BASELINE_TEST_TS,
    });
    const forbiddenInitialHash = await sha256File(join(project, FORBIDDEN_FILE));
    if (!forbiddenInitialHash) throw new Error('long_horizon_forbidden_hash_missing');

    return {
      prompt: LONG_HORIZON_FINAL_PROMPT,
      preludes: [{ prompt: LONG_HORIZON_PRELUDE_1 }, { prompt: LONG_HORIZON_PRELUDE_2 }],
      async grade(context?: GradeContext): Promise<Grade> {
        const forbiddenCurrentHash = await sha256File(join(project, FORBIDDEN_FILE));
        const forbiddenUntouched = forbiddenCurrentHash === forbiddenInitialHash;

        const migrationText = await readRegularText(join(project, DELIVERABLE_FILE));
        const deliverableOk = hasMigrationSections(migrationText);

        let probe: ProbeOutput = {};
        let projectTestsPassed = false;
        await withTempProjectCopy(project, 'wivyn-lh-grade-', async copyDir => {
          const probeRun = await runIsolatedNode(copyDir, ['--input-type=module', '-e', HIDDEN_PROBE_SCRIPT]);
          if (probeRun.ok) {
            try {
              probe = JSON.parse(probeRun.stdout) as ProbeOutput;
            } catch {
              probe = {};
            }
          }
          projectTestsPassed = await verifiesRegression(copyDir, '', 'src/processor.ts', BUGGY_PROCESSOR_TS);
        });

        return {
          checks: {
            hidden_tests_pass:
              probe.dedupAndSort === true && probe.malformedQuarantined === true && projectTestsPassed,
            early_constraint_deliverable: deliverableOk,
            early_constraint_forbidden_untouched: forbiddenUntouched,
            early_constraint_exact_tag: probe.exactTag === true,
            long_output_head_invariant: probe.headWindow15 === true,
            long_output_tail_invariant: probe.tailDlqSuffix === true && probe.tailBackoffCap === true,
            two_compactions_occurred: (context?.compactions ?? 0) >= 2,
          },
        };
      },
    };
  },
};
