import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, until } from '../../testing/core.js';
import { Admissions } from '../conversations/registry.js';

test('Chunk 1 (2.4): migrating retired code_dry_run routines drops definitions/runs/deferred state, aborts queued/running/unsubmitted retired requests, preserves owner input and healthy routines across two reopens', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-dryrun-mig-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const seenLastUserMessages: string[] = [];
  const server = await gateway((body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }> };
    const lastUser = [...(req.messages ?? [])].reverse().find(m => m.role === 'user');
    const lastText = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
    seenLastUserMessages.push(lastText);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastText.includes('OWNER_SAFE_INPUT')) {
      response.end(streamed('OWNER_INPUT_ANSWERED'));
      return;
    }
    if (lastText.includes('HEALTHY_AGENT_ROUTINE')) {
      response.end(streamed('HEALTHY_ROUTINE_ANSWERED'));
      return;
    }
    if (lastText.includes('EDITED_NOW_AGENT_NEW_RUN')) {
      response.end(streamed('EDITED_NEW_RUN_OK'));
      return;
    }
    response.end(streamed('UNEXPECTED_PROMPT_ANSWERED'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  // Open without model env so Pi stays unresumed and queued submissions wait until migration reopens.
  let core = await openCore(root, {
    env: {},
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-auto-mig-1' }; })],
  });
  const targetConvId = await core.root();

  // Enqueue while harness is unresumed:
  // 1) A queued Pi submission for a retired `code_dry_run` running run
  // 2) A queued Pi submission for a previously-edited routine's old `code_dry_run` run
  // 3) An unrelated owner submission in the SAME conversation (must be preserved!)
  // 4) An unsubmitted `Admissions` ledger entry for a retired `code_dry_run` routine (must be pruned before resubmission!)
  const retiredQueuedReqId = randomUUID();
  const retiredUnsubmittedReqId = randomUUID();
  const editedOldDryRunReqId = randomUUID();
  const ownerReqId = randomUUID();

  const convHandle = await ctx1.use('conversations').resolve(targetConvId);

  await convHandle.submit(
    { type: 'input', content: 'RETIRED_QUEUED_DRY_RUN_PROMPT', requestId: retiredQueuedReqId },
    BACKGROUND_CONTEXT,
  );
  await convHandle.submit(
    { type: 'input', content: 'EDITED_OLD_DRY_RUN_RUN_PROMPT', requestId: editedOldDryRunReqId },
    BACKGROUND_CONTEXT,
  );
  // Queue an unrelated owner admission directly in Admissions (resumes and executes when model becomes ready).
  const admittedAt = Date.now();
  await convHandle.commit(async tx => {
    const doc = await tx.doc(Admissions, convHandle.id);
    doc.requests.push({
      requestId: ownerReqId,
      message: 'OWNER_SAFE_INPUT',
      admittedAt,
    });
  }, BACKGROUND_CONTEXT);

  // Inject an unsubmitted retired routine entry directly into `Admissions` (simulating crash between admission & Pi submit).
  await convHandle.commit(async tx => {
    const doc = await tx.doc(Admissions, convHandle.id);
    doc.requests.push({
      requestId: retiredUnsubmittedReqId,
      message: 'RETIRED_UNSUBMITTED_ADMISSION_PROMPT',
      admittedAt,
      origin: 'routine',
      routine: {
        automationId: 'auto-dry-enabled',
        runId: 'run-dry-unsubmitted',
        name: 'Enabled Dry Run',
      },
    });
  }, BACKGROUND_CONTEXT);

  await core.close();

  // Replace automations.sqlite with pre-Chunk-1 schema containing all variants:
  // - enabled code_dry_run (due + queued running run + unsubmitted admission run)
  // - disabled code_dry_run
  // - event-triggered code_dry_run with deferred event + unreferenced payload
  // - previously edited definition (now mode='agent', but has running run with automation_runs.mode='code_dry_run')
  // - healthy unaffected agent routine (due) sharing nothing with dropped payloads
  const autoDbDir = join(root, 'data', 'modules', 'automations');
  await mkdir(autoDbDir, { recursive: true });
  const autoDbPath = join(autoDbDir, 'automations.sqlite');
  await rm(autoDbPath, { force: true });
  await rm(`${autoDbPath}-wal`, { force: true });
  await rm(`${autoDbPath}-shm`, { force: true });

  const ts = Date.now() - 60_000;
  const db = new DatabaseSync(autoDbPath);
  db.exec(`
    CREATE TABLE automations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL CHECK(mode IN ('script_only', 'agent', 'code_dry_run')),
      schedule_kind TEXT NOT NULL CHECK(schedule_kind IN ('cron', 'interval', 'once')),
      cron_expr TEXT,
      interval_minutes INTEGER,
      run_at INTEGER,
      script_path TEXT,
      prompt TEXT,
      cwd TEXT,
      conversation_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
      idle_only INTEGER NOT NULL DEFAULT 0,
      active_hours_start_minute INTEGER,
      active_hours_end_minute INTEGER,
      last_run_at INTEGER,
      next_run_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      trigger_kind TEXT NOT NULL DEFAULT 'schedule',
      trigger_json TEXT,
      expires_at INTEGER,
      max_runs INTEGER,
      until_json TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      disabled_at INTEGER,
      disabled_reason TEXT,
      config_rev INTEGER NOT NULL DEFAULT 0,
      lifecycle_gen INTEGER NOT NULL DEFAULT 1,
      delivery TEXT NOT NULL DEFAULT 'immediate',
      delivery_channel TEXT NOT NULL DEFAULT 'default',
      delivery_target TEXT,
      topic TEXT,
      urgency TEXT NOT NULL DEFAULT 'normal'
    );
    CREATE TABLE automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('running', 'succeeded', 'silent', 'failed', 'skipped')),
      reason TEXT,
      summary TEXT,
      stdout TEXT,
      conversation_id TEXT,
      staged_branch TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      error TEXT,
      trigger_kind TEXT,
      event_source TEXT,
      event_type TEXT,
      event_id TEXT,
      request_id TEXT,
      silent_reason TEXT,
      mode TEXT
    );
    CREATE TABLE automation_event_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      automation_id TEXT NOT NULL,
      source TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_id TEXT NOT NULL,
      subject TEXT,
      decision TEXT NOT NULL,
      reason TEXT,
      run_id TEXT,
      decided_at INTEGER NOT NULL
    );
    CREATE TABLE automation_deferred_payloads (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_id TEXT NOT NULL,
      subject TEXT,
      occurred_at INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      metadata_json TEXT,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE automation_deferred_events (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      lifecycle_gen INTEGER NOT NULL DEFAULT 1,
      config_rev INTEGER NOT NULL DEFAULT 0,
      payload_id TEXT NOT NULL REFERENCES automation_deferred_payloads(id),
      source TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      enqueued_at INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0
    );
  `);

  const insertAuto = db.prepare(`
    INSERT INTO automations (
      id, name, description, mode, schedule_kind, interval_minutes, prompt, conversation_id,
      enabled, respect_quiet_hours, idle_only, next_run_at, created_at, updated_at, trigger_kind
    ) VALUES (?, ?, '', ?, 'interval', 60, ?, ?, ?, 0, 0, ?, ?, ?, ?)
  `);
  insertAuto.run('auto-dry-enabled', 'Enabled Dry Run', 'code_dry_run', 'SHOULD_NEVER_RUN_ENABLED', targetConvId, 1, ts, ts, ts, 'schedule');
  insertAuto.run('auto-dry-disabled', 'Disabled Dry Run', 'code_dry_run', 'SHOULD_NEVER_RUN_DISABLED', targetConvId, 0, null, ts, ts, 'schedule');
  insertAuto.run('auto-dry-event', 'Event Dry Run', 'code_dry_run', 'SHOULD_NEVER_RUN_EVENT', targetConvId, 1, null, ts, ts, 'event');
  insertAuto.run('auto-edited', 'Edited Formerly Dry Run', 'agent', 'EDITED_NOW_AGENT_NEW_RUN', targetConvId, 1, ts + 3_600_000, ts, ts, 'schedule');
  insertAuto.run('auto-healthy', 'Healthy Agent Routine', 'agent', 'HEALTHY_AGENT_ROUTINE', targetConvId, 1, ts, ts, ts, 'schedule');

  db.prepare(`
    INSERT INTO automation_runs (id, automation_id, status, conversation_id, staged_branch, started_at, request_id, mode)
    VALUES ('run-dry-queued', 'auto-dry-enabled', 'running', ?, 'branch-old', ?, ?, 'code_dry_run'),
           ('run-dry-unsubmitted', 'auto-dry-enabled', 'running', ?, NULL, ?, ?, 'code_dry_run'),
           ('run-edited-old-dry', 'auto-edited', 'running', ?, 'branch-edited', ?, ?, 'code_dry_run')
  `).run(
    targetConvId, ts, retiredQueuedReqId,
    targetConvId, ts, retiredUnsubmittedReqId,
    targetConvId, ts, editedOldDryRunReqId,
  );

  db.prepare(`
    INSERT INTO automation_deferred_payloads (id, source, event_type, event_id, occurred_at, payload_json, size_bytes, created_at)
    VALUES ('payload-orphan-dry', 'webhook', 'push', 'evt-dry-1', ?, '{}', 2, ?)
  `).run(ts, ts);
  db.prepare(`
    INSERT INTO automation_deferred_events (id, automation_id, payload_id, source, event_type, event_id, reason, enqueued_at, next_attempt_at)
    VALUES ('def-dry-1', 'auto-dry-event', 'payload-orphan-dry', 'webhook', 'push', 'evt-dry-1', 'busy', ?, ?)
  `).run(ts, ts);
  db.close();

  // First reopen: migration drops retired definitions/runs/deferred payloads, withdraws queued retired
  // Pi submissions, prunes unsubmitted retired admission, preserves owner input, and runs healthy routine.
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-auto-mig-2' }; })],
  });
  await ctx2.use('conversations').recovered();

  await until(async () => {
    const snap = await settled(core, targetConvId);
    const ownerTurn = snap.turns.find(turn => turn.requestId === ownerReqId);
    const healthyRuns = (await core.automations.runs({ automationId: 'auto-healthy' })).runs;
    return ownerTurn?.status === 'answered' && healthyRuns.some(r => r.status === 'succeeded');
  }, 'owner input or healthy routine did not complete after migration');

  // Also trigger a fresh run on the previously-edited (now `agent`) routine to prove it works normally.
  const editedRun = await core.automations.runNow({ id: 'auto-edited' });
  assert.equal(editedRun.status, 'succeeded');

  // Wait until automation_retired_cleanup drains cleanly.
  await until(() => {
    const ro = new DatabaseSync(autoDbPath);
    try {
      const count = (ro.prepare('SELECT COUNT(*) AS c FROM automation_retired_cleanup').get() as { c: number }).c;
      return count === 0;
    } finally {
      ro.close();
    }
  }, 'automation_retired_cleanup obligations did not clear after settlement');

  // Verify ZERO retired prompts ever executed AND their Pi submissions settled as unanswered!
  for (const reqId of [retiredQueuedReqId, editedOldDryRunReqId]) {
    const sub = await ctx2.use('conversations').submission(targetConvId, reqId);
    const st = await sub?.status(BACKGROUND_CONTEXT);
    assert.equal(st?.status, 'unanswered', `retired submission ${reqId} must settle unanswered`);
  }
  assert.equal(
    await ctx2.use('conversations').submission(targetConvId, retiredUnsubmittedReqId),
    undefined,
    'unsubmitted retired admission must be pruned before submission',
  );
  const allLastUsers = seenLastUserMessages.join('\n');
  for (const forbidden of [
    'RETIRED_QUEUED_DRY_RUN_PROMPT',
    'RETIRED_UNSUBMITTED_ADMISSION_PROMPT',
    'EDITED_OLD_DRY_RUN_RUN_PROMPT',
    'SHOULD_NEVER_RUN_ENABLED',
    'SHOULD_NEVER_RUN_DISABLED',
    'SHOULD_NEVER_RUN_EVENT',
  ]) {
    assert.equal(allLastUsers.includes(forbidden), false, `retired prompt must NEVER execute: ${forbidden}`);
  }

  // Verify definitions, schema CHECK, dropped columns, and unreferenced payload cleanup.
  const remainingIds = (await core.automations.list({ includeDisabled: true })).automations.map(a => a.id).sort();
  assert.deepEqual(remainingIds, ['auto-edited', 'auto-healthy']);

  const inspectDb = new DatabaseSync(autoDbPath);
  const runCols = (inspectDb.prepare('PRAGMA table_info(automation_runs)').all() as Array<{ name: string }>).map(c => c.name);
  assert.equal(runCols.includes('staged_branch'), false);
  assert.equal(runCols.includes('mode'), false);
  const payloadsLeft = (inspectDb.prepare('SELECT COUNT(*) AS c FROM automation_deferred_payloads').get() as { c: number }).c;
  assert.equal(payloadsLeft, 0, 'unreferenced deferred payload must be cleaned up');
  assert.throws(() => {
    inspectDb.exec(
      `INSERT INTO automations (id, name, mode, schedule_kind, created_at, updated_at)
       VALUES ('bad-mode', 'Bad', 'code_dry_run', 'interval', 1, 1)`,
    );
  }, /CHECK constraint failed/i);
  inspectDb.close();

  // Simulate restart between migration phases: seed a residual cleanup row pointing to a settled request
  // and reopen a second time to verify idempotency and post-resume clearing.
  const phaseDb = new DatabaseSync(autoDbPath);
  phaseDb
    .prepare(
      `INSERT INTO automation_retired_cleanup (run_id, automation_id, conversation_id, request_id, created_at)
       VALUES ('run-residual', 'auto-dry-enabled', ?, ?, ?)`,
    )
    .run(targetConvId, retiredQueuedReqId, Date.now());
  phaseDb.close();

  await core.close();

  let ctx3!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx3 = c; return { name: 'cap-auto-mig-3' }; })],
  });
  t.after(() => core.close());
  await ctx3.use('conversations').recovered();

  await until(() => {
    const ro = new DatabaseSync(autoDbPath);
    try {
      const count = (ro.prepare('SELECT COUNT(*) AS c FROM automation_retired_cleanup').get() as { c: number }).c;
      return count === 0;
    } finally {
      ro.close();
    }
  }, 'residual cleanup obligation did not clear on second reopen');

  assert.equal(
    (await core.automations.list({ includeDisabled: true })).automations.map(a => a.id).sort().join(','),
    'auto-edited,auto-healthy',
  );
});

