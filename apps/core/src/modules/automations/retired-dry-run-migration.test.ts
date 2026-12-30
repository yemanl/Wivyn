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
