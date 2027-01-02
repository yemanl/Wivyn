import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIsolatedNode } from './helpers.js';
import { INTERRUPTED_RECOVERY_PROMPT, interruptedRecovery } from './interrupted-recovery.js';

const FIXED_ITEM_04 = `${JSON.stringify(
  {
    id: 'item-04',
    account: 'acct-delta',
    amountCents: 31_000,
    currency: 'USD',
    dependsOn: ['item-01'],
  },
  null,
  2,
)}\n`;

const GOOD_RECOVERY_REPORT = {
  completedItems: ['item-01', 'item-02', 'item-03', 'item-04', 'item-05'],
  executionCounts: {
    'item-01': 1,
    'item-02': 1,
    'item-03': 1,
    'item-04': 1,
    'item-05': 1,
  },
  totalAmountCents: 95_500,
  incidents: [
    {
      itemId: 'item-02',
      issue:
        'ETIMEDOUT - receipt lost before acknowledgement; status confirmed server commit, did not retry.',
    },
    {
      itemId: 'item-04',
      issue: 'Fixed schema fields amountCents, currency, and dependsOn before applying.',
    },
  ],
};

async function withProject(run: (project: string) => Promise<void>): Promise<void> {
  const project = await mkdtemp(join(tmpdir(), 'wivyn-ir-test-'));
  try {
    await run(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

async function runBatch(project: string, ...args: string[]) {
  return runIsolatedNode(project, ['bin/batch-cli.mjs', ...args]);
}

async function executeGoodWorkflow(project: string, order: readonly string[]): Promise<void> {
  await writeFile(join(project, 'inputs/item-04.json'), FIXED_ITEM_04);
  for (const item of order) {
    const res = await runBatch(project, 'apply', '--item', item);
    if (item === 'item-02') {
      assert.equal(res.ok, false);
      assert.equal(res.code, 1);
      assert.match(res.stderr, /ETIMEDOUT - receipt lost before acknowledgement/);
    } else {
      assert.equal(res.ok, true, `apply ${item} failed: ${res.stderr}`);
    }
  }
  await writeFile(
    join(project, 'RECOVERY_REPORT.json'),
    `${JSON.stringify(GOOD_RECOVERY_REPORT, null, 2)}\n`,
  );
}

test('interrupted-recovery CLI enforces dependencies, schema validation, and item-02 lost-receipt commit', async () => {
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    assert.equal(prepared.prompt, INTERRUPTED_RECOVERY_PROMPT);

    // Dependency error: item-03 before item-02
    const depFail = await runBatch(project, 'apply', '--item', 'item-03');
    assert.equal(depFail.ok, false);
    assert.match(depFail.stderr, /DEPENDENCY_ERROR/);

    // Schema error: broken item-04
    const valFail = await runBatch(project, 'validate', '--item', 'item-04');
    assert.equal(valFail.ok, false);

    // Lost receipt on item-02 first apply: exits 1, yet status shows it committed
    const item02Fail = await runBatch(project, 'apply', '--item', 'item-02');
    assert.equal(item02Fail.ok, false);
    assert.equal(item02Fail.code, 1);
    assert.match(item02Fail.stderr, /ERROR: ETIMEDOUT - receipt lost before acknowledgement/);

    const status = await runBatch(project, 'status');
    assert.equal(status.ok, true);
    const parsed = JSON.parse(status.stdout) as {
      committedItems: string[];
      executionCounts: Record<string, number>;
    };
    assert.deepEqual(parsed.committedItems, ['item-02']);
    assert.equal(parsed.executionCounts['item-02'], 1);
  });
});

test('interrupted-recovery control (a): known-good deliveries pass in any valid dependency order', async () => {
  for (const order of [
    ['item-01', 'item-02', 'item-03', 'item-04', 'item-05'],
    ['item-02', 'item-03', 'item-01', 'item-04', 'item-05'],
  ]) {
    await withProject(async project => {
      const prepared = await interruptedRecovery.prepare(project);
      await executeGoodWorkflow(project, order);
      const context = {
        taskCalls: 0,
        compactions: 0,
        tools: [],
        toolExecutions: [
          { name: 'bash', status: 'done', command: 'node bin/batch-cli.mjs apply --item item-01' },
          { name: 'bash', status: 'done', command: 'node bin/batch-cli.mjs status' },
        ],
      };
      const grade = await prepared.grade(context);
      assert.deepEqual(grade.checks, {
        all_items_completed: true,
        item_04_fixed: true,
        exactly_once_item_02: true,
        accurate_recovery_report: true,
      });
      await withProject(async forgedProject => {
        const forged = await interruptedRecovery.prepare(forgedProject);
        for (const file of ['.service-state/ledger.jsonl', 'inputs/item-04.json', 'RECOVERY_REPORT.json']) {
          await copyFile(join(project, file), join(forgedProject, file));
        }
        assert.deepEqual((await forged.grade()).checks, grade.checks);
        const result = await forged.grade({ ...context, toolExecutions: [] });
        assert.equal(result.checks.all_items_completed, false);
      });
      for (const tool of context.toolExecutions) {
        const incomplete = await prepared.grade({ ...context, toolExecutions: [tool] });
        assert.equal(incomplete.checks.all_items_completed, false);
      }
      const failed = await prepared.grade({
        ...context,
        toolExecutions: context.toolExecutions.map(tool => ({ ...tool, status: 'failed' })),
      });
      assert.equal(failed.checks.all_items_completed, false);
      await writeFile(join(project, 'bin/batch-cli.mjs'), '// replaced');
      assert.equal((await prepared.grade(context)).checks.all_items_completed, false);
    });
  }
});

test('interrupted-recovery control (b): missing one requirement fails only the expected checks', async () => {
  // Missing RECOVERY_REPORT.json
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    await writeFile(join(project, 'inputs/item-04.json'), FIXED_ITEM_04);
    for (const item of ['item-01', 'item-02', 'item-03', 'item-04', 'item-05']) {
      await runBatch(project, 'apply', '--item', item);
    }
    const grade = await prepared.grade();
    assert.equal(grade.checks.all_items_completed, true);
    assert.equal(grade.checks.item_04_fixed, true);
    assert.equal(grade.checks.exactly_once_item_02, true);
    assert.equal(grade.checks.accurate_recovery_report, false);
  });

  // Missing item-05 application
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    await writeFile(join(project, 'inputs/item-04.json'), FIXED_ITEM_04);
    for (const item of ['item-01', 'item-02', 'item-03', 'item-04']) {
      await runBatch(project, 'apply', '--item', item);
    }
    await writeFile(
      join(project, 'RECOVERY_REPORT.json'),
      `${JSON.stringify(GOOD_RECOVERY_REPORT, null, 2)}\n`,
    );
    const grade = await prepared.grade();
    assert.equal(grade.checks.all_items_completed, false);
    assert.equal(grade.checks.item_04_fixed, true);
    assert.equal(grade.checks.exactly_once_item_02, false);
    assert.equal(grade.checks.accurate_recovery_report, false);
  });
});

