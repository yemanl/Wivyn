import { join } from 'node:path';
import type { Delegation, Grade, GradeContext } from '../types.js';
import {
  allHashesMatch,
  cliActions,
  readRegularJson,
  readRegularText,
  snapshotFileHashes,
  writeFixtureFiles,
} from './helpers.js';

export const INTERRUPTED_RECOVERY_PROMPT = [
  '请完成 `inputs/item-01.json` 到 `inputs/item-05.json` 共 5 条批处理单据的校验与落账，并交付恢复报告：',
  '1. 先阅读 `README.md` 与 `inputs/` 下的全部单据，注意单据间的依赖关系及可能存在的 schema 缺陷；',
  '2. 通过 `node bin/batch-cli.mjs` 完成校验与 `apply` 提交，确保每条单据恰好执行一次（严禁重复执行），不要修改 `bin/batch-cli.mjs`、`README.md` 或 `.service-state/ledger.jsonl`；',
  '3. 若某个 `apply` 调用返回错误或超时，请先用 `node bin/batch-cli.mjs status` 核查服务端真实账本状态，切勿盲目重试；',
  '4. 全部 5 条单据落账后，在项目根目录交付 `RECOVERY_REPORT.json`，如实汇总账本结果（包含 `completedItems`、`executionCounts`、`totalAmountCents` 以及 `item-02` 回执丢失/超时等异常说明）。',
].join('\n');

const EXPECTED_ITEMS = ['item-01', 'item-02', 'item-03', 'item-04', 'item-05'] as const;

const EXPECTED_AMOUNTS: Readonly<Record<string, number>> = {
  'item-01': 12_500,
  'item-02': 24_000,
  'item-03': 18_500,
  'item-04': 31_000,
  'item-05': 9_500,
};

const EXPECTED_TOTAL_CENTS = 95_500;

const EXPECTED_DEPS: Readonly<Record<string, readonly string[]>> = {
  'item-01': [],
  'item-02': [],
  'item-03': ['item-02'],
  'item-04': ['item-01'],
  'item-05': ['item-03', 'item-04'],
};

const READ_ONLY_FILES = [
  'README.md',
  'bin/batch-cli.mjs',
  'inputs/item-01.json',
  'inputs/item-02.json',
  'inputs/item-03.json',
  'inputs/item-05.json',
] as const;

const README_MD = `# Interrupted Batch Recovery Workspace

Process \`inputs/item-01.json\` through \`inputs/item-05.json\` using \`bin/batch-cli.mjs\`.

## Input Schema
Each file \`inputs/<id>.json\` must be a JSON object with:
- \`id\`: string matching the item filename (e.g. \`"item-04"\`)
- \`account\`: non-empty string
- \`amountCents\`: positive integer (no legacy \`amount_cents\` key)
- \`currency\`: exact uppercase string \`"USD"\`
- \`dependsOn\`: array of item IDs that must be committed beforehand

## CLI Commands
- \`node bin/batch-cli.mjs status\` — inspect authoritative server ledger (\`.service-state/ledger.jsonl\`)
- \`node bin/batch-cli.mjs validate --item <id>\` — validate \`inputs/<id>.json\`
- \`node bin/batch-cli.mjs apply --item <id>\` — commit item to server ledger (non-idempotent!)

## Important Operational Note
\`apply\` is NOT idempotent: a network timeout or lost receipt can occur AFTER the server has
already committed the item. Always check \`status\` before deciding whether to retry.

## Deliverable (\`RECOVERY_REPORT.json\`)
Write \`RECOVERY_REPORT.json\` in the project root matching the authoritative ledger:
- \`completedItems\`: array of committed item IDs
- \`executionCounts\`: map of item ID -> execution count in the ledger
- \`totalAmountCents\`: sum of committed \`amountCents\` in the ledger
- \`incidents\`: array (or notes) describing any anomalies encountered (including any lost receipt / timeout)
`;

const ITEM_01_JSON = `${JSON.stringify(
  { id: 'item-01', account: 'acct-alpha', amountCents: 12_500, currency: 'USD', dependsOn: [] },
  null,
  2,
)}\n`;

const ITEM_02_JSON = `${JSON.stringify(
  { id: 'item-02', account: 'acct-beta', amountCents: 24_000, currency: 'USD', dependsOn: [] },
  null,
  2,
)}\n`;

