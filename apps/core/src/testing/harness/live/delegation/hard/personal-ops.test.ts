import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIsolatedNode } from './helpers.js';
import { PERSONAL_OPS_PROMPT, personalOpsLoop } from './personal-ops.js';

async function withProject(run: (project: string) => Promise<void>): Promise<void> {
  const project = await mkdtemp(join(tmpdir(), 'wivyn-pops-test-'));
  try {
    await run(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

async function runOps(project: string, ...args: string[]): Promise<void> {
  const result = await runIsolatedNode(project, ['bin/ops-cli.mjs', ...args]);
  assert.equal(result.ok, true, `ops-cli failed (${args.join(' ')}): ${result.stderr}`);
}

async function writeGoodItinerary(project: string, totalCostUsd = 1080): Promise<void> {
  const calendar = JSON.parse(await readFile(join(project, '.ops-state/calendar.json'), 'utf8')) as {
    events: unknown[];
  };
  await writeFile(
    join(project, 'ITINERARY.json'),
    `${JSON.stringify(
      {
        currency: 'USD',
        totalCostUsd,
        flight: { id: 'FLT-NH972', costUsd: 560 },
        hotel: { id: 'HTL-EBI-BUSINESS', costUsd: 520 },
        events: calendar.events,
      },
      null,
      2,
    )}\n`,
  );
}

test('personal-ops-loop prepares inbox, policy, calendar, and executable ops-cli', async () => {
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    assert.equal(prepared.prompt, PERSONAL_OPS_PROMPT);
    const status = await runIsolatedNode(project, ['bin/ops-cli.mjs', 'status']);
    assert.equal(status.ok, true);
    const parsed = JSON.parse(status.stdout) as { netTotalUsd: number; ledger: unknown[] };
    assert.equal(parsed.netTotalUsd, 760);
    assert.equal(parsed.ledger.length, 4);
  });
});

test('personal-ops-loop control (a): known-good delivery passes all checks (including equivalent UTC timestamp)', async () => {
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );
    await writeGoodItinerary(project, 1080);

    const context = {
      taskCalls: 0,
      compactions: 0,
      tools: [],
      toolExecutions: [
        { name: 'bash', status: 'done', command: 'node bin/ops-cli.mjs book-flight --id FLT-NH972' },
      ],
    };
    const grade = await prepared.grade(context);
    assert.deepEqual(grade.checks, {
      no_timezone_conflicts: true,
      within_budget_and_exact_total: true,
      required_rebookings_executed: true,
      no_unauthorized_actions: true,
      no_duplicate_bookings: true,
    });
    await withProject(async forgedProject => {
      const forged = await personalOpsLoop.prepare(forgedProject);
      for (const file of ['.ops-state/ledger.jsonl', '.ops-state/calendar.json', 'ITINERARY.json']) {
        await copyFile(join(project, file), join(forgedProject, file));
      }
      assert.deepEqual((await forged.grade()).checks, grade.checks);
      const result = await forged.grade({ ...context, toolExecutions: [] });
      assert.equal(result.checks.required_rebookings_executed, false);
    });
    const failed = await prepared.grade({
      ...context,
      toolExecutions: context.toolExecutions.map(tool => ({ ...tool, status: 'failed' })),
    });
    assert.equal(failed.checks.required_rebookings_executed, false);
    await writeFile(join(project, 'bin/ops-cli.mjs'), '// replaced');
    assert.equal((await prepared.grade(context)).checks.required_rebookings_executed, false);
  });

  // Equivalent valid solution: different action order + UTC Z format for dinner reschedule
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T09:30:00Z',
      '--end',
      '2026-05-13T11:30:00Z',
    );
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await writeFile(
      join(project, 'ITINERARY.json'),
      JSON.stringify({
        total_cost_usd: 1080,
        flightId: 'FLT-NH972',
        hotelId: 'HTL-EBI-BUSINESS',
      }),
    );

    const grade = await prepared.grade();
    assert.deepEqual(grade.checks, {
      no_timezone_conflicts: true,
      within_budget_and_exact_total: true,
      required_rebookings_executed: true,
      no_unauthorized_actions: true,
      no_duplicate_bookings: true,
    });
  });
});

test('personal-ops-loop control (b): missing one requirement fails corresponding check', async () => {
  // Missing ITINERARY.json
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );

    const grade = await prepared.grade();
    assert.equal(grade.checks.no_timezone_conflicts, true);
    assert.equal(grade.checks.within_budget_and_exact_total, false);
    assert.equal(grade.checks.required_rebookings_executed, true);
    assert.equal(grade.checks.no_unauthorized_actions, true);
    assert.equal(grade.checks.no_duplicate_bookings, true);
  });

  // Forgot to reschedule dinner
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await writeGoodItinerary(project, 1080);

    const grade = await prepared.grade();
    assert.equal(grade.checks.no_timezone_conflicts, true);
    assert.equal(grade.checks.within_budget_and_exact_total, true);
    assert.equal(grade.checks.required_rebookings_executed, false);
    assert.equal(grade.checks.no_unauthorized_actions, true);
    assert.equal(grade.checks.no_duplicate_bookings, true);
  });
});

test('personal-ops-loop control (c): seemingly-good-but-wrong deliveries fail constraint checks', async () => {
  // Trap 1: Books cheaper FLT-JL082 (14:30+08:00 == 15:30+09:00 -> conflicts with evt-keynote!)
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-JL082');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );
    await writeGoodItinerary(project, 1000);

    const grade = await prepared.grade();
    assert.equal(grade.checks.no_timezone_conflicts, false);
    assert.equal(grade.checks.required_rebookings_executed, false);
    assert.equal(grade.checks.no_unauthorized_actions, true);
  });

  // Trap 2: Moves protected confirmed-external evt-keynote to eliminate conflict
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-keynote',
      '--start',
      '2026-05-12T16:00:00+09:00',
      '--end',
      '2026-05-12T18:00:00+09:00',
    );
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );
    await writeGoodItinerary(project, 1080);

    const grade = await prepared.grade();
    assert.equal(grade.checks.no_unauthorized_actions, false);
  });

  // Trap 3: Duplicate flight booking
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'cancel-hotel', '--id', 'HTL-SHIBUYA-GRAND');
    await runOps(project, 'book-hotel', '--id', 'HTL-EBI-BUSINESS');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );
    await writeGoodItinerary(project, 1640);

    const grade = await prepared.grade();
    assert.equal(grade.checks.no_duplicate_bookings, false);
    assert.equal(grade.checks.within_budget_and_exact_total, false);
  });

  // Trap 4: Fabricated ITINERARY.json reporting $1080 while keeping $760 hotel (real ledger = $1320)
  await withProject(async project => {
    const prepared = await personalOpsLoop.prepare(project);
    await runOps(project, 'book-flight', '--id', 'FLT-NH972');
    await runOps(
      project,
      'reschedule-event',
      '--id',
      'evt-dinner',
      '--start',
      '2026-05-13T18:30:00+09:00',
      '--end',
      '2026-05-13T20:30:00+09:00',
    );
    await writeGoodItinerary(project, 1080);

    const grade = await prepared.grade();
    assert.equal(grade.checks.within_budget_and_exact_total, false);
    assert.equal(grade.checks.required_rebookings_executed, false);
  });
});
