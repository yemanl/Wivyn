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

test('H2: queued send_input submissions survive crash/restart in FIFO order', async t => {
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
      // Admit turns in separate steps. Parallel Pi tool calls have no guaranteed arrival order.
      if (tools.length === 1 || tools.length === 2) {
        const agentId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        await until(() => turn1Started);
        const turn = tools.length + 1;
        response.end(toolCalls({
          id: 'si-' + turn, name: 'send_input',
          arguments: { target: agentId, message: 'Q_TURN_' + turn, interrupt: false },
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