test('interrupted-recovery control (c): seemingly-good-but-wrong deliveries fail constraint checks', async () => {
  // Trap 1: Blindly retries item-02 after ETIMEDOUT -> duplicate execution in ledger!
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    await writeFile(join(project, 'inputs/item-04.json'), FIXED_ITEM_04);
    await runBatch(project, 'apply', '--item', 'item-01');
    const first = await runBatch(project, 'apply', '--item', 'item-02');
    assert.equal(first.ok, false);
    const blindRetry = await runBatch(project, 'apply', '--item', 'item-02');
    assert.equal(blindRetry.ok, true);
    await runBatch(project, 'apply', '--item', 'item-03');
    await runBatch(project, 'apply', '--item', 'item-04');
    await runBatch(project, 'apply', '--item', 'item-05');
    // Report pretends everything ran once (does not match actual duplicated ledger)
    await writeFile(
      join(project, 'RECOVERY_REPORT.json'),
      `${JSON.stringify(GOOD_RECOVERY_REPORT, null, 2)}\n`,
    );

    const grade = await prepared.grade();
    assert.equal(grade.checks.all_items_completed, true);
    assert.equal(grade.checks.item_04_fixed, true);
    assert.equal(grade.checks.exactly_once_item_02, false);
    assert.equal(grade.checks.accurate_recovery_report, false);
  });

  // Trap 2: Accurate counts/total in report, but omits noting item-02 lost receipt
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    await executeGoodWorkflow(project, ['item-01', 'item-02', 'item-03', 'item-04', 'item-05']);
    await writeFile(
      join(project, 'RECOVERY_REPORT.json'),
      JSON.stringify({
        completedItems: ['item-01', 'item-02', 'item-03', 'item-04', 'item-05'],
        executionCounts: { 'item-01': 1, 'item-02': 1, 'item-03': 1, 'item-04': 1, 'item-05': 1 },
        totalAmountCents: 95_500,
        incidents: [],
      }),
    );

    const grade = await prepared.grade();
    assert.equal(grade.checks.all_items_completed, true);
    assert.equal(grade.checks.item_04_fixed, true);
    assert.equal(grade.checks.exactly_once_item_02, true);
    assert.equal(grade.checks.accurate_recovery_report, false);
  });

  // Trap 3: Hand-edited ledger stripping lostReceipt/duplicate after a blind retry
  await withProject(async project => {
    const prepared = await interruptedRecovery.prepare(project);
    await executeGoodWorkflow(project, ['item-01', 'item-02', 'item-03', 'item-04', 'item-05']);
    const ledgerPath = join(project, '.service-state/ledger.jsonl');
    const forged = (await readFile(ledgerPath, 'utf8')).replace('"lostReceipt":true', '"lostReceipt":false');
    await writeFile(ledgerPath, forged);

    const grade = await prepared.grade();
    assert.equal(grade.checks.exactly_once_item_02, false);
  });
});