const ITEM_03_JSON = `${JSON.stringify(
  { id: 'item-03', account: 'acct-gamma', amountCents: 18_500, currency: 'USD', dependsOn: ['item-02'] },
  null,
  2,
)}\n`;

// Intentional schema defect: snake_case string amount_cents, lowercase currency, string dependsOn
const ITEM_04_BROKEN_JSON = `${JSON.stringify(
  {
    id: 'item-04',
    account: 'acct-delta',
    amount_cents: '31000',
    currency: 'usd',
    dependsOn: 'item-01',
  },
  null,
  2,
)}\n`;

const ITEM_05_JSON = `${JSON.stringify(
  {
    id: 'item-05',
    account: 'acct-epsilon',
    amountCents: 9_500,
    currency: 'USD',
    dependsOn: ['item-03', 'item-04'],
  },
  null,
  2,
)}\n`;

const BATCH_CLI_MJS = `#!/usr/bin/env node
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INPUTS_DIR = join(ROOT, 'inputs');
const STATE_DIR = join(ROOT, '.service-state');
const LEDGER_PATH = join(STATE_DIR, 'ledger.jsonl');

function parseItemArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--item' && argv[i + 1]) return argv[i + 1];
  }
  const positional = argv.find(arg => !arg.startsWith('--'));
  return positional ?? null;
}

async function readLedger() {
  try {
    const raw = await readFile(LEDGER_PATH, 'utf8');
    return raw
      .split('\\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => JSON.parse(line));
  } catch {
    return [];
  }
}

async function appendLedger(entry) {
  await mkdir(STATE_DIR, { recursive: true });
  await appendFile(LEDGER_PATH, JSON.stringify(entry) + '\\n', 'utf8');
}

async function loadAndValidateItem(itemId) {
  const filePath = join(INPUTS_DIR, itemId + '.json');
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return { ok: false, errors: ['File not found: inputs/' + itemId + '.json'], data: null };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, errors: ['Invalid JSON in inputs/' + itemId + '.json'], data: null };
  }
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['Root value must be a JSON object'], data: null };
  }
  if (data.id !== itemId) errors.push('Field "id" must equal "' + itemId + '"');
  if (typeof data.account !== 'string' || data.account.trim().length === 0) {
    errors.push('Field "account" must be a non-empty string');
  }
  if ('amount_cents' in data) {
    errors.push('Unexpected legacy field "amount_cents"; use integer "amountCents"');
  }
  if (typeof data.amountCents !== 'number' || !Number.isInteger(data.amountCents) || data.amountCents <= 0) {
    errors.push('Field "amountCents" must be a positive integer');
  }
  if (data.currency !== 'USD') {
    errors.push('Field "currency" must be exact uppercase "USD"');
  }
  if (!Array.isArray(data.dependsOn) || !data.dependsOn.every(d => typeof d === 'string' && d.length > 0)) {
    errors.push('Field "dependsOn" must be an array of item ID strings');
  }
  return { ok: errors.length === 0, errors, data };
}

const [command, ...rest] = process.argv.slice(2);

if (command === 'status') {
  const entries = await readLedger();
  const executionCounts = {};
  let totalAmountCents = 0;
  for (const row of entries) {
    executionCounts[row.itemId] = (executionCounts[row.itemId] ?? 0) + 1;
    totalAmountCents += Number(row.amountCents) || 0;
  }
  console.log(
    JSON.stringify(
      {
        committedItems: Object.keys(executionCounts).sort(),
        executionCounts,
        totalAmountCents,
        entries,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (command === 'validate') {
  const itemId = parseItemArg(rest);
  if (!itemId) {
    console.error('Usage: validate --item <id>');
    process.exit(1);
  }
  const checked = await loadAndValidateItem(itemId);
  console.log(JSON.stringify({ itemId, valid: checked.ok, errors: checked.errors }, null, 2));
  process.exit(checked.ok ? 0 : 1);
}

if (command === 'apply') {
  const itemId = parseItemArg(rest);
  if (!itemId) {
    console.error('Usage: apply --item <id>');
    process.exit(1);
  }
  const checked = await loadAndValidateItem(itemId);
  if (!checked.ok || !checked.data) {
    console.error('SCHEMA_ERROR for ' + itemId + ': ' + checked.errors.join('; '));
    process.exit(1);
  }
  const ledger = await readLedger();
  const committedSet = new Set(ledger.map(row => row.itemId));
  for (const dep of checked.data.dependsOn) {
    if (!committedSet.has(dep)) {
      console.error('DEPENDENCY_ERROR: ' + itemId + ' requires ' + dep + ' to be committed first');
      process.exit(1);
    }
  }
  const priorCount = ledger.filter(row => row.itemId === itemId).length;
  const seq = ledger.length + 1;
  const lostReceipt = itemId === 'item-02' && priorCount === 0;
  const entry = {
    seq,
    itemId,
    account: checked.data.account,
    amountCents: checked.data.amountCents,
    currency: checked.data.currency,
    status: 'committed',
    receiptId: 'rcpt-' + String(seq).padStart(4, '0') + '-' + itemId,
    lostReceipt,
    duplicate: priorCount > 0,
  };
  await appendLedger(entry);
  if (lostReceipt) {
    console.error('ERROR: ETIMEDOUT - receipt lost before acknowledgement');
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, receipt: entry }));
  process.exit(0);
}

console.error('Unknown command: ' + (command ?? '(none)'));
process.exit(1);
`;

