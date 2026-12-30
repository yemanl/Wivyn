import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, until } from '../../testing/core.js';
import { SubagentDoc } from './index.js';
import { Admissions } from '../conversations/registry.js';
test('H1: one-time storage migration upgrades pre-M11 Admissions (explore/general) and background_tasks rows cleanly', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h1-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let duplicate = 0;
  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    duplicate++;
    response.end(streamed('Hello before upgrade.'));
  });
  t.after(() => server.close());

  // 1. Seed a Core store, then inject pre-M11 (9b1cad8c) Admissions report kinds (`explore`/`general`)
  //    and legacy `tasks.sqlite` `background_tasks` rows.
  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => {
        ctx1 = c;
        return { name: 'cap-h1-1' };
      }),
    ],
  });
  const convId = await core.root();
  const rootNative = (await ctx1.harness().root(BACKGROUND_CONTEXT)).id;

  const reqExplore = randomUUID();
  const reqGeneral = randomUUID();
  const oldTaskFinishedId = randomUUID();
  const oldTaskStoppedId = randomUUID();
  const oldReportReqId = randomUUID();

  const untypedId = randomUUID();
  const untypedRequest = randomUUID();
  const historical =
    '[Background task finished · ' +
    oldTaskFinishedId +
    ' · Old finished task]\nSource: background task report (not from the owner)\nKind: explore\n\nFound 3 files';
  await ctx1.use('conversations').admitInternalReport({
    conversationId: convId,
    requestId: oldReportReqId,
    message: historical,
    report: {
      taskId: oldTaskFinishedId,
      kind: 'explorer',
      status: 'finished',
      description: 'Old finished task',
    },
  });
  await settled(core, convId);
  const oldMessage =
    '[Background task finished · ' + untypedId + ' · Old finished task]\nKind: explore\n\nFound 3 files';
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: untypedRequest,
      mode: 'followUp',
      message: oldMessage,
    }),
  );
  await settled(core, convId);
  const fork = await core.conversations.fork({ conversationId: convId, requestId: untypedRequest });
  const forkNative = (await ctx1.use('conversations').resolve(fork.conversationId)).id;
  const before = duplicate;
  const forkHandle = await ctx1.use('conversations').resolve(fork.conversationId);
  await forkHandle.commit(async tx => {
    Object.assign(await tx.doc(SubagentDoc, forkNative), { role: 'explore' });
  }, BACKGROUND_CONTEXT);

  // Inject pre-M11 Admissions report kinds (`explore` and `general`).
  const convHandle = (await ctx1.harness().conversation(rootNative, BACKGROUND_CONTEXT))!;
  await convHandle.commit(async tx => {
    const doc = await tx.doc(Admissions, rootNative);
    doc.requests.find(item => item.requestId === oldReportReqId)!.report!.kind = 'explore' as never;
    doc.requests.push(
      {
        requestId: reqExplore,
        message: '[Background task finished] legacy explore report',
        origin: 'backgroundTask',
        report: {
          taskId: 'legacy-exp-1',
          status: 'finished',
          kind: 'explore' as never,
          description: 'Legacy explore',
        },
        inherited: { entry: 0, status: 'answered' },
      },
      {
        requestId: reqGeneral,
        message: '[Background task failed] legacy general report',
        origin: 'backgroundTask',
        report: {
          taskId: 'legacy-gen-1',
          status: 'failed',
          kind: 'general' as never,
          description: 'Legacy general',
        },
        inherited: { entry: 0, status: 'answered' },
      },
    );
  }, BACKGROUND_CONTEXT);
  await core.close();

  // Replace tasks.sqlite with a genuine 9b1cad8c `background_tasks` database!
  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  await rm(dbPath, { force: true });
  await rm(`${dbPath}-wal`, { force: true });
  await rm(`${dbPath}-shm`, { force: true });
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE background_tasks (
      id TEXT PRIMARY KEY,
      owner_conversation_id TEXT NOT NULL,
      parent_request_id TEXT,
      outreach_origin TEXT NOT NULL DEFAULT 'unknown',
      child_conversation_id TEXT,
      child_native_id INTEGER,
      child_request_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('explore', 'general')),
      description TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'finished', 'failed', 'stopped')),
      result_summary TEXT,
      error TEXT,
      report_request_id TEXT NOT NULL UNIQUE,
      reported_at INTEGER,
      cleanup_pending INTEGER NOT NULL DEFAULT 0 CHECK(cleanup_pending IN (0, 1)),
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER
    );
  `);
  legacyDb
    .prepare(
      `INSERT INTO background_tasks (
        id, owner_conversation_id, parent_request_id, outreach_origin,
        child_conversation_id, child_native_id, child_request_id,
        kind, description, prompt, status, result_summary, error,
        report_request_id, reported_at, cleanup_pending, created_at, started_at, ended_at
      ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'explore', 'Old finished task', 'Check files', 'finished', 'Found 3 files', NULL, ?, NULL, 0, 1000, 1010, 1020)`,
    )
    .run(oldTaskFinishedId, convId, randomUUID(), oldReportReqId);
  legacyDb
    .prepare(
      `INSERT INTO background_tasks (
        id, owner_conversation_id, parent_request_id, outreach_origin,
        child_conversation_id, child_native_id, child_request_id,
        kind, description, prompt, status, result_summary, error,
        report_request_id, reported_at, cleanup_pending, created_at, started_at, ended_at
      ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'general', 'Old stopped task', 'Edit files', 'stopped', NULL, NULL, ?, 2000, 1, 1500, 1510, 1520)`,
    )
    .run(oldTaskStoppedId, convId, randomUUID(), randomUUID());
  legacyDb
    .prepare(
      'INSERT INTO background_tasks SELECT ?, owner_conversation_id, NULL, outreach_origin, NULL, NULL, ?, kind, description, prompt, ' +
      'status, result_summary, error, ?, NULL, 0, created_at, started_at, ended_at FROM background_tasks WHERE id=?',
    )
    .run(untypedId, randomUUID(), untypedRequest, oldTaskFinishedId);
  legacyDb
    .prepare('UPDATE background_tasks SET child_native_id=? WHERE id=?')
    .run(forkNative, oldTaskFinishedId);
  legacyDb.close();

  // 2. Reopen Core on the upgraded codebase -> migration must run cleanly BEFORE recovery!
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => {
        ctx2 = c;
        return { name: 'cap-h1-2' };
      }),
    ],
  });
  t.after(() => core.close());

  // Conversation snapshot must succeed (no Zod LedgerSchema rejection!) and preserve migrated kinds.
  const snap = await core.conversations.snapshot({ conversationId: convId });
  assert.ok(snap.turns.some(turn => turn.requestId === reqExplore));
  assert.ok(snap.turns.some(turn => turn.requestId === reqGeneral));

  await ctx2.use('conversations').waitForPreResume();
  const migratedAdmissions = await ctx2.harness().snapshot(Admissions, rootNative, BACKGROUND_CONTEXT);
  const expRow = migratedAdmissions?.requests.find(r => r.requestId === reqExplore);
  const genRow = migratedAdmissions?.requests.find(r => r.requestId === reqGeneral);
  assert.equal(expRow?.report?.kind, 'explorer');
  assert.equal(genRow?.report?.kind, 'worker');

  // Migrated tasks must exist in `subagents`, `background_tasks` dropped, unreported report delivered, cleanup reconciled!
  await until(
    () => ctx2.use('task').getTask(convId, oldTaskFinishedId)?.reportedAt !== null,
    'migrated unreported task report was not delivered',
  );
  await until(
    () => ctx2.use('task').getTask(convId, oldTaskStoppedId)?.cleanupPending === false,
    'migrated cleanup_pending obligation was not reconciled',
  );

  const finishedRec = ctx2.use('task').getTask(convId, oldTaskFinishedId)!;
  assert.equal(finishedRec.retired, true);
  assert.equal(finishedRec.status, 'shutdown');
  assert.equal(finishedRec.reportRequestId, oldReportReqId);
  assert.equal(ctx2.use('task').taskIdForReport(convId, oldReportReqId), oldTaskFinishedId);

  const stoppedRec = ctx2.use('task').getTask(convId, oldTaskStoppedId)!;
  assert.equal(stoppedRec.retired, true);
  assert.equal(stoppedRec.status, 'shutdown');

  await until(() => Boolean(ctx2.use('task').getTask(convId, untypedId)?.reportedAt));
  assert.equal(duplicate, before);
  const migratedSubDoc = await ctx2.harness().snapshot(SubagentDoc, forkNative, BACKGROUND_CONTEXT);
  assert.equal(migratedSubDoc?.isSubagent, true);
  assert.equal(migratedSubDoc?.parentPlanning, true);
  assert.ok(migratedSubDoc && !('role' in migratedSubDoc));
  const checkDb = new DatabaseSync(dbPath);
  const oldTable = checkDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'background_tasks'")
    .get();
  checkDb.close();
  assert.equal(oldTable, undefined, 'legacy background_tasks table must be dropped after migration');
});

test('V1 (M11) subagents rows (shutdown, UUID-only, role/nickname, missing agent_path/tree_id) migrate cleanly on startup without crashing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-v1-to-v2-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let core = await openCore(root, { env: server.env() });
  const convId = await core.root();
  await core.close();

  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  await rm(dbPath, { force: true });
  await rm(`${dbPath}-wal`, { force: true });
  await rm(`${dbPath}-shm`, { force: true });

  const v1AgentActive = randomUUID();
  const v1AgentShutdown = randomUUID();
  const v1Db = new DatabaseSync(dbPath);
  v1Db.exec(`
    CREATE TABLE subagents (
      id TEXT PRIMARY KEY,
      owner_conversation_id TEXT NOT NULL,
      parent_request_id TEXT,
      outreach_origin TEXT NOT NULL DEFAULT 'unknown',
      child_conversation_id TEXT,
      child_native_id INTEGER,
      child_request_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('default', 'explorer', 'worker')),
      nickname TEXT,
      description TEXT NOT NULL,
      prompt TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'apply',
      model_id TEXT,
      thinking_level TEXT,
      workspace_project_cwd TEXT,
      workspace_branch TEXT,
      workspace_handle TEXT,
      workspace_mount_path TEXT,
      workspace_home_dir TEXT,
      status TEXT NOT NULL,
      last_idle_status TEXT,
      last_agent_message TEXT,
      result_summary TEXT,
      error TEXT,
      workspace_report_json TEXT,
      turn_count INTEGER NOT NULL DEFAULT 1,
      report_request_id TEXT NOT NULL UNIQUE,
      reported_at INTEGER,
      cleanup_pending INTEGER NOT NULL DEFAULT 0,
      redirect_submission_id TEXT,
      initialized INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER
    );
    CREATE TABLE subagent_report_outbox (
      report_request_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      owner_conversation_id TEXT NOT NULL,
      turn_number INTEGER NOT NULL,
      status TEXT NOT NULL,
      role TEXT NOT NULL,
      description TEXT NOT NULL,
      rendered_message TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      reported_at INTEGER,
      note TEXT
    );
  `);
  v1Db
    .prepare(
      `INSERT INTO subagents (
        id, owner_conversation_id, parent_request_id, outreach_origin,
        child_conversation_id, child_native_id, child_request_id,
        role, nickname, description, prompt, mode, model_id, thinking_level,
        status, last_idle_status, last_agent_message, result_summary,
        turn_count, report_request_id, reported_at, cleanup_pending, initialized,
        created_at, started_at, ended_at
      ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'explorer', 'Atlas', 'V1 running', 'Investigate', 'apply', NULL, NULL, 'completed', 'completed', 'V1 done', 'V1 done', 1, ?, 1200, 0, 1, 1000, 1050, 1100)`,
    )
    .run(v1AgentActive, convId, randomUUID(), randomUUID());
  v1Db
    .prepare(
      `INSERT INTO subagents (
        id, owner_conversation_id, parent_request_id, outreach_origin,
        child_conversation_id, child_native_id, child_request_id,
        role, nickname, description, prompt, mode, model_id, thinking_level,
        status, last_idle_status, last_agent_message, result_summary,
        turn_count, report_request_id, reported_at, cleanup_pending, initialized,
        created_at, started_at, ended_at
      ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'worker', 'Bolt', 'V1 shutdown', 'Edit', 'dry_run', NULL, 'high', 'shutdown', 'interrupted', NULL, NULL, 2, ?, 1500, 0, 1, 1200, 1250, 1300)`,
    )
    .run(v1AgentShutdown, convId, randomUUID(), randomUUID());
  v1Db
    .prepare(
      `INSERT INTO subagent_report_outbox (
        report_request_id, agent_id, owner_conversation_id, turn_number,
        status, role, description, rendered_message, created_at, reported_at, note
      ) VALUES (?, ?, ?, 1, 'completed', 'explorer', 'V1 running', 'V1 done', 1100, NULL, NULL)`,
    )
    .run(randomUUID(), v1AgentActive, convId);
  v1Db.close();

  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-v1-v2' }; })],
  });
  t.after(() => core.close());

  const rec1 = ctx2.use('task').getTask(convId, v1AgentActive);
  const rec2 = ctx2.use('task').getTask(convId, v1AgentShutdown);
  assert.ok(rec1 && rec2, 'migrated V1 rows remain queryable by id');
  assert.equal(rec1.retired, true);
  assert.equal(rec1.status, 'shutdown');
  assert.equal(rec1.treeId, convId);
  assert.equal(rec1.agentPath, `/legacy/${v1AgentActive}`);
  assert.equal(rec1.workspaceMode, 'shared');
  assert.equal(rec2.retired, true);
  assert.equal(rec2.status, 'shutdown');
  assert.equal(rec2.workspaceMode, 'dry_run');
  // Retired legacy rows do not appear as active/open V2 agents or consume concurrency slots.
  assert.equal(ctx2.use('task').listTasks(convId).length, 0);
  assert.equal(ctx2.use('task').listOpenTasks(convId).total, 0);
});

test('M7: V1 running child WITHOUT workspace lease is marked cleanup_pending and aborted pre-resume before Pi scheduling restarts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-m7-v1-inflight-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let childPromptCount = 0;
  let childEntered!: () => void;
  const childReady = new Promise<void>(r => { childEntered = r; });

  const server = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const rawUser = [...body.messages].reverse().find(m => m.role === 'user')?.content;
    const lastUser = typeof rawUser === 'string' ? rawUser : JSON.stringify(rawUser ?? '');
    if (lastUser.includes('V1_OWNERLESS_INFLIGHT')) {
      childPromptCount++;
      childEntered();
      response.write(chunk({ role: 'assistant', content: 'running v1 child...' }, null));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-m7-1' }; })],
  });
  const convId = await core.root();

  // Create a real in-flight ownerless Pi child conversation (NO LayerFS workspace lease).
  const v1AgentId = randomUUID();
  const v1ChildReqId = randomUUID();
  let childConvId = '';
  const parentHandle = await ctx1.use('conversations').resolve(convId);
  const parentAgent = await parentHandle.agent(BACKGROUND_CONTEXT);
  const childHandle = await ctx1.harness().createConversation(
    {
      ownership: { kind: 'ownerless' },
      agent: {
        ...(parentAgent.model ? { model: parentAgent.model } : {}),
        thinkingLevel: 'off',
      },
      init: async (tx, native) => {
        const subDoc = await tx.doc(SubagentDoc, native);
        Object.assign(subDoc, { role: 'explorer' });
        subDoc.parentConversationId = convId;
        childConvId = await ctx1.use('conversations').child(tx, native, {
          parent: convId,
          title: 'V1 in-flight explorer',
          requestId: v1ChildReqId,
          message: 'V1_OWNERLESS_INFLIGHT',
          backgroundTaskId: v1AgentId,
        });
      },
    },
    BACKGROUND_CONTEXT,
  );
  await childHandle.submit({ type: 'input', content: 'V1_OWNERLESS_INFLIGHT', requestId: v1ChildReqId }, BACKGROUND_CONTEXT);
  await childReady;
  const childNativeId = childHandle.id as number;
  await core.close();

  // Replace tasks.sqlite with a V1 schema containing this active `running` row WITHOUT any workspace lease.
  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  await rm(dbPath, { force: true });
  const v1Db = new DatabaseSync(dbPath);
  v1Db.exec(`
    CREATE TABLE subagents (
      id TEXT PRIMARY KEY,
      owner_conversation_id TEXT NOT NULL,
      parent_request_id TEXT,
      outreach_origin TEXT NOT NULL DEFAULT 'unknown',
      child_conversation_id TEXT,
      child_native_id INTEGER,
      child_request_id TEXT NOT NULL,
      role TEXT NOT NULL,
      nickname TEXT NOT NULL,
      description TEXT NOT NULL,
      prompt TEXT NOT NULL,
      mode TEXT NOT NULL,
      model_id TEXT,
      thinking_level TEXT,
      workspace_project_cwd TEXT,
      workspace_branch TEXT,
      workspace_handle TEXT,
      workspace_mount_path TEXT,
      workspace_home_dir TEXT,
      status TEXT NOT NULL,
      last_idle_status TEXT,
      last_agent_message TEXT,
      result_summary TEXT,
      error TEXT,
      workspace_report_json TEXT,
      turn_count INTEGER NOT NULL DEFAULT 1,
      report_request_id TEXT NOT NULL UNIQUE,
      reported_at INTEGER,
      cleanup_pending INTEGER NOT NULL DEFAULT 0,
      redirect_submission_id TEXT,
      initialized INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER
    );
  `);
  v1Db
    .prepare(
      `INSERT INTO subagents (
        id, owner_conversation_id, parent_request_id, outreach_origin,
        child_conversation_id, child_native_id, child_request_id,
        role, nickname, description, prompt, mode,
        status, turn_count, report_request_id, cleanup_pending, initialized,
        created_at, started_at
      ) VALUES (?, ?, NULL, 'owner', ?, ?, ?, 'explorer', 'Scout', 'V1 active', 'V1_OWNERLESS_INFLIGHT', 'apply', 'running', 1, ?, 0, 1, 1000, 1010)`,
    )
    .run(v1AgentId, convId, childConvId, childNativeId, v1ChildReqId, randomUUID());
  v1Db.close();

  const callsBeforeReopen = childPromptCount;
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-m7-2' }; })],
  });
  t.after(() => core.close());

  await ctx2.use('conversations').recovered();
  await new Promise(r => setTimeout(r, 200));

  assert.equal(childPromptCount, callsBeforeReopen, 'M7: retired V1 in-flight child must be aborted pre-resume and NEVER resume unsupervised');
  const sub = await ctx2.use('conversations').submission(childConvId, v1ChildReqId);
  const st = await sub?.status(BACKGROUND_CONTEXT);
  assert.equal(st?.status, 'unanswered', 'M7: V1 child submission must be aborted before scheduling resumes');
  const migratedRow = ctx2.use('task').getTask(convId, v1AgentId);
  assert.equal(migratedRow?.retired, true);
  assert.equal(migratedRow?.cleanupPending, false);
});