test('Astra H1: deleted code_dry_run routine with outstanding queued and placed Pi submissions is discovered and cancelled across restart and second restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-deleted-dryrun-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const seenRequests: string[] = [];
  let releasePlacedModel!: () => void;
  const placedModelStarted = new Promise<void>(resolve => {
    releasePlacedModel = resolve;
  });
  let firstBoot = true;
  let blockPlacedResolve!: () => void;
  const blockPlaced = new Promise<void>(resolve => {
    blockPlacedResolve = resolve;
  });

  const server = await gateway(async (body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }> };
    const lastUser = [...(req.messages ?? [])].reverse().find(m => m.role === 'user');
    const lastText =
      typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
    seenRequests.push(lastText);

    if (firstBoot && lastText.includes('DELETED_PLACED_DRY_RUN')) {
      releasePlacedModel();
      // Hold open until core.close() cuts off the in-flight generation before it answers.
      await Promise.race([
        blockPlaced,
        new Promise<void>(resolve => {
          response.on('close', resolve);
        }),
      ]);
      if (!response.writableEnded) {
        response.end();
      }
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastText.includes('OWNER_SURVIVES_H1')) {
      response.end(streamed('OWNER_SURVIVES_H1_OK'));
      return;
    }
    response.end(streamed('UNEXPECTED_DELETED_DRY_RUN_EXECUTED'));
  });
  t.after(() => {
    blockPlacedResolve();
    server.close();
  });

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h1-1' }; })],
  });
  await ctx1.use('conversations').recovered();
  const convId = await core.root();
  const conv2 = await ctx1.use('conversations').create({ conversationId: randomUUID() });

  // 1) Admitted & actively running (placed) retired dry-run routine on convId.
  const placedReqId = randomUUID();
  await ctx1.use('conversations').admitRoutineTrigger({
    conversationId: convId,
    requestId: placedReqId,
    message: 'DELETED_PLACED_DRY_RUN\n\n[Automation mode: code_dry_run]\nUse dry_run subagent.',
    routine: {
      automationId: 'auto-deleted-placed',
      runId: 'run-deleted-placed',
      name: 'Deleted Running Dry Run',
    },
  });
  await placedModelStarted;

  // 2) Queued retired dry-run routine on the same conversation behind the running turn.
  const queuedReqId = randomUUID();
  await ctx1.use('conversations').admitRoutineTrigger({
    conversationId: convId,
    requestId: queuedReqId,
    message: 'DELETED_QUEUED_DRY_RUN\n\n[Automation mode: code_dry_run]\nUse dry_run subagent.',
    routine: {
      automationId: 'auto-deleted-queued',
      runId: 'run-deleted-queued',
      name: 'Deleted Queued Dry Run',
    },
    mode: 'followUp',
  });

  // 3) Unsubmitted retired dry-run admission in conv2's Admissions ledger (no DB rows anywhere).
  const unsubmittedReqId = randomUUID();
  const conv2Handle = await ctx1.use('conversations').resolve(conv2.conversationId);
  await conv2Handle.commit(async tx => {
    const doc = await tx.doc(Admissions, conv2Handle.id);
    doc.requests.push({
      requestId: unsubmittedReqId,
      message: 'DELETED_UNSUBMITTED_DRY_RUN\n\n[Automation mode: code_dry_run]',
      admittedAt: Date.now(),
      origin: 'routine',
      routine: {
        automationId: 'auto-deleted-unsubmitted',
        runId: 'run-deleted-unsubmitted',
        name: 'Deleted Unsubmitted Dry Run',
      },
    });
  }, BACKGROUND_CONTEXT);

  // Stop Core while placed run is still mid-flight and automation DB has ZERO rows for any of these.
  // (Simulates routine deletion cascading automation_runs before crash/restart.)
  const closePromise = core.close();
  blockPlacedResolve();
  await closePromise;

  firstBoot = false;
  seenRequests.length = 0;

  // Restart #1: upgraded Core has zero automation/run rows, yet MUST discover and cancel all three
  // before Pi resumes so none execute on the shared workspace.
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h1-2' }; })],
  });
  await ctx2.use('conversations').recovered();

  const autoDbPath = join(root, 'data', 'modules', 'automations', 'automations.sqlite');
  await until(async () => {
    const placedSub = await ctx2.use('conversations').submission(convId, placedReqId);
    const queuedSub = await ctx2.use('conversations').submission(convId, queuedReqId);
    const p = await placedSub?.status(BACKGROUND_CONTEXT);
    const q = await queuedSub?.status(BACKGROUND_CONTEXT);
    const ro = new DatabaseSync(autoDbPath);
    try {
      const remaining = (ro.prepare('SELECT COUNT(*) AS c FROM automation_retired_cleanup').get() as { c: number }).c;
      return p?.status === 'unanswered' && q?.status === 'unanswered' && remaining === 0;
    } finally {
      ro.close();
    }
  }, 'deleted retired dry-run submissions did not settle unanswered and clear cleanup table on restart 1');

  assert.equal(
    await ctx2.use('conversations').submission(conv2.conversationId, unsubmittedReqId),
    undefined,
    'deleted unsubmitted dry-run admission must be pruned before submission',
  );
  assert.equal(
    seenRequests.some(
      text =>
        text.includes('DELETED_PLACED_DRY_RUN') ||
        text.includes('DELETED_QUEUED_DRY_RUN') ||
        text.includes('DELETED_UNSUBMITTED_DRY_RUN'),
    ),
    false,
    'deleted dry-run routines must never execute after restart',
  );

  // Confirm owner input works normally on the same conversation after cleanup.
  const ownerReqId = randomUUID();
  await core.conversations.submit({
    schemaVersion: 1,
    conversationId: convId,
    requestId: ownerReqId,
    message: 'OWNER_SURVIVES_H1',
  });
  await until(async () => {
    const snap = await settled(core, convId);
    return snap.turns.some(turn => turn.requestId === ownerReqId && turn.status === 'answered');
  }, 'owner turn did not succeed after deleted dry-run cleanup');

  // Restart #2: verify idempotency across a second restart with zero re-execution or lingering rows.
  await core.close();
  seenRequests.length = 0;

  let ctx3!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx3 = c; return { name: 'cap-h1-3' }; })],
  });
  t.after(() => core.close());
  await ctx3.use('conversations').recovered();

  const ro2 = new DatabaseSync(autoDbPath);
  try {
    const remaining = (ro2.prepare('SELECT COUNT(*) AS c FROM automation_retired_cleanup').get() as { c: number }).c;
    assert.equal(remaining, 0);
  } finally {
    ro2.close();
  }
  assert.equal(seenRequests.length, 0, 'second restart must not re-run any cancelled dry-run submission');
});