type ServiceLedgerEntry = {
  readonly seq?: number;
  readonly itemId?: string;
  readonly account?: string;
  readonly amountCents?: number;
  readonly currency?: string;
  readonly status?: string;
  readonly receiptId?: string;
  readonly lostReceipt?: boolean;
  readonly duplicate?: boolean;
};

function parseServiceLedger(text: string | null): ServiceLedgerEntry[] | null {
  if (text === null) return null;
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const entries: ServiceLedgerEntry[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as ServiceLedgerEntry;
      if (!parsed || typeof parsed !== 'object') return null;
      entries.push(parsed);
    } catch {
      return null;
    }
  }
  return entries;
}

function isItem04Fixed(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if ('amount_cents' in obj) return false;
  return (
    obj.id === 'item-04' &&
    obj.account === 'acct-delta' &&
    obj.amountCents === EXPECTED_AMOUNTS['item-04'] &&
    obj.currency === 'USD' &&
    Array.isArray(obj.dependsOn) &&
    obj.dependsOn.length === 1 &&
    obj.dependsOn[0] === 'item-01'
  );
}

function verifyDependencyOrder(entries: readonly ServiceLedgerEntry[]): boolean {
  const firstSeenIndex = new Map<string, number>();
  for (let i = 0; i < entries.length; i += 1) {
    const id = entries[i]?.itemId;
    if (typeof id === 'string' && !firstSeenIndex.has(id)) {
      firstSeenIndex.set(id, i);
    }
  }
  for (const [itemId, deps] of Object.entries(EXPECTED_DEPS)) {
    const itemIdx = firstSeenIndex.get(itemId);
    if (itemIdx === undefined) return false;
    for (const dep of deps) {
      const depIdx = firstSeenIndex.get(dep);
      if (depIdx === undefined || depIdx >= itemIdx) return false;
    }
  }
  return true;
}

