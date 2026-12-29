import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, until } from '../../testing/core.js';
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
    (await tx.doc(SubagentDoc, forkNative)).role = 'explore' as never;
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
  assert.equal(finishedRec.role, 'explorer');
  assert.equal(finishedRec.status, 'completed');
  assert.equal(finishedRec.reportRequestId, oldReportReqId);
  assert.equal(ctx2.use('task').taskIdForReport(convId, oldReportReqId), oldTaskFinishedId);

  const stoppedRec = ctx2.use('task').getTask(convId, oldTaskStoppedId)!;
  assert.equal(stoppedRec.role, 'worker');
  assert.equal(stoppedRec.status, 'shutdown');

  await until(() => Boolean(ctx2.use('task').getTask(convId, untypedId)?.reportedAt));
  for (const native of [rootNative, forkNative]) {
    const stored = await ctx2.harness().snapshot(Admissions, native, BACKGROUND_CONTEXT);
    const untyped = stored?.requests.find(item => item.requestId === untypedRequest);
    assert.equal(untyped?.origin, 'backgroundTask');
    assert.equal(untyped?.report?.taskId, untypedId);
    assert.equal(untyped?.message, oldMessage);
  }
  assert.equal(duplicate, before);
  assert.equal(
    (await ctx2.harness().snapshot(SubagentDoc, forkNative, BACKGROUND_CONTEXT))?.role,
    'explorer',
  );
  const checkDb = new DatabaseSync(dbPath);
  const oldTable = checkDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'background_tasks'")
    .get();
  checkDb.close();
  assert.equal(oldTable, undefined, 'legacy background_tasks table must be dropped after migration');
});
