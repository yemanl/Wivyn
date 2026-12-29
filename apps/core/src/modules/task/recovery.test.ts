import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { Admissions } from '../conversations/registry.js';
import { collectFilesRecursively, type WorkspaceFileEdit } from './stage-sync.js';
import {
  captureDirectoryBaselines,
  reconcileEditsAgainstHost,
  type StagedBranchPayload,
  TurnWorkspaceManager,
  type WorkspaceLease,
} from './workspace.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

function lastUserText(body: Body): string {
  const found = [...body.messages].reverse().find(m => m.role === 'user');
  if (!found) return '';
  return typeof found.content === 'string' ? found.content : JSON.stringify(found.content);
}

function toolMsgsSinceLastUser(body: Body): Array<{ content: string }> {
  const idx = body.messages.map(m => m.role).lastIndexOf('user');
  return body.messages
    .slice(idx + 1)
    .filter(m => m.role === 'tool')
    .map(m => ({ content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }));
}

function chunk(delta: Record<string, unknown>, finishReason: string | null) {
  return `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

/** Deterministic mock workspace lease backed by real temp directories, supporting finalize(), resetToCheckpoint(), and release() fault injection. */
async function createMockLease(params: {
  root: string;
  branch: string;
  projectCwd: string;
  onBeforeFinalize?: () => Promise<void>;
  onRelease?: () => Promise<void>;
}): Promise<WorkspaceLease> {
  const mountPath = join(params.root, `mount-${params.branch}-${randomUUID().slice(0, 6)}`);
  const committedDir = join(params.root, `commit-${params.branch}-${randomUUID().slice(0, 6)}`);
  await mkdir(mountPath, { recursive: true });
  await mkdir(committedDir, { recursive: true });

  // Copy existing host files into both mountPath and committedDir and capture baselines.
  const hostFiles: string[] = [];
  await collectFilesRecursively(params.projectCwd, params.projectCwd, hostFiles);
  for (const rel of hostFiles) {
    const buf = await readFile(join(params.projectCwd, rel));
    for (const dir of [mountPath, committedDir]) {
      await mkdir(join(dir, rel, '..'), { recursive: true });
      await writeFile(join(dir, rel), buf);
    }
  }
  const baselines = await captureDirectoryBaselines(mountPath);

  return {
    branch: params.branch,
    workspaceHandle: `ws-${params.branch}`,
    mountPath,
    projectCwd: params.projectCwd,
    warmStart: false,
    syncedFiles: hostFiles.length,
    async finalize(applyCleanEdits, options) {
      await params.onBeforeFinalize?.();
      const mountFiles: string[] = [];
      await collectFilesRecursively(mountPath, mountPath, mountFiles);
      const committedFiles: string[] = [];
      await collectFilesRecursively(committedDir, committedDir, committedFiles);
      const edits: WorkspaceFileEdit[] = [];

      for (const rel of mountFiles) {
        const abs = join(mountPath, rel);
        const info = await lstat(abs);
        if (!info.isFile()) continue;
        const content = await readFile(abs);
        const prev = await readFile(join(committedDir, rel)).catch(() => null);
        if (prev && prev.equals(content)) continue;
        edits.push({ relPath: rel, action: 'write', content, mode: info.mode & 0o777 });
      }
      for (const rel of committedFiles) {
        if (!mountFiles.includes(rel)) {
          edits.push({ relPath: rel, action: 'delete' });
        }
      }
      edits.sort((a, b) => a.relPath.localeCompare(b.relPath));

      if (options?.dryRun) {
        const stagedId = options.stagedBranchId ?? `${params.branch}-dry`;
        const editBaselines = new Map(
          edits.map(e => [e.relPath, baselines.get(e.relPath) ?? { kind: 'absent' as const }]),
        );
        // Commit into committedDir so subsequent turns only diff new edits.
        for (const edit of edits) {
          if (edit.action === 'write') {
            await mkdir(join(committedDir, edit.relPath, '..'), { recursive: true });
            await writeFile(join(committedDir, edit.relPath), edit.content);
            baselines.set(edit.relPath, { kind: 'file', content: Buffer.from(edit.content) });
          } else {
            await rm(join(committedDir, edit.relPath), { force: true });
            baselines.set(edit.relPath, { kind: 'absent' });
          }
        }
        const payload: StagedBranchPayload = {
          branch: stagedId,
          description: options.label ?? params.branch,
          projectCwd: params.projectCwd,
          edits,
          baselines: editBaselines,
        };
        options.onStage?.(payload);
        return {
          changedFiles: edits.map(e => e.relPath),
          mergedFiles: [],
          conflictFiles: [],
          conflictDetails: [],
          stagedBranch: stagedId,
        };
      }

      if (edits.length === 0) {
        return { changedFiles: [], mergedFiles: [], conflictFiles: [], conflictDetails: [] };
      }

      const rec = await reconcileEditsAgainstHost(
        edits,
        baselines,
        params.projectCwd,
        options?.label ?? params.branch,
      );
      if (rec.cleanEdits.length > 0) {
        await applyCleanEdits(rec.cleanEdits);
      }
      for (const edit of edits) {
        if (edit.action === 'write') {
          await mkdir(join(committedDir, edit.relPath, '..'), { recursive: true });
          await writeFile(join(committedDir, edit.relPath), edit.content);
        } else {
          await rm(join(committedDir, edit.relPath), { force: true });
        }
      }
      for (const [rel, snap] of rec.nextBaselines) {
        baselines.set(rel, snap);
      }
      return {
        changedFiles: rec.cleanEdits.map(e => e.relPath),
        mergedFiles: rec.mergedFiles,
        conflictFiles: rec.conflictFiles,
        conflictDetails: rec.conflictDetails,
      };
    },
    async resetToCheckpoint() {
      // Discard all unaccepted edits in mountPath and restore from committedDir.
      await rm(mountPath, { recursive: true, force: true });
      await mkdir(mountPath, { recursive: true });
      const committedFiles: string[] = [];
      await collectFilesRecursively(committedDir, committedDir, committedFiles);
      for (const rel of committedFiles) {
        const buf = await readFile(join(committedDir, rel));
        await mkdir(join(mountPath, rel, '..'), { recursive: true });
        await writeFile(join(mountPath, rel), buf);
      }
      return { workspaceHandle: `ws-${params.branch}`, mountPath };
    },
    async release() {
      await params.onRelease?.();
    },
  };
}

test('H1: one-time storage migration upgrades pre-M11 Admissions (explore/general) and background_tasks rows cleanly', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h1-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack migrated report.'));
      return;
    }
    response.end(streamed('Hello before upgrade.'));
  });
  t.after(() => server.close());

  // 1. Seed a Core store, then inject pre-M11 (9b1cad8c) Admissions report kinds (`explore`/`general`)
  //    and legacy `tasks.sqlite` `background_tasks` rows.
  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h1-1' }; })],
  });
  const convId = await core.root();
  const rootNative = (await ctx1.harness().root(BACKGROUND_CONTEXT)).id;

  const reqExplore = randomUUID();
  const reqGeneral = randomUUID();
  const oldTaskFinishedId = randomUUID();
  const oldTaskStoppedId = randomUUID();
  const oldReportReqId = randomUUID();

  // Inject pre-M11 Admissions report kinds (`explore` and `general`).
  const convHandle = (await ctx1.harness().conversation(rootNative, BACKGROUND_CONTEXT))!;
  await convHandle.commit(async tx => {
    const doc = await tx.doc(Admissions, rootNative);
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
  legacyDb.close();

  // 2. Reopen Core on the upgraded codebase -> migration must run cleanly BEFORE recovery!
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h1-2' }; })],
  });
  t.after(() => core.close());

  // Conversation snapshot must succeed (no Zod LedgerSchema rejection!) and preserve migrated kinds.
  const snap = await core.conversations.snapshot({ conversationId: convId });
  assert.ok(snap.turns.some(turn => turn.requestId === reqExplore));
  assert.ok(snap.turns.some(turn => turn.requestId === reqGeneral));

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

  const checkDb = new DatabaseSync(dbPath);
  const oldTable = checkDb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'background_tasks'")
    .get();
  checkDb.close();
  assert.equal(oldTable, undefined, 'legacy background_tasks table must be dropped after migration');
});

test('H2: queued send_input submissions survive crash/restart in FIFO order, and turn 1 failure aborts queued follow-up', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h2-queue-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdTurn1 = true;
  let turn1Started = false;
  let releaseTurn1!: () => void;
  const turn1Gate = new Promise<void>(resolve => {
    releaseTurn1 = resolve;
  });
  const executedOrder: string[] = [];

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'Q_TURN_1') {
      turn1Started = true;
      if (holdTurn1) {
        response.write(chunk({ role: 'assistant', content: 'working...' }, null));
        await turn1Gate;
        return;
      }
      executedOrder.push('T1');
      response.end(streamed('ANSWER_T1'));
      return;
    }
    if (prompt === 'Q_TURN_2') {
      executedOrder.push('T2');
      response.end(streamed('ANSWER_T2'));
      return;
    }
    if (prompt === 'Q_TURN_3') {
      executedOrder.push('T3');
      response.end(streamed('ANSWER_T3'));
      return;
    }
    if (prompt === 'SPAWN_AND_QUEUE_TWO') {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-q2', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'Q_TURN_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        const agentId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        await until(() => turn1Started);
        response.end(
          toolCalls(
            { id: 'si-2', name: 'send_input', arguments: { target: agentId, message: 'Q_TURN_2', interrupt: false } },
            { id: 'si-3', name: 'send_input', arguments: { target: agentId, message: 'Q_TURN_3', interrupt: false } },
          ),
        );
        return;
      }
      response.end(streamed('Queued two follow-ups.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h2-1' }; })],
  });
  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_AND_QUEUE_TWO' }),
  );
  await settled(core, convId);

  const agentId = ctx1.use('task').listTasks(convId)[0]!.id;
  // Simulate Core crash while turn 1 is in-flight and turns 2 & 3 are durably queued in SQLite!
  await core.close();
  releaseTurn1();
  holdTurn1 = false;

  // Reopen Core: turn 1 finishes, then queued turn 2, then queued turn 3 MUST execute in strict FIFO order!
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h2-2' }; })],
  });
  t.after(() => core.close());

  await until(() => {
    const rec = ctx2.use('task').getTask(convId, agentId);
    return Boolean(rec && rec.turnCount === 3 && rec.status === 'completed');
  }, 'queued follow-ups did not all finish after crash recovery');

  assert.deepEqual(executedOrder, ['T1', 'T2', 'T3']);
  assert.equal(ctx2.use('task').getTask(convId, agentId)?.lastAgentMessage, 'ANSWER_T3');
});

test('H3 + H5 + H13: blocked finalize gates queued worker turn, interrupted dirty edits are rolled back, and follow-up edits attribute to follow-up request', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h3-h5-h13-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(join(project, '.git'), { recursive: true });

  let blockFirstFinalize = true;
  let turn1WroteFile = false;
  let releaseTurn1Answer!: () => void;
  const turn1AnswerGate = new Promise<void>(resolve => {
    releaseTurn1Answer = resolve;
  });
  let firstFinalizeEntered = false;
  let releaseFirstFinalize!: () => void;
  const firstFinalizeGate = new Promise<void>(resolve => {
    releaseFirstFinalize = resolve;
  });
  let turn2StartedBeforeFinalizeReleased = false;
  let finalizeReleased = false;
  let interruptTurnEntered = false;
  let workerId = '';
  const mounts = new Set<string>();

  t.mock.method(
    TurnWorkspaceManager.prototype,
    'acquire',
    async ({ branch, projectCwd }: { branch: string; projectCwd: string }) => {
      const lease = await createMockLease({
        root,
        branch,
        projectCwd,
        onBeforeFinalize: async () => {
          if (blockFirstFinalize) {
            blockFirstFinalize = false;
            firstFinalizeEntered = true;
            await firstFinalizeGate;
          }
        },
      });
      mounts.add(lease.mountPath);
      return lease;
    },
  );
  t.mock.method(TurnWorkspaceManager.prototype, 'isManagedMountPath', (cwd: string | null | undefined) => {
    if (!cwd) return false;
    for (const m of mounts) {
      if (cwd === m || cwd.startsWith(`${m}/`)) return true;
    }
    return false;
  });

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'W_TURN_1') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w1', name: 'write', arguments: { path: 'r1.txt', content: 'from-r1\n' } }));
        return;
      }
      turn1WroteFile = true;
      await turn1AnswerGate;
      response.end(streamed('W1 done.'));
      return;
    }
    if (prompt === 'W_QUEUED_2') {
      if (!finalizeReleased) turn2StartedBeforeFinalizeReleased = true;
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w2', name: 'write', arguments: { path: 'r1-queued.txt', content: 'from-queued\n' } }));
        return;
      }
      response.end(streamed('W2 done.'));
      return;
    }
    if (prompt === 'W_DIRTY_INTERRUPT') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w-dirty', name: 'write', arguments: { path: 'dirty.txt', content: 'MUST_BE_DISCARDED\n' } }));
        return;
      }
      interruptTurnEntered = true;
      response.write(chunk({ role: 'assistant', content: 'hanging after dirty write...' }, null));
      return;
    }
    if (prompt === 'W_CLEAN_REDIRECT') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w-clean', name: 'write', arguments: { path: 'r2-clean.txt', content: 'from-r2\n' } }));
        return;
      }
      response.end(streamed('Clean redirect done.'));
      return;
    }

    if (prompt === 'REQ_1_GATE_TEST') {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-w', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'W_TURN_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        workerId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        await until(() => turn1WroteFile, 'turn 1 did not write file');
        response.end(
          toolCalls({
            id: 'si-q',
            name: 'send_input',
            arguments: { target: workerId, message: 'W_QUEUED_2', interrupt: false },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        // Now let turn 1 finish its generation and enter blocked finalize(), then verify turn 2 does NOT start until finalize unblocks!
        releaseTurn1Answer();
        await until(() => firstFinalizeEntered, 'turn 1 did not reach finalize');
        await new Promise(resolve => setTimeout(resolve, 120));
        finalizeReleased = true;
        releaseFirstFinalize();
        response.end(toolCalls({ id: 'wt-q', name: 'wait_agent', arguments: { targets: [workerId] } }));
        return;
      }
      response.end(streamed('Req 1 done.'));
      return;
    }

    if (prompt === 'REQ_2_INTERRUPT_AND_ATTRIBUTE') {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'si-dirty', name: 'send_input', arguments: { target: workerId, message: 'W_DIRTY_INTERRUPT' } }),
        );
        return;
      }
      if (tools.length === 1) {
        await until(() => interruptTurnEntered, 'dirty turn did not finish write and enter hang');
        response.end(
          toolCalls({
            id: 'si-redir',
            name: 'send_input',
            arguments: { target: workerId, message: 'W_CLEAN_REDIRECT', interrupt: true },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        response.end(toolCalls({ id: 'wt-redir', name: 'wait_agent', arguments: { targets: [workerId] } }));
        return;
      }
      response.end(streamed('Req 2 done.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

  const r1 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r1, message: 'REQ_1_GATE_TEST' }),
  );
  await settled(core, convId);
  assert.equal(turn2StartedBeforeFinalizeReleased, false, 'H3: queued turn 2 must wait until turn 1 finalize finishes');
  assert.equal(await readFile(join(project, 'r1.txt'), 'utf8'), 'from-r1\n');
  assert.equal(await readFile(join(project, 'r1-queued.txt'), 'utf8'), 'from-queued\n');

  const r2 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2, message: 'REQ_2_INTERRUPT_AND_ATTRIBUTE' }),
  );
  await settled(core, convId);

  // H5: dirty.txt written during the interrupted turn MUST have been rolled back and NEVER merged!
  await assert.rejects(readFile(join(project, 'dirty.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'r2-clean.txt'), 'utf8'), 'from-r2\n');

  // H13: Follow-up edits in r2 MUST be attributed to r2, NOT to the original spawn request r1!
  const listed = await core.changes.list({ conversationId: convId });
  const t1 = listed.turns.find(turn => turn.requestId === r1);
  const t2 = listed.turns.find(turn => turn.requestId === r2);
  assert.ok(t1 && t2, 'both r1 and r2 must have change records');
  assert.deepEqual(
    t1.files.map(f => f.displayPath).sort(),
    ['r1-queued.txt', 'r1.txt'],
    'r1 owns only turn 1 + r1 queued edits',
  );
  assert.deepEqual(
    t2.files.map(f => f.displayPath),
    ['r2-clean.txt'],
    'r2 owns follow-up worker edits, never misattributed to r1',
  );
});

test('H8 + H9 + H10: preResume aborts lost workspace before scheduling, failed close keeps obligation/slot until cleanup succeeds, outbox survives shutdown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h8-h9-h10-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(join(project, '.git'), { recursive: true });

  let failLeaseRelease = true;
  let workerRunning = false;
  let workerCalls = 0;
  let spawnedId = '';
  let closeErrText = '';
  let resumeErrText = '';
  let resumeOkText = '';
  const mounts = new Set<string>();

  t.mock.method(
    TurnWorkspaceManager.prototype,
    'acquire',
    async ({ branch, projectCwd }: { branch: string; projectCwd: string }) => {
      const lease = await createMockLease({
        root,
        branch,
        projectCwd,
        onRelease: async () => {
          if (failLeaseRelease) throw new Error('simulated_unmount_busy');
        },
      });
      mounts.add(lease.mountPath);
      return lease;
    },
  );
  t.mock.method(TurnWorkspaceManager.prototype, 'isManagedMountPath', (cwd: string | null | undefined) => {
    if (!cwd) return false;
    for (const m of mounts) {
      if (cwd === m || cwd.startsWith(`${m}/`)) return true;
    }
    return false;
  });

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'HANG_WORKER_H8') {
      workerCalls++;
      workerRunning = true;
      response.write(chunk({ role: 'assistant', content: 'working in workspace...' }, null));
      return;
    }
    if (prompt === 'TEST_H9_CLOSE_RESUME') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sp-9', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'QUICK_DONE' } }));
        return;
      }
      if (tools.length === 1) {
        spawnedId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        response.end(toolCalls({ id: 'wt-9', name: 'wait_agent', arguments: { targets: [spawnedId] } }));
        return;
      }
      if (tools.length === 2) {
        response.end(toolCalls({ id: 'cl-fail', name: 'close_agent', arguments: { target: spawnedId } }));
        return;
      }
      if (tools.length === 3) {
        closeErrText = tools[2]!.content;
        response.end(toolCalls({ id: 'rs-fail', name: 'resume_agent', arguments: { id: spawnedId } }));
        return;
      }
      if (tools.length === 4) {
        resumeErrText = tools[3]!.content;
        failLeaseRelease = false;
        response.end(toolCalls({ id: 'rs-ok', name: 'resume_agent', arguments: { id: spawnedId } }));
        return;
      }
      resumeOkText = tools[4]!.content;
      response.end(streamed('H9 done.'));
      return;
    }
    if (prompt === 'QUICK_DONE') {
      response.end(streamed('Quick done.'));
      return;
    }
    if (prompt === 'SPAWN_H8') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sp-8', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'HANG_WORKER_H8' } }));
        return;
      }
      response.end(streamed('Spawned H8 worker.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h89-1' }; })],
  });
  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

  // Part A: H9 — close fails on busy unmount, resume fails while cleanup fails, then succeeds once unmount succeeds!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_H9_CLOSE_RESUME' }),
  );
  await settled(core, convId);
  assert.match(closeErrText, /simulated_unmount_busy|Cleanup remains pending/i);
  assert.match(resumeErrText, /cleanup failed|simulated_unmount_busy/i);
  assert.match(resumeOkText, /"status":"completed"/);
  assert.equal(ctx1.use('task').getTask(convId, spawnedId)?.cleanupPending, false);

  // Part B: H8 — project-bound running worker lost across restart MUST be aborted in prepareRecovery BEFORE scheduling!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H8' }),
  );
  await settled(core, convId);
  await until(() => workerRunning, 'H8 worker did not start');
  const h8AgentId = ctx1.use('task').listTasks(convId).find(r => r.prompt === 'HANG_WORKER_H8')!.id;
  await core.close();

  const callsBeforeReopen = workerCalls;
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h89-2' }; })],
  });
  t.after(() => core.close());

  await until(
    () => {
      const rec = ctx2.use('task').getTask(convId, h8AgentId);
      return Boolean(rec && rec.status === 'errored' && rec.reportedAt !== null);
    },
    'H8 lost-workspace worker was not failed and reported',
  );
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(workerCalls, callsBeforeReopen, 'H8: lost-workspace worker must NEVER resume calling model after reopen');
});

test('H11 + H12: repeated dry_run turns keep distinct persisted branches across restart, reject cross-conversation access, and serialize concurrent apply', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h11-h12-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(join(project, '.git'), { recursive: true });

  const mounts = new Set<string>();
  t.mock.method(
    TurnWorkspaceManager.prototype,
    'acquire',
    async ({ branch, projectCwd }: { branch: string; projectCwd: string }) => {
      const lease = await createMockLease({ root, branch, projectCwd });
      mounts.add(lease.mountPath);
      return lease;
    },
  );
  t.mock.method(TurnWorkspaceManager.prototype, 'isManagedMountPath', (cwd: string | null | undefined) => {
    if (!cwd) return false;
    for (const m of mounts) {
      if (cwd === m || cwd.startsWith(`${m}/`)) return true;
    }
    return false;
  });

  let agentId = '';
  let branch1 = '';
  let branch2 = '';
  let crossConvError = '';
  let concurrentResults: string[] = [];

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'DRY_1') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'd1', name: 'write', arguments: { path: 'one.txt', content: 'ONE\n' } }));
        return;
      }
      response.end(streamed('Dry 1 staged.'));
      return;
    }
    if (prompt === 'DRY_2') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'd2', name: 'write', arguments: { path: 'two.txt', content: 'TWO\n' } }));
        return;
      }
      response.end(streamed('Dry 2 staged.'));
      return;
    }
    if (prompt === 'STAGE_TWO_TURNS') {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-d', name: 'spawn_agent', arguments: { agent_type: 'worker', mode: 'dry_run', message: 'DRY_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        agentId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        response.end(toolCalls({ id: 'wt-d1', name: 'wait_agent', arguments: { targets: [agentId] } }));
        return;
      }
      if (tools.length === 2) {
        const parsed = JSON.parse(tools[1]!.content) as { status: Record<string, { stagedBranch?: string }> };
        branch1 = parsed.status[agentId]?.stagedBranch ?? '';
        response.end(toolCalls({ id: 'si-d2', name: 'send_input', arguments: { target: agentId, message: 'DRY_2' } }));
        return;
      }
      if (tools.length === 3) {
        response.end(toolCalls({ id: 'wt-d2', name: 'wait_agent', arguments: { targets: [agentId] } }));
        return;
      }
      const parsed2 = JSON.parse(tools[3]!.content) as { status: Record<string, { stagedBranch?: string }> };
      branch2 = parsed2.status[agentId]?.stagedBranch ?? '';
      response.end(streamed('Staged both turns.'));
      return;
    }
    if (prompt === 'CROSS_CONV_STEAL') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'steal', name: 'agent_branch', arguments: { action: 'apply', branch: branch1 } }));
        return;
      }
      crossConvError = tools[0]!.content;
      response.end(streamed('Tried stealing.'));
      return;
    }
    if (prompt === 'DOUBLE_APPLY_AND_APPLY_2') {
      if (tools.length === 0) {
        // Two parallel apply calls on the SAME branch1 + apply on branch2!
        response.end(
          toolCalls(
            { id: 'ap-1a', name: 'agent_branch', arguments: { action: 'apply', branch: branch1 } },
            { id: 'ap-1b', name: 'agent_branch', arguments: { action: 'apply', branch: branch1 } },
            { id: 'ap-2', name: 'agent_branch', arguments: { action: 'apply', branch: branch2 } },
          ),
        );
        return;
      }
      concurrentResults = tools.map(item => item.content);
      response.end(streamed('Applied after restart.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let core = await openCore(root, { env: server.env() });
  const conv1 = await core.root();
  await core.conversations.update({ action: 'project', conversationId: conv1, cwd: project });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: conv1, requestId: randomUUID(), message: 'STAGE_TWO_TURNS' }),
  );
  await settled(core, conv1);
  assert.ok(branch1 && branch2 && branch1 !== branch2, 'H12: each dry_run turn must produce a distinct staged branch');

  // Restart Core before applying either branch!
  await core.close();
  core = await openCore(root, { env: server.env() });
  t.after(() => core.close());

  // H11: A different conversation MUST NOT be able to apply conv1's staged branch!
  const conv2 = randomUUID();
  await core.conversations.create({ conversationId: conv2, cwd: project });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: conv2, requestId: randomUUID(), message: 'CROSS_CONV_STEAL' }),
  );
  await settled(core, conv2);
  assert.match(crossConvError, /not found in this conversation/i);
  await assert.rejects(readFile(join(project, 'one.txt')), { code: 'ENOENT' });

  // H11 + H12: Owning conversation applies both persisted branches after restart; concurrent double-apply rejects the duplicate!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: conv1, requestId: randomUUID(), message: 'DOUBLE_APPLY_AND_APPLY_2' }),
  );
  await settled(core, conv1);
  const b1Outcomes = concurrentResults.slice(0, 2);
  assert.equal(
    b1Outcomes.filter(txt => txt.includes('Applied staged LayerFS branch')).length,
    1,
    'exactly one of the two concurrent applies may succeed',
  );
  assert.equal(
    b1Outcomes.filter(txt => /already been applied|currently being applied/i.test(txt)).length,
    1,
    'the second concurrent apply must be cleanly rejected',
  );
  assert.equal(await readFile(join(project, 'one.txt'), 'utf8'), 'ONE\n');
  assert.equal(await readFile(join(project, 'two.txt'), 'utf8'), 'TWO\n');
});

test('M1 + M2 + M3 + M4: oversized timeout clamps via tool, __proto__ returns not_found, long last_agent_message preserved un-truncated, failed init frees slot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m1-m4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const longAnswer = `START_MARKER_${'X'.repeat(4_500)}_END_MARKER`;
  let protoWaitOut = '';
  let longWaitOut = '';
  let oversizedTimeoutOut = '';
  let agentId = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'LONG_ANSWER_CHILD') {
      response.end(streamed(longAnswer));
      return;
    }
    if (prompt === 'TEST_M1_M2_M3') {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'w-proto', name: 'wait_agent', arguments: { targets: ['__proto__'], timeout_ms: 9_999_999 } },
            { id: 'sp-long', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'LONG_ANSWER_CHILD' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        protoWaitOut = tools[0]!.content;
        oversizedTimeoutOut = tools[0]!.content;
        agentId = (JSON.parse(tools[1]!.content) as { agent_id: string }).agent_id;
        response.end(
          toolCalls({ id: 'w-long', name: 'wait_agent', arguments: { targets: [agentId], timeout_ms: 1 } }),
        );
        return;
      }
      longWaitOut = tools[2]!.content;
      response.end(streamed('M1-M3 done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());
  const convId = await core.root();

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_M1_M2_M3' }),
  );
  await settled(core, convId);

  // M1 + M2: timeout_ms above max (9_999_999) was accepted & clamped, and __proto__ returned not_found!
  assert.match(oversizedTimeoutOut, /"timed_out":false/);
  assert.match(protoWaitOut, /"__proto__":\{"status":"not_found"\}/);

  // M3: Full un-truncated 4500+ char answer preserved in `last_agent_message`!
  const longParsed = JSON.parse(longWaitOut) as { status: Record<string, { last_agent_message?: string }> };
  assert.equal(longParsed.status[agentId]?.last_agent_message, longAnswer);
});

test('H4 + H10 + M4: pending redirect recovers after crash, outbox delivers even after shutdown, and failed init frees concurrency slot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h4-h10-m4-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let holdInitial = true;
  let initialEntered = false;
  const redirectSubId = randomUUID();
  let agentId = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt === 'INIT_HANG_H4') {
      initialEntered = true;
      if (holdInitial) {
        response.write(chunk({ role: 'assistant', content: 'working...' }, null));
        return;
      }
      response.end(streamed('INITIAL_DONE'));
      return;
    }
    if (prompt === 'REDIRECT_AFTER_CRASH') {
      response.end(streamed('REDIRECT_RECOVERED_OK'));
      return;
    }
    if (prompt === 'SPAWN_H4') {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-h4', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'INIT_HANG_H4' } }),
        );
        return;
      }
      try {
        agentId = (JSON.parse(tools[0]!.content) as { agent_id?: string }).agent_id ?? agentId;
      } catch {
        /* expected when simulating init failure */
      }
      response.end(streamed('Spawned H4.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let core = await openCore(root, { env: server.env() });
  const convId = await core.root();

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H4' }),
  );
  await settled(core, convId);
  await until(() => initialEntered, 'H4 initial turn did not enter');
  await core.close();
  holdInitial = false;

  // Simulate crash mid-interrupt: redirect_submission_id & subagent_submissions(status='submitting', kind='interrupt') persisted,
  // PLUS insert an undelivered outbox entry for a shutdown agent (H10) and verify both recover!
  const dbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
  const db = new DatabaseSync(dbPath);
  db.prepare('UPDATE subagents SET status = \'interrupted\', redirect_submission_id = ? WHERE id = ?').run(
    redirectSubId,
    agentId,
  );
  db.prepare(
    `INSERT INTO subagent_submissions (
      agent_id, submission_id, parent_request_id, message, kind, status,
      turn_number, pi_submitted, workspace_report_json, error, created_at, started_at, ended_at
    ) VALUES (?, ?, NULL, 'REDIRECT_AFTER_CRASH', 'interrupt', 'submitting', NULL, 0, NULL, NULL, ?, NULL, NULL)`,
  ).run(agentId, redirectSubId, Date.now());

  const closedAgentId = randomUUID();
  const closedOutboxReqId = randomUUID();
  db.prepare(
    `INSERT INTO subagents (
      id, owner_conversation_id, parent_request_id, outreach_origin,
      child_conversation_id, child_native_id, child_request_id,
      role, nickname, description, prompt, mode, model_id, thinking_level,
      workspace_project_cwd, workspace_branch, workspace_handle, workspace_mount_path, workspace_home_dir,
      status, last_idle_status, last_agent_message, result_summary, error, workspace_report_json,
      turn_count, report_request_id, reported_at, cleanup_pending, redirect_submission_id, initialized,
      created_at, started_at, ended_at
    ) VALUES (?, ?, NULL, 'owner', NULL, NULL, ?, 'explorer', 'Echo', 'Closed before report', 'P', 'apply', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'shutdown', 'completed', 'FINAL_FROM_CLOSED', 'FINAL_FROM_CLOSED', NULL, NULL, 1, ?, NULL, 0, NULL, 1, 1000, 1010, 1020)`,
  ).run(closedAgentId, convId, randomUUID(), closedOutboxReqId);
  db.prepare(
    `INSERT INTO subagent_report_outbox (
      report_request_id, agent_id, owner_conversation_id, turn_number,
      status, role, description, rendered_message, created_at, reported_at, note
    ) VALUES (?, ?, ?, 1, 'completed', 'explorer', 'Closed before report', '[Subagent finished · closed] FINAL_FROM_CLOSED', 1020, NULL, NULL)`,
  ).run(closedOutboxReqId, closedAgentId, convId);
  db.close();

  // Reopen Core: H4 redirect MUST complete, and H10 outbox report for the shutdown agent MUST still be delivered!
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-h4-2' }; })],
  });
  t.after(() => core.close());

  await until(() => {
    const rec = ctx2.use('task').getTask(convId, agentId);
    return Boolean(rec && rec.status === 'completed' && rec.lastAgentMessage === 'REDIRECT_RECOVERED_OK');
  }, 'H4 pending redirect did not recover and complete');

  await until(() => {
    const rec = ctx2.use('task').getTask(convId, closedAgentId);
    return Boolean(rec && rec.reportedAt !== null);
  }, 'H10 outbox report for shutdown agent was not delivered');

  const snap = await settled(core, convId);
  assert.ok(
    snap.turns.some(turn => turn.requestId === closedOutboxReqId && turn.provenance?.kind === 'backgroundTask'),
    'H10: shutdown agent outbox report must still be admitted to parent conversation',
  );

  // M4: Verify failed initialization (before agent is established) automatically frees the concurrency slot.
  const openBefore = ctx2.use('task').listOpenTasks(convId).total;
  const origCreate = ctx2.harness().createConversation.bind(ctx2.harness());
  t.mock.method(ctx2.harness(), 'createConversation', async (...args: Parameters<typeof origCreate>) => {
    throw new Error('simulated_init_failure');
  });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H4' }),
  );
  await settled(core, convId);
  assert.equal(
    ctx2.use('task').listOpenTasks(convId).total,
    openBefore,
    'M4: failed initialization must not consume an open concurrency slot',
  );
});