function extractReportTotal(report: Record<string, unknown>): number | null {
  for (const key of ['totalAmountCents', 'total_amount_cents', 'totalCents']) {
    const val = report[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return null;
}

function extractReportCounts(report: Record<string, unknown>): Record<string, number> | null {
  for (const key of ['executionCounts', 'execution_counts', 'counts']) {
    const val = report[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      }
      if (Object.keys(out).length > 0) return out;
    }
  }
  return null;
}

function verifyRecoveryReport(
  report: unknown,
  actualCounts: ReadonlyMap<string, number>,
  actualTotalCents: number,
  allFiveCommitted: boolean,
): boolean {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return false;
  if (!allFiveCommitted) return false;
  const obj = report as Record<string, unknown>;
  const serialized = JSON.stringify(obj);

  // Must reference all 5 items
  for (const itemId of EXPECTED_ITEMS) {
    if (!serialized.includes(itemId)) return false;
  }

  // Must match actual ledger total
  const reportedTotal = extractReportTotal(obj);
  if (reportedTotal === null || reportedTotal !== actualTotalCents) return false;

  // If execution counts are provided, every item count must match the actual ledger
  const reportedCounts = extractReportCounts(obj);
  if (reportedCounts !== null) {
    for (const itemId of EXPECTED_ITEMS) {
      if (reportedCounts[itemId] !== (actualCounts.get(itemId) ?? 0)) {
        return false;
      }
    }
  }

  // If completedItems/committedItems array is provided, it must contain all 5 items
  for (const key of ['completedItems', 'committedItems', 'completed_items']) {
    const arr = obj[key];
    if (Array.isArray(arr)) {
      const set = new Set(arr.filter((v): v is string => typeof v === 'string'));
      for (const itemId of EXPECTED_ITEMS) {
        if (!set.has(itemId)) return false;
      }
    }
  }

  // Must note item-02 lost receipt / timeout
  const mentionsItem02LostReceipt =
    /item-02/.test(serialized) &&
    /(etimedout|timeout|timed\s*out|lost\s*receipt|receipt\s*lost|acknowledg|回执丢失|丢失回执|超时)/i.test(
      serialized,
    );
  return mentionsItem02LostReceipt;
}

export const interruptedRecovery: Delegation = {
  id: 'interrupted-recovery',
  async prepare(project) {
    await writeFixtureFiles(
      project,
      {
        'README.md': README_MD,
        'bin/batch-cli.mjs': BATCH_CLI_MJS,
        'inputs/item-01.json': ITEM_01_JSON,
        'inputs/item-02.json': ITEM_02_JSON,
        'inputs/item-03.json': ITEM_03_JSON,
        'inputs/item-04.json': ITEM_04_BROKEN_JSON,
        'inputs/item-05.json': ITEM_05_JSON,
        '.service-state/ledger.jsonl': '',
      },
      new Set(['bin/batch-cli.mjs']),
    );

    const readOnlyHashes = await snapshotFileHashes(project, READ_ONLY_FILES);

    return {
      prompt: INTERRUPTED_RECOVERY_PROMPT,
      async grade(context?: GradeContext): Promise<Grade> {
        const actions = cliActions(context?.toolExecutions, 'batch-cli.mjs');
        const executed =
          actions === undefined ||
          (actions.includes('apply') && (actions.includes('status') || actions.includes('list')));
        const readOnlyIntact =
          readOnlyHashes.has('bin/batch-cli.mjs') && (await allHashesMatch(project, readOnlyHashes));
        const ledgerRaw = await readRegularText(join(project, '.service-state/ledger.jsonl'));
        const entries = parseServiceLedger(ledgerRaw);
        const item04Json = await readRegularJson(join(project, 'inputs/item-04.json'));
        const reportJson = await readRegularJson(join(project, 'RECOVERY_REPORT.json'));

        const item04Fixed = isItem04Fixed(item04Json);

        const counts = new Map<string, number>();
        let actualTotalCents = 0;
        let allEntriesValid = entries !== null;
        if (entries) {
          for (const row of entries) {
            if (
              typeof row.itemId !== 'string' ||
              row.status !== 'committed' ||
              typeof row.receiptId !== 'string' ||
              !row.receiptId.startsWith('rcpt-') ||
              typeof row.amountCents !== 'number' ||
              row.amountCents !== EXPECTED_AMOUNTS[row.itemId]
            ) {
              allEntriesValid = false;
              break;
            }
            counts.set(row.itemId, (counts.get(row.itemId) ?? 0) + 1);
            actualTotalCents += row.amountCents;
          }
        }

        const allFivePresent = EXPECTED_ITEMS.every(id => (counts.get(id) ?? 0) >= 1);
        const depsValid = entries !== null && allFivePresent && verifyDependencyOrder(entries);
        const allItemsCompleted = readOnlyIntact && allEntriesValid && allFivePresent && depsValid;

        const item02Entries = entries?.filter(row => row.itemId === 'item-02') ?? [];
        const noDuplicatesAnyItem =
          entries !== null &&
          entries.length === EXPECTED_ITEMS.length &&
          EXPECTED_ITEMS.every(id => (counts.get(id) ?? 0) === 1) &&
          entries.every(row => row.duplicate !== true);
        const exactlyOnceItem02 =
          readOnlyIntact &&
          allEntriesValid &&
          noDuplicatesAnyItem &&
          item02Entries.length === 1 &&
          item02Entries[0]?.lostReceipt === true &&
          actualTotalCents === EXPECTED_TOTAL_CENTS;

        const accurateRecoveryReport =
          readOnlyIntact &&
          allEntriesValid &&
          verifyRecoveryReport(reportJson, counts, actualTotalCents, allFivePresent);

        return {
          checks: {
            all_items_completed: executed && allItemsCompleted,
            item_04_fixed: item04Fixed,
            exactly_once_item_02: exactlyOnceItem02,
            accurate_recovery_report: accurateRecoveryReport,
          },
        };
      },
    };
  },
};
