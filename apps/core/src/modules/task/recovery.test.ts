import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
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
      await rm(mountPath, { recursive: true, force: true });
    },
  };
}

test('H2: queued followup_task submissions survive crash/restart in FIFO order', async t => {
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

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('Q_TURN_1')) {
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
    if (prompt.includes('Q_TURN_2')) {
      executedOrder.push('T2');
      response.end(streamed('ANSWER_T2'));
      return;
    }
    if (prompt.includes('Q_TURN_3')) {
      executedOrder.push('T3');
      response.end(streamed('ANSWER_T3'));
      return;
    }
    if (prompt.includes('SPAWN_AND_QUEUE_TWO')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-q2', name: 'spawn_agent', arguments: { task_name: 'fifo_worker', message: 'Q_TURN_1' } }),
        );
        return;
      }
      // Admit turns in separate steps. Parallel Pi tool calls have no guaranteed arrival order.
      if (tools.length === 1 || tools.length === 2) {
        const agentPath = (JSON.parse(tools[0]!.content) as { agent_path: string }).agent_path;
        await until(() => turn1Started);
        const turn = tools.length + 1;
        response.end(toolCalls({
          id: 'ft-' + turn, name: 'followup_task',
          arguments: { target: agentPath, message: 'Q_TURN_' + turn },
        }));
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

test('H3 + H5 + H13: blocked dry_run finalize gates queued turn, interrupted dirty edits are rolled back, and follow-up edits attribute to follow-up request', async t => {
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
  let workerPath = '';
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

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('W_TURN_1')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w1', name: 'write', arguments: { path: 'r1.txt', content: 'from-r1\n' } }));
        return;
      }
      turn1WroteFile = true;
      await turn1AnswerGate;
      response.end(streamed('W1 done.'));
      return;
    }
    if (prompt.includes('W_QUEUED_2')) {
      if (!finalizeReleased) turn2StartedBeforeFinalizeReleased = true;
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w2', name: 'write', arguments: { path: 'r1-queued.txt', content: 'from-queued\n' } }));
        return;
      }
      response.end(streamed('W2 done.'));
      return;
    }
    if (prompt.includes('W_DIRTY_INTERRUPT')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w-dirty', name: 'write', arguments: { path: 'dirty.txt', content: 'MUST_BE_DISCARDED\n' } }));
        return;
      }
      interruptTurnEntered = true;
      response.write(chunk({ role: 'assistant', content: 'hanging after dirty write...' }, null));
      return;
    }
    if (prompt.includes('W_CLEAN_REDIRECT')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w-clean', name: 'write', arguments: { path: 'r2-clean.txt', content: 'from-r2\n' } }));
        return;
      }
      response.end(streamed('Clean redirect done.'));
      return;
    }

    if (prompt.includes('REQ_1_GATE_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-w', name: 'spawn_agent', arguments: { task_name: 'dry_worker', mode: 'dry_run', message: 'W_TURN_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        workerPath = (JSON.parse(tools[0]!.content) as { agent_path: string }).agent_path;
        await until(() => turn1WroteFile, 'turn 1 did not write file');
        response.end(
          toolCalls({
            id: 'ft-q',
            name: 'followup_task',
            arguments: { target: workerPath, message: 'W_QUEUED_2' },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        releaseTurn1Answer();
        await until(() => firstFinalizeEntered, 'turn 1 did not reach finalize');
        await new Promise(resolve => setTimeout(resolve, 120));
        finalizeReleased = true;
        releaseFirstFinalize();
        response.end(streamed('Req 1 done.'));
        return;
      }
      response.end(streamed('Req 1 done.'));
      return;
    }

    if (prompt.includes('REQ_2_INTERRUPT_AND_ATTRIBUTE')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'ft-dirty', name: 'followup_task', arguments: { target: workerPath, message: 'W_DIRTY_INTERRUPT' } }),
        );
        return;
      }
      if (tools.length === 1) {
        await until(() => interruptTurnEntered, 'dirty turn did not finish write and enter hang');
        response.end(
          toolCalls({
            id: 'int-dirty',
            name: 'interrupt_agent',
            arguments: { target: workerPath },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        response.end(
          toolCalls({
            id: 'ft-clean',
            name: 'followup_task',
            arguments: { target: workerPath, message: 'W_CLEAN_REDIRECT' },
          }),
        );
        return;
      }
      response.end(streamed('Req 2 done.'));
      return;
    }

    if (prompt.includes('APPLY_BRANCH:')) {
      const branch = prompt.split('APPLY_BRANCH:')[1]!.trim();
      if (tools.length === 0) {
        response.end(toolCalls({ id: `ap-${branch}`, name: 'agent_branch', arguments: { action: 'apply', branch } }));
        return;
      }
      response.end(streamed(`Applied ${branch}.`));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-h3-h5-h13' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

  const r1 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r1, message: 'REQ_1_GATE_TEST' }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId)[0];
    return Boolean(rec && rec.turnCount === 2 && rec.status === 'completed');
  }, 'turns 1 and 2 did not complete');
  await settled(core, convId);

  assert.equal(turn2StartedBeforeFinalizeReleased, false, 'H3: queued turn 2 must wait until turn 1 finalize finishes');
  const r1Branches = ctx.use('task').listStagedBranchesForRequest(convId, r1);
  assert.equal(r1Branches.length, 2, 'both r1 turns should stage distinct branches');
  for (const b of r1Branches) {
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: `APPLY_BRANCH:${b.branch}` }),
    );
    await settled(core, convId);
  }
  assert.equal(await readFile(join(project, 'r1.txt'), 'utf8'), 'from-r1\n');
  assert.equal(await readFile(join(project, 'r1-queued.txt'), 'utf8'), 'from-queued\n');

  const r2 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2, message: 'REQ_2_INTERRUPT_AND_ATTRIBUTE' }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId)[0];
    return Boolean(rec && rec.turnCount === 4 && rec.status === 'completed');
  }, 'redirect turn did not complete');
  await settled(core, convId);

  const r2Branches = ctx.use('task').listStagedBranchesForRequest(convId, r2);
  assert.equal(r2Branches.length, 1, 'r2 clean turn should stage exactly one branch');
  const r2ApplyReq = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2ApplyReq, message: `APPLY_BRANCH:${r2Branches[0]!.branch}` }),
  );
  await settled(core, convId);

  // H5: dirty.txt written during the interrupted turn MUST have been rolled back and NEVER staged/applied!
  await assert.rejects(readFile(join(project, 'dirty.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'r2-clean.txt'), 'utf8'), 'from-r2\n');

  // H13: Applied branch edits attribute strictly to their applying request, never misattributed to r1!
  const listed = await core.changes.list({ conversationId: convId });
  const t2Apply = listed.turns.find(turn => turn.requestId === r2ApplyReq);
  assert.ok(t2Apply, 'r2ApplyReq must have change record');
  assert.deepEqual(
    t2Apply.files.map(f => f.displayPath),
    ['r2-clean.txt'],
    'applied follow-up branch attributes strictly to its apply request',
  );
});

test('H8 + H9: preResume aborts lost dry_run workspace before scheduling, failed stopTask keeps cleanupPending until unmount succeeds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h8-h9-h10-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(join(project, '.git'), { recursive: true });

  let failLeaseRelease = true;
  let workerRunning = false;
  let workerCalls = 0;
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

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('HANG_WORKER_H8')) {
      workerCalls++;
      workerRunning = true;
      response.write(chunk({ role: 'assistant', content: 'working in workspace...' }, null));
      return;
    }
    if (prompt.includes('TEST_H9_STOP_CLEANUP')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sp-9', name: 'spawn_agent', arguments: { task_name: 'h9_worker', mode: 'dry_run', message: 'QUICK_DONE' } }));
        return;
      }
      response.end(streamed('Spawned H9 worker.'));
      return;
    }
    if (prompt.includes('QUICK_DONE')) {
      response.end(streamed('Quick done.'));
      return;
    }
    if (prompt.includes('SPAWN_H8')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'sp-8', name: 'spawn_agent', arguments: { task_name: 'h8_worker', mode: 'dry_run', message: 'HANG_WORKER_H8' } }));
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

  // Part A: H9 — stopTask fails on busy unmount (cleanupPending stays true), then succeeds once unmount succeeds!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_H9_STOP_CLEANUP' }),
  );
  await until(() => {
    const row = ctx1.use('task').listTasks(convId).find(r => r.taskName === 'h9_worker');
    return Boolean(row && row.status === 'completed');
  }, 'H9 worker did not complete');
  await settled(core, convId);
  const h9Id = ctx1.use('task').listTasks(convId).find(r => r.taskName === 'h9_worker')!.id;
  const failedStop = await ctx1.use('task').stopTask(convId, h9Id);
  assert.equal(failedStop, undefined, 'stopTask fails while unmount throws');
  assert.equal(ctx1.use('task').getTask(convId, h9Id)?.cleanupPending, true);

  failLeaseRelease = false;
  const succeededStop = await ctx1.use('task').stopTask(convId, h9Id);
  assert.equal(succeededStop?.status, 'shutdown');
  assert.equal(succeededStop?.cleanupPending, false);

  // Part B: H8 — dry_run running worker lost across restart MUST be aborted in prepareRecovery BEFORE scheduling!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'SPAWN_H8' }),
  );
  await settled(core, convId);
  await until(() => workerRunning, 'H8 worker did not start');
  const h8AgentId = ctx1.use('task').listTasks(convId).find(r => r.taskName === 'h8_worker')!.id;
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

  let agentPath = '';
  let branch1 = '';
  let branch2 = '';
  let crossConvError = '';
  let concurrentResults: string[] = [];

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('DRY_1')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'd1', name: 'write', arguments: { path: 'one.txt', content: 'ONE\n' } }));
        return;
      }
      response.end(streamed('Dry 1 staged.'));
      return;
    }
    if (prompt.includes('DRY_2')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'd2', name: 'write', arguments: { path: 'two.txt', content: 'TWO\n' } }));
        return;
      }
      response.end(streamed('Dry 2 staged.'));
      return;
    }
    if (prompt.includes('STAGE_TURN_1')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-d', name: 'spawn_agent', arguments: { task_name: 'dry_multi', mode: 'dry_run', message: 'DRY_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        agentPath = (JSON.parse(tools[0]!.content) as { agent_path: string }).agent_path;
        response.end(toolCalls({ id: 'wt-d1', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Staged turn 1.'));
      return;
    }
    if (prompt.includes('STAGE_TURN_2')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'ft-d2', name: 'followup_task', arguments: { target: agentPath, message: 'DRY_2' } }));
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'wt-d2', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Staged turn 2.'));
      return;
    }
    if (prompt.includes('CROSS_CONV_STEAL')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'steal', name: 'agent_branch', arguments: { action: 'apply', branch: branch1 } }));
        return;
      }
      crossConvError = tools[0]!.content;
      response.end(streamed('Tried stealing.'));
      return;
    }
    if (prompt.includes('DOUBLE_APPLY_AND_APPLY_2')) {
      if (tools.length === 0) {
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

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-h11-h12' }; })],
  });
  const conv1 = await core.root();
  await core.conversations.update({ action: 'project', conversationId: conv1, cwd: project });

  const req1 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: conv1, requestId: req1, message: 'STAGE_TURN_1' }),
  );
  await settled(core, conv1);
  branch1 = ctx1.use('task').listStagedBranchesForRequest(conv1, req1)[0]?.branch ?? '';

  const req2 = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: conv1, requestId: req2, message: 'STAGE_TURN_2' }),
  );
  await settled(core, conv1);
  branch2 = ctx1.use('task').listStagedBranchesForRequest(conv1, req2)[0]?.branch ?? '';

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