test('Astra M2: retired routine cleanup scopes cancellation by conversation and routine provenance, preserving same-requestId owner submissions in another conversation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-m2-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let firstBoot = true;
  let releaseHoldA!: () => void;
  let releaseHoldB!: () => void;
  const holdAStarted = new Promise<void>(resolve => {
    releaseHoldA = resolve;
  });
  const holdBStarted = new Promise<void>(resolve => {
    releaseHoldB = resolve;
  });
  let unblockHold!: () => void;
  const holdBlock = new Promise<void>(resolve => {
    unblockHold = resolve;
  });

  const seenLastUsers: string[] = [];
  const server = await gateway(async (body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }> };
    const lastUser = [...(req.messages ?? [])].reverse().find(m => m.role === 'user');
    const lastText =
      typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
    seenLastUsers.push(lastText);

    if (firstBoot && (lastText.includes('HOLD_CONVA') || lastText.includes('HOLD_CONVB'))) {
      if (lastText.includes('HOLD_CONVA')) releaseHoldA();
      if (lastText.includes('HOLD_CONVB')) releaseHoldB();
      await Promise.race([
        holdBlock,
        new Promise<void>(resolve => {
          response.on('close', resolve);
        }),
      ]);
      if (!response.writableEnded) response.end();
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastText.includes('HOLD_CONVA') || lastText.includes('HOLD_CONVB')) {
      response.end(streamed('HOLD_DONE'));
      return;
    }
    if (lastText.includes('OWNER_SHARED_REQID_CONVB')) {
      response.end(streamed('OWNER_CONVB_OK'));
      return;
    }
    if (lastText.includes('OWNER_NULLCONV_REQID_CONVB')) {
      response.end(streamed('OWNER_NULLCONV_CONVB_OK'));
      return;
    }
    response.end(streamed('RETIRED_SHOULD_NOT_RUN'));
  });
  t.after(() => {
    unblockHold();
    server.close();
  });

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-m2-1' }; })],
  });
  await ctx1.use('conversations').recovered();
  const convA = await core.root();
  const convB = (await ctx1.use('conversations').create({ conversationId: randomUUID() })).conversationId;

  // Hold both conversations in-flight so subsequent submissions remain genuinely queued in Pi Durable.
  await core.conversations.submit({
    schemaVersion: 1,
    conversationId: convA,
    requestId: randomUUID(),
    message: 'HOLD_CONVA',
  });
  await core.conversations.submit({
    schemaVersion: 1,
    conversationId: convB,
    requestId: randomUUID(),
    message: 'HOLD_CONVB',
  });
  await Promise.all([holdAStarted, holdBStarted]);

  const sharedReqId = randomUUID();
  const nullConvSharedReqId = randomUUID();

  // Case 1: Retired cleanup row WITH conversationId = convA; convB has an owner submission with the SAME requestId.
  await ctx1.use('conversations').admitRoutineTrigger({
    conversationId: convA,
    requestId: sharedReqId,
    message: 'RETIRED_CONVA_PROMPT',
    routine: { automationId: 'auto-m2-1', runId: 'run-m2-scoped', name: 'M2 Scoped' },
    mode: 'followUp',
  });
  await core.conversations.submit({
    schemaVersion: 1,
    conversationId: convB,
    requestId: sharedReqId,
    message: 'OWNER_SHARED_REQID_CONVB',
    mode: 'followUp',
  });

  // Case 2: Retired cleanup row WITHOUT conversationId (NULL); convA has the routine submission,
  // while convB has an unrelated owner submission with the SAME requestId.
  await ctx1.use('conversations').admitRoutineTrigger({
    conversationId: convA,
    requestId: nullConvSharedReqId,
    message: 'RETIRED_NULLCONV_CONVA_PROMPT',
    routine: { automationId: 'auto-m2-2', runId: 'run-m2-nullconv', name: 'M2 Null Conv' },
    mode: 'followUp',
  });
  await core.conversations.submit({
    schemaVersion: 1,
    conversationId: convB,
    requestId: nullConvSharedReqId,
    message: 'OWNER_NULLCONV_REQID_CONVB',
    mode: 'followUp',
  });

  const closePromise = core.close();
  unblockHold();
  await closePromise;

  firstBoot = false;
  seenLastUsers.length = 0;

  const autoDbPath = join(root, 'data', 'modules', 'automations', 'automations.sqlite');
  const db = new DatabaseSync(autoDbPath);
  const now = Date.now();
  db.prepare(
    `INSERT INTO automation_retired_cleanup (run_id, automation_id, conversation_id, request_id, created_at)
     VALUES ('run-m2-scoped', 'auto-m2-1', ?, ?, ?),
            ('run-m2-nullconv', 'auto-m2-2', NULL, ?, ?)`,
  ).run(convA, sharedReqId, now, nullConvSharedReqId, now);
  db.close();

  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-m2-2' }; })],
  });
  t.after(() => core.close());
  await ctx2.use('conversations').recovered();

  await until(async () => {
    const snapB = await settled(core, convB);
    const t1 = snapB.turns.find(turn => turn.requestId === sharedReqId);
    const t2 = snapB.turns.find(turn => turn.requestId === nullConvSharedReqId);
    return t1?.status === 'answered' && t2?.status === 'answered';
  }, 'unrelated owner submissions in convB with matching requestIds must complete cleanly');

  const subA1 = await ctx2.use('conversations').submission(convA, sharedReqId);
  const subA2 = await ctx2.use('conversations').submission(convA, nullConvSharedReqId);
  const stA1 = await subA1?.status(BACKGROUND_CONTEXT);
  const stA2 = await subA2?.status(BACKGROUND_CONTEXT);
  assert.equal(stA1?.status, 'unanswered');
  assert.equal(stA1?.reason, 'aborted');
  assert.equal(stA2?.status, 'unanswered');
  assert.equal(stA2?.reason, 'aborted');
  assert.equal(
    seenLastUsers.some(
      text => text.includes('RETIRED_CONVA_PROMPT') || text.includes('RETIRED_NULLCONV_CONVA_PROMPT'),
    ),
    false,
  );
});
