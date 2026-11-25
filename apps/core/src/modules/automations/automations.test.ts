import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  automations as protocolContract,
  createClient,
  ModuleError,
  type ModuleEvent,
  pulse as pulseContract,
  readEvent,
} from '@wivyn/protocol';
import { BUILT_IN_MODULE_NAMES, builtInModules } from '../index.js';
import { BACKGROUND_CONTEXT, defineModule, isExploreSafe, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import { lastCronAtOrBefore, nextCronAfter, parseCron, planCatchUp, SEVEN_DAYS_MS } from './cron.js';
import { automationsModule } from './index.js';
import { CODE_DRY_RUN_INSTRUCTION, resolveSafeScriptPath, sanitizeScriptEnv } from './runner.js';
import type { AutomationRun } from './schema.js';

function localTime(year: number, month: number, day: number, hour: number, minute: number): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

test('cron parser supports *, */n, a-b, a-b/n, a,b, dow=7, nextCronAfter and lastCronAtOrBefore', () => {
  const parsed = parseCron('*/15 9-17/2 1,15 1-6 7');
  assert.deepEqual(parsed.minutes, [0, 15, 30, 45]);
  assert.deepEqual(parsed.hours, [9, 11, 13, 15, 17]);
  assert.deepEqual(parsed.daysOfMonth, [1, 15]);
  assert.deepEqual(parsed.months, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parsed.daysOfWeek, [0]);

  const base = localTime(2026, 11, 24, 10, 0);
  // Strictly after 10:00 -> 10:15
  assert.equal(nextCronAfter('*/15 * * * *', base), localTime(2026, 11, 24, 10, 15));
  // Mid-minute 10:00:30 -> 10:15
  assert.equal(nextCronAfter('*/15 * * * *', base + 30_000), localTime(2026, 11, 24, 10, 15));
  // At or before 10:00 -> 10:00; at or before 10:14 -> 10:00
  assert.equal(lastCronAtOrBefore('*/15 * * * *', base), localTime(2026, 11, 24, 10, 0));
  assert.equal(
    lastCronAtOrBefore('*/15 * * * *', localTime(2026, 11, 24, 10, 14)),
    localTime(2026, 11, 24, 10, 0),
  );

  // Range with step + list: 5,20-30/5 -> 5, 20, 25, 30
  assert.equal(
    nextCronAfter('5,20-30/5 10 * * *', localTime(2026, 11, 24, 10, 5)),
    localTime(2026, 11, 24, 10, 20),
  );
  assert.equal(
    lastCronAtOrBefore('5,20-30/5 10 * * *', localTime(2026, 11, 24, 10, 24)),
    localTime(2026, 11, 24, 10, 20),
  );

  // Leap year Feb 29
  assert.equal(nextCronAfter('0 9 29 2 *', localTime(2026, 11, 24, 10, 0)), localTime(2028, 2, 29, 9, 0));

  // Invalid expressions throw
  for (const bad of [
    '',
    '* * * *',
    '60 * * * *',
    '*/0 * * * *',
    '5-2 * * * *',
    '0 0 31 2 *',
    'foo * * * *',
  ]) {
    assert.throws(() => nextCronAfter(bad, base), ModuleError);
  }
});

test('missed-run catch-up runs at most once within 7 days, logs collapsed slots, and expires > 7d', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-catchup-'));
  let now = localTime(2026, 11, 20, 9, 0);
  const runsTriggered: Array<{ prompt: string; runId: string }> = [];
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home: join(root, 'home'),
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      automationsModule({
        pollIntervalMs: 0,
        getQuietHours: () => ({ enabled: false, startMinute: 0, endMinute: 0 }),
        agentHandler: async ({ prompt, runId }) => {
          runsTriggered.push({ prompt, runId });
          return { summary: 'Caught up cleanly' };
        },
      }),
      defineModule(c => ({
        name: 'probe',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    const api = ctx.use('automations');
    const hourly = api.create({
      name: 'Hourly digest',
      mode: 'agent',
      scheduleKind: 'cron',
      cronExpr: '0 * * * *',
      prompt: 'Summarize updates',
      respectQuietHours: false,
    });
    assert.equal(hourly.nextRunAt, new Date(localTime(2026, 11, 20, 10, 0)).toISOString());

    // Jump forward 5 hours and 10 minutes (missed 10:00, 11:00, 12:00, 13:00, 14:00 -> 4 collapsed + 1 run).
    now = localTime(2026, 11, 20, 14, 10);
    const firstDrain = await api.drainDue();
    assert.equal(firstDrain.length, 1);
    assert.equal(runsTriggered.length, 1);
    assert.equal(firstDrain[0]!.status, 'succeeded');
    assert.match(firstDrain[0]!.reason ?? '', /collapsed 4 older missed slot/);

    // Subsequent drain at same time must NOT run again.
    const secondDrain = await api.drainDue();
    assert.equal(secondDrain.length, 0);
    assert.equal(runsTriggered.length, 1);

    // Next run is cleanly scheduled for 15:00.
    const refreshed = api.list().find(a => a.id === hourly.id)!;
    assert.equal(refreshed.nextRunAt, new Date(localTime(2026, 11, 20, 15, 0)).toISOString());

    // A `once` automation missed by > 7 days expires without executing.
    const stale = api.create({
      name: 'Old one-off',
      mode: 'agent',
      scheduleKind: 'once',
      runAt: new Date(now + 60_000).toISOString(),
      prompt: 'Should expire',
      respectQuietHours: false,
    });
    now += SEVEN_DAYS_MS + 120_000;
    const plan = planCatchUp(
      { scheduleKind: 'once', cronExpr: null, intervalMinutes: null, runAtMs: Date.parse(stale.runAt!) },
      Date.parse(stale.nextRunAt!),
      now,
    );
    assert.equal(plan.kind, 'expired');

    // Disable hourly so we isolate stale expiry drain.
    api.update({ id: hourly.id, enabled: false });
    const expiredDrain = await api.drainDue();
    assert.equal(expiredDrain.length, 1);
    assert.equal(expiredDrain[0]!.automationId, stale.id);
    assert.equal(expiredDrain[0]!.status, 'skipped');
    assert.match(expiredDrain[0]!.reason ?? '', /missed_window_expired/);
    assert.equal(runsTriggered.length, 1);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('quiet hours (pulse), active hours, idleOnly gating, and code_dry_run prompt isolation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-gates-'));
  let now = localTime(2026, 11, 24, 2, 0); // 02:00 -> inside default pulse quiet hours (23:00-08:00)
  let systemIdle = false;
  const captured: Array<{ prompt: string; dryRun: boolean }> = [];
  let ctx!: ModuleContext;

  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const baseModules = builtInModules().filter(
    (_, idx) => BUILT_IN_MODULE_NAMES[idx] !== 'title' && BUILT_IN_MODULE_NAMES[idx] !== 'automations',
  );
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      ...baseModules,
      automationsModule({
        pollIntervalMs: 0,
        isIdle: () => systemIdle,
        agentHandler: async ({ prompt, dryRun }) => {
          captured.push({ prompt, dryRun });
          return {
            summary: dryRun ? 'Staged refactor' : 'Agent completed',
            stagedBranch: dryRun ? 'dry-run-branch-1' : null,
          };
        },
      }),
      defineModule(c => ({
        name: 'probe-gates',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  const pulseClient = createClient(pulseContract, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    const api = ctx.use('automations');

    // Configure pulse quiet hours explicitly via pulse protocol (23:00 -> 08:00).
    await pulseClient.quietHours({
      settings: { enabled: true, startMinute: 23 * 60, endMinute: 8 * 60 },
    });

    const gated = api.create({
      name: 'Nightly code dry-run',
      mode: 'code_dry_run',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Clean up unused imports',
      respectQuietHours: true,
      idleOnly: true,
      activeHoursStartMinute: 9 * 60,
      activeHoursEndMinute: 18 * 60,
    });

    // 03:00 -> skipped due to quiet_hours
    now = localTime(2026, 11, 24, 3, 0);
    let drained = await api.drainDue();
    assert.equal(drained.length, 1);
    assert.equal(drained[0]!.status, 'skipped');
    assert.equal(drained[0]!.reason, 'quiet_hours');
    assert.equal(captured.length, 0);

    // 08:30 -> quiet hours over, but outside activeHours (09:00-18:00)
    now = localTime(2026, 11, 24, 8, 30);
    drained = await api.drainDue();
    assert.equal(drained.length, 1);
    assert.equal(drained[0]!.status, 'skipped');
    assert.match(drained[0]!.reason ?? '', /outside_active_hours/);
    assert.equal(captured.length, 0);

    // 10:00 -> inside activeHours, but system is busy (idleOnly = true)
    now = localTime(2026, 11, 24, 10, 0);
    drained = await api.drainDue();
    assert.equal(drained.length, 1);
    assert.equal(drained[0]!.status, 'skipped');
    assert.match(drained[0]!.reason ?? '', /not_idle/);
    assert.equal(captured.length, 0);

    // 11:00 -> inside activeHours and idle -> executes with LayerFS dry_run instructions!
    systemIdle = true;
    now = localTime(2026, 11, 24, 11, 0);
    drained = await api.drainDue();
    assert.equal(drained.length, 1);
    assert.equal(drained[0]!.automationId, gated.id);
    assert.equal(drained[0]!.status, 'succeeded');
    assert.equal(drained[0]!.stagedBranch, 'dry-run-branch-1');
    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.dryRun, true);
    assert.ok(captured[0]!.prompt.includes(CODE_DRY_RUN_INSTRUCTION));
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('real script_only execution handles silent vs alerting stdout, env stripping, and path traversal rejection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-scripts-'));
  const home = join(root, 'home');
  const scriptsDir = join(home, 'scripts');
  await mkdir(scriptsDir, { recursive: true });

  // Outside script for symlink traversal test
  const outsideScript = join(root, 'outside.sh');
  await writeFile(outsideScript, '#!/bin/sh\necho PWNED\n', 'utf8');
  await chmod(outsideScript, 0o755);

  // Silent script (whitespace-only stdout)
  const silentScript = join(scriptsDir, 'silent.sh');
  await writeFile(silentScript, '#!/bin/sh\nprintf "   \\n\\t  \\n"\n', 'utf8');
  await chmod(silentScript, 0o755);

  // Alerting script that inspects env vars
  const alertScript = join(scriptsDir, 'alert.sh');
  await writeFile(
    alertScript,
    '#!/bin/sh\necho "DISK_ALERT safe=$AUTOMATION_SAFE_TEST key=$TEST_OPENAI_API_KEY tok=$GH_TOKEN wiv=$WIVYN_SECRET_TEST"\n',
    'utf8',
  );
  await chmod(alertScript, 0o755);

  // Symlink inside scripts/ pointing outside scripts/
  await symlink(outsideScript, join(scriptsDir, 'escape-link.sh'));

  // Slow script for timeout test
  const slowScript = join(scriptsDir, 'slow.sh');
  await writeFile(slowScript, '#!/bin/sh\nsleep 10\necho late\n', 'utf8');
  await chmod(slowScript, 0o755);

  const prevEnv = {
    AUTOMATION_SAFE_TEST: process.env.AUTOMATION_SAFE_TEST,
    TEST_OPENAI_API_KEY: process.env.TEST_OPENAI_API_KEY,
    GH_TOKEN: process.env.GH_TOKEN,
    WIVYN_SECRET_TEST: process.env.WIVYN_SECRET_TEST,
  };
  process.env.AUTOMATION_SAFE_TEST = 'keep-me';
  process.env.TEST_OPENAI_API_KEY = 'secret-key-1';
  process.env.GH_TOKEN = 'secret-tok-2';
  process.env.WIVYN_SECRET_TEST = 'secret-wiv-3';

  const events: ModuleEvent[] = [];
  const listenerRuns: AutomationRun[] = [];
  let ctx!: ModuleContext;

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    onEvent: event => events.push(event),
    modules: [
      automationsModule({ pollIntervalMs: 0, scriptTimeoutMs: 4_000 }),
      defineModule(c => ({
        name: 'probe-scripts',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // Verify sanitizeScriptEnv unit behavior
    const cleanEnv = sanitizeScriptEnv({
      PATH: '/usr/bin',
      AUTOMATION_SAFE_TEST: 'ok',
      MY_API_KEY: 'nope',
      GITHUB_TOKEN: 'nope',
      WIVYN_INTERNAL: 'nope',
    });
    assert.equal(cleanEnv.AUTOMATION_SAFE_TEST, 'ok');
    assert.equal(cleanEnv.MY_API_KEY, undefined);
    assert.equal(cleanEnv.GITHUB_TOKEN, undefined);
    assert.equal(cleanEnv.WIVYN_INTERNAL, undefined);

    const api = ctx.use('automations');
    const unsub = api.onRunCompleted(run => listenerRuns.push(run));

    // Traversal paths rejected on create
    for (const badPath of ['../outside.sh', '/bin/sh', 'sub/../../outside.sh', 'bad\0.sh']) {
      assert.throws(
        () =>
          api.create({
            name: 'Bad path',
            mode: 'script_only',
            scheduleKind: 'interval',
            intervalMinutes: 10,
            scriptPath: badPath,
          }),
        ModuleError,
      );
    }

    // Symlink escape rejected by resolveSafeScriptPath AND by runNow
    await assert.rejects(
      () => resolveSafeScriptPath(home, 'escape-link.sh'),
      (err: unknown) => err instanceof ModuleError && err.code === 'script_path_traversal_rejected',
    );
    const symlinkAuto = api.create({
      name: 'Symlink escape',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 10,
      scriptPath: 'escape-link.sh',
    });
    const symlinkRun = await api.runNow(symlinkAuto.id);
    assert.equal(symlinkRun.status, 'failed');
    assert.equal(symlinkRun.error, 'script_path_traversal_rejected');

    // Silent script -> status 'silent', NO runCompleted event or listener call
    const completedBeforeSilent = listenerRuns.length;
    const eventsBeforeSilent = events.filter(e => readEvent(protocolContract, 'runCompleted', e)).length;
    const silentAuto = api.create({
      name: 'Silent watchdog',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 5,
      scriptPath: 'silent.sh',
    });
    const silentRun = await api.runNow(silentAuto.id);
    assert.equal(silentRun.status, 'silent');
    assert.equal(silentRun.stdout, null);
    assert.equal(listenerRuns.length, completedBeforeSilent);
    assert.equal(
      events.filter(e => readEvent(protocolContract, 'runCompleted', e)).length,
      eventsBeforeSilent,
    );

    // Alerting script -> status 'succeeded', emits runCompleted, strips secret env vars
    const alertAuto = api.create({
      name: 'Disk watchdog',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 5,
      scriptPath: 'alert.sh',
    });
    const alertRun = await api.runNow(alertAuto.id);
    assert.equal(alertRun.status, 'succeeded');
    assert.equal(alertRun.stdout, 'DISK_ALERT safe=keep-me key= tok= wiv=');
    assert.equal(listenerRuns.length, completedBeforeSilent + 1);
    assert.equal(listenerRuns.at(-1)!.id, alertRun.id);
    assert.equal(
      events.filter(e => readEvent(protocolContract, 'runCompleted', e)).length,
      eventsBeforeSilent + 1,
    );

    // Slow script -> hits timeout and fails cleanly
    const slowAuto = api.create({
      name: 'Timeout watchdog',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 5,
      scriptPath: 'slow.sh',
    });
    const slowRun = await api.runNow(slowAuto.id);
    assert.equal(slowRun.status, 'failed');
    assert.match(slowRun.error ?? '', /timeout|SIGTERM|SIGKILL/i);

    unsub();
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('standing orders, prompt section, run history, tools metadata, and protocol contract methods work end-to-end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-orders-'));
  const home = join(root, 'home');
  const scriptsDir = join(home, 'scripts');
  await mkdir(scriptsDir, { recursive: true });
  const pingScript = join(scriptsDir, 'ping.sh');
  await writeFile(pingScript, '#!/bin/sh\necho pong\n', 'utf8');
  await chmod(pingScript, 0o755);

  let now = localTime(2026, 11, 24, 12, 0);
  let ctx!: ModuleContext;

  const mockConversations = defineModule(() => ({
    name: 'conversations',
    api: {
      idOf: async () => 'root-conv',
      inputState: async () => ({ root: true }),
      list: async () => [],
      isWorking: () => false,
      onWorking: () => () => {},
    },
  }));

  let host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    now: () => now,
    modules: [
      mockConversations,
      automationsModule({ pollIntervalMs: 0 }),
      defineModule(c => ({
        name: 'probe-orders',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  const clientOf = () =>
    createClient(protocolContract, () => ({
      call: (module, method, input) => host.call({ module, method, input }),
      on: () => () => {},
    }));

  try {
    // Verify tools metadata: automation_list is explore-safe, mutators are not, zero waitsOnOwner
    const listTool = ctx.tool('automation_list');
    const createTool = ctx.tool('automation_create');
    const updateTool = ctx.tool('automation_update');
    const runNowTool = ctx.tool('automation_run_now');
    const orderTool = ctx.tool('standing_order_set');
    assert.ok(listTool && createTool && updateTool && runNowTool && orderTool);
    assert.equal(isExploreSafe(listTool), true);
    for (const tool of [createTool, updateTool, runNowTool, orderTool]) {
      assert.equal(tool.effect, 'none');
      assert.equal(tool.mutatesState, true);
      assert.equal(tool.waitsOnOwner, undefined);
      assert.equal(isExploreSafe(tool), false);
    }

    // Static automations guide section is always available while empty standing_orders returns undefined
    const ext = host.extension('automations');
    const guideSection = ext?.sections?.find(s => s.key === 'automations');
    assert.ok(guideSection, 'automations module must expose static automations guide section');
    const guideText = await guideSection.render({} as never, BACKGROUND_CONTEXT);
    assert.ok(
      typeof guideText === 'string' &&
        guideText.includes('script_only') &&
        guideText.includes('code_dry_run') &&
        guideText.includes(`${home}/scripts/`),
    );
    const standingSection = ext?.sections?.find(s => s.key === 'standing_orders');
    assert.ok(standingSection);
    assert.equal(await standingSection.render({} as never, BACKGROUND_CONTEXT), undefined);

    const client = clientOf();

    // Upsert standing orders via protocol contract
    const order = await client.upsertStandingOrder({
      title: 'PR hygiene',
      scope: 'git',
      instructions: 'Keep commits focused and run tests before pushing.',
      boundaries: 'Never force-push main.',
    });
    assert.equal(order.enabled, true);

    const rendered = await standingSection.render({} as never, BACKGROUND_CONTEXT);
    assert.ok(typeof rendered === 'string' && rendered.includes('PR hygiene'));
    assert.ok(rendered.includes('Never force-push main.'));

    // Disable standing order -> section returns undefined again
    await client.upsertStandingOrder({
      id: order.id,
      title: order.title,
      instructions: order.instructions,
      enabled: false,
    });
    assert.equal(await standingSection.render({} as never, BACKGROUND_CONTEXT), undefined);
    assert.equal((await client.standingOrders({ includeDisabled: false })).orders.length, 0);
    assert.equal((await client.standingOrders({ includeDisabled: true })).orders.length, 1);

    // Create, run twice, update, inspect run history, and persist across restart
    const auto = await client.create({
      name: 'Ping check',
      description: 'Verifies ping output',
      mode: 'script_only',
      scheduleKind: 'interval',
      intervalMinutes: 30,
      scriptPath: 'ping.sh',
    });
    const run1 = await client.runNow({ id: auto.id });
    now += 1_000;
    const run2 = await client.runNow({ id: auto.id });
    assert.equal(run1.status, 'succeeded');
    assert.equal(run2.status, 'succeeded');

    const history = await client.runs({ automationId: auto.id, limit: 10 });
    assert.equal(history.runs.length, 2);
    assert.equal(history.runs[0]!.id, run2.id);
    assert.equal(history.runs[1]!.id, run1.id);

    const updated = await client.update({ id: auto.id, name: 'Ping check v2', enabled: false });
    assert.equal(updated.name, 'Ping check v2');
    assert.equal(updated.enabled, false);
    assert.equal(updated.nextRunAt, null);

    // Persistence across restart
    await host.close();
    host = await openRuntime({
      home,
      dataDirectory: join(root, 'data'),
      now: () => now,
      modules: [automationsModule({ pollIntervalMs: 0 })],
    });
    const clientAfterRestart = clientOf();
    assert.equal((await clientAfterRestart.list({})).automations[0]!.name, 'Ping check v2');
    assert.equal((await clientAfterRestart.runs({ automationId: auto.id })).runs.length, 2);
    assert.deepEqual(await clientAfterRestart.deleteStandingOrder({ id: order.id }), { deleted: true });
    assert.deepEqual(await clientAfterRestart.delete({ id: auto.id }), { deleted: true });
    assert.equal((await clientAfterRestart.list({})).automations.length, 0);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
