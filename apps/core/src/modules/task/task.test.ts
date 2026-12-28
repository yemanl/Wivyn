import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { resolveLayerFSBinaries } from './layerfs.js';
import { TurnWorkspaceManager } from './workspace.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const toolsOf = (body: Body) => (body.tools ?? []).map(t => t.function.name);

test('rejects a dry run without a project before starting any child in the batch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-no-project-'));
  let childStarted = false;
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user'));
    if (lastUser.includes('CHILD_PROBE')) childStarted = true;
    if (lastUser.includes('PARENT_PROBE') && !body.messages.some(m => m.role === 'tool')) {
      response.end(toolCalls({
        id: 'invalid_batch', name: 'task', arguments: { tasks: [
          { kind: 'general', description: 'Write', prompt: 'CHILD_PROBE_A' },
          { kind: 'general', description: 'Stage', prompt: 'CHILD_PROBE_B', mode: 'dry_run' },
        ] },
      }));
      return;
    }
    response.end(streamed('Done'));
  });
  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'PARENT_PROBE',
    }));
    const result = await settled(core, conversationId);
    const task = result.items.find(item => item.type === 'tool' && item.name === 'task');
    assert.ok(task?.type === 'tool' && task.status === 'error');
    assert.match(task.output, /dry_run.*project/);
    assert.equal(childStarted, false);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('explore and general subagents enforce metadata-driven tool roles, plan constraints, single-level isolation and clean search indexing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-roles-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'notes.md'), 'TARGET_FACT_42\n');

  const childToolSets: Record<string, string[]> = {};
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    // Subagent: explore
    if (lastUser.includes('SUBAGENT_EXPLORE_PROMPT')) {
      childToolSets.explore = toolsOf(body);
      if (!toolMsgs.length) {
        response.end(toolCalls(
          { id: 'exp_read', name: 'read', arguments: { path: join(project, 'notes.md') } },
          { id: 'exp_search', name: 'memory_recall', arguments: { query: 'EARLIER_CHAT_TOKEN' } },
        ));
        return;
      }
      response.end(streamed(`Explore report: ${JSON.stringify(toolMsgs)}`));
      return;
    }

    // Subagent: general
    if (lastUser.includes('SUBAGENT_GENERAL_PROMPT')) {
      childToolSets.general = toolsOf(body);
      if (!toolMsgs.length) {
        response.end(toolCalls({ id: 'gen_write', name: 'write', arguments: { path: 'out.txt', content: 'written-by-general\n' } }));
        return;
      }
      response.end(streamed('General finished writing out.txt.'));
      return;
    }

    // Parent conversation in Plan Mode: calls explore (allowed) and general (blocked by plan!)
    if (lastUser.includes('PLAN_TURN_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls(
          { id: 't_exp', name: 'task', arguments: { kind: 'explore', description: 'Find target fact', prompt: 'SUBAGENT_EXPLORE_PROMPT' } },
          { id: 't_gen_blocked', name: 'task', arguments: { kind: 'general', description: 'Try forbidden general', prompt: 'SUBAGENT_GENERAL_PROMPT' } },
        ));
        return;
      }
      response.end(toolCalls({
        id: 'p_ready',
        name: 'plan_ready',
        arguments: { plan: `Plan ready: ${JSON.stringify(toolMsgs)}`, steps: ['Apply fix'] },
      }));
      return;
    }

    // Parent conversation in Working Mode: runs general subagent
    if (lastUser.includes('WORK_TURN_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_gen_ok',
          name: 'task',
          arguments: { kind: 'general', description: 'Write output file', prompt: 'SUBAGENT_GENERAL_PROMPT' },
        }));
        return;
      }
      response.end(streamed('Parent received general report.'));
      return;
    }

    // Earlier conversation for session_search
    if (lastUser.includes('EARLIER_CHAT_TOKEN')) {
      response.end(streamed('Recorded earlier chat.'));
      return;
    }

    response.end(streamed('OK'));
  });

  let search!: (query: string) => Promise<{ sessions: unknown[] }>;
  const core = await openCore(root, { env: server.env(), extra: [defineModule(ctx => ({ name: 'fixture-session-search', start() { search = query => ctx.use('memory').search(query); } }))] });
  try {
    // 1. Seed an earlier conversation so session_search has an indexed hit, and also put PARENT_SECRET_WORD in parent.
    const earlierId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: earlierId,
      requestId: randomUUID(),
      message: 'EARLIER_CHAT_TOKEN is stored here.',
    }));
    await settled(core, earlierId);

    const parentId = randomUUID();
    await core.conversations.create({ conversationId: parentId, cwd: project });
    await core.plan.set({ conversationId: parentId, on: true });

    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: randomUUID(),
      message: 'PLAN_TURN_TEST with EARLIER_CHAT_TOKEN in parent',
    }));
    const planSnap = await settled(core, parentId);

    // Explore toolset strictly excludes mutating, process-control, owner-waiting and recursive tools!
    const exploreTools = childToolSets.explore ?? [];
    assert.ok(exploreTools.includes('read') && exploreTools.includes('grep') && exploreTools.includes('find'));
    for (const forbidden of ['write', 'edit', 'bash', 'process_start', 'process_kill', 'process_output', 'todo_write', 'plan_ready', 'ask_owner', 'task', 'connector_call', 'session_search', 'memory_remember', 'memory_revise']) {
      assert.equal(exploreTools.includes(forbidden), false, `explore must not receive ${forbidden}`);
    }

    // In Plan Mode, explore succeeded while general was blocked!
    const taskItems = planSnap.items.filter(i => i.type === 'tool' && i.name === 'task');
    assert.equal(taskItems.length, 2);
    const expItem = taskItems.find(i => i.type === 'tool' && i.callId === 't_exp');
    const genBlockedItem = taskItems.find(i => i.type === 'tool' && i.callId === 't_gen_blocked');
    assert.ok(expItem?.type === 'tool' && expItem.status === 'done' && expItem.output.includes('TARGET_FACT_42'));
    assert.ok(expItem?.type === 'tool' && !expItem.output.includes('PLAN_TURN_TEST'), 'subagent session_search excludes active parent conversation');
    assert.ok(genBlockedItem?.type === 'tool' && genBlockedItem.status === 'error');

    // 2. Turn Plan Mode off -> general subagent runs and writes out.txt, without `task` or `ask_owner` in its tools.
    await core.plan.set({ conversationId: parentId, on: false });
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: randomUUID(),
      message: 'WORK_TURN_TEST',
    }));
    await settled(core, parentId);
    assert.equal(await readFile(join(project, 'out.txt'), 'utf8'), 'written-by-general\n');
    const generalTools = childToolSets.general ?? [];
    assert.ok(generalTools.includes('write') && generalTools.includes('bash'));
    assert.equal(generalTools.includes('task'), false, 'general cannot call task recursively');
    assert.equal(generalTools.includes('ask_owner'), false, 'general cannot call ask_owner');
    for(const name of ['session_search','memory_remember','memory_revise'])assert.equal(generalTools.includes(name),false);

    // 3. Subagent conversations never appear in `conversations.list` or pollute `session_search`!
    const listedIds = (await core.conversations.list({})).conversations.map(c => c.conversationId);
    assert.deepEqual(listedIds.sort(), [earlierId, parentId].sort());
    const sessionHits = (await search('SUBAGENT')).sessions;
    assert.equal(sessionHits.length, 0, 'child conversations are never indexed into session_search');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancelling parent turn aborts subagent and stops only child-spawned processes while preserving parent dev server, and crash recovery resumes subagents idempotently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-cancel-resume-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });

  let holdSubagentStream = false;
  let subagentCalls = 0;

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (lastUser.includes('START_PARENT_SERVER')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 'p_srv',
          name: 'process_start',
          arguments: { command: 'echo $$ > parent.pid; sleep 1000' },
        }));
      } else {
        response.end(streamed('Parent server running.'));
      }
      return;
    }

    if (lastUser.includes('CHILD_BG_AND_HANG')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 'c_srv',
          name: 'process_start',
          arguments: { command: `echo $$ > ${JSON.stringify(join(root, 'child.pid'))}; sleep 1000` },
        }));
        return;
      }
      // Hang after starting child process until parent cancels!
      response.write(`data: ${JSON.stringify({ id: 'h', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Child working…' }, finish_reason: null }] })}\n\n`);
      return;
    }

    if (lastUser.includes('PARENT_CANCEL_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_cancel',
          name: 'task',
          arguments: { kind: 'general', description: 'Child with process', prompt: 'CHILD_BG_AND_HANG' },
        }));
        return;
      }
      response.end(streamed('Unexpected finish'));
      return;
    }

    if (lastUser.includes('CHILD_RECOVERABLE_WORK')) {
      subagentCalls++;
      if (holdSubagentStream) {
        response.write(`data: ${JSON.stringify({ id: 'r', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Halfway' }, finish_reason: null }] })}\n\n`);
        return;
      }
      response.end(streamed('Recovered subagent answer!'));
      return;
    }

    if (lastUser.includes('PARENT_RECOVERY_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_recover',
          name: 'task',
          arguments: { kind: 'explore', description: 'Recoverable explore', prompt: 'CHILD_RECOVERABLE_WORK' },
        }));
        return;
      }
      response.end(streamed(`Final parent answer: ${JSON.stringify(toolMsgs)}`));
      return;
    }

    response.end(streamed('OK'));
  });

  let core = await openCore(root, { env: server.env() });
  let parentPid = 0;
  let childPid = 0;
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

    // 1. Start a long-lived dev server in the parent conversation.
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'START_PARENT_SERVER',
    }));
    await settled(core, convId);
    parentPid = Number((await readFile(join(project, 'parent.pid'), 'utf8')).trim());
    assert.ok(alive(parentPid));

    // 2. Run a subagent that spawns its own background process and hangs; cancel the parent turn!
    const cancelReqId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: cancelReqId,
      message: 'PARENT_CANCEL_TEST',
    }));
    await until(async () => {
      const p = await readFile(join(root, 'child.pid'), 'utf8').then(s => Number(s.trim()), () => 0);
      if (p > 0) childPid = p;
      return childPid > 0 && alive(childPid);
    }, 'child background process started');

    const cancelled = await core.conversations.cancel({ conversationId: convId, requestId: cancelReqId });
    assert.deepEqual(cancelled.outcome, { status: 'cancelled' });
    await until(() => !alive(childPid), 'cancelled subagent process group was cleaned up');
    assert.ok(alive(parentPid), 'parent pre-existing dev server stays alive across subagent cancellation!');

    // 3. Crash/restart recovery while a subagent is mid-flight reuses the same child conversation and completes!
    holdSubagentStream = true;
    const recoverConvId = randomUUID();
    await core.conversations.create({ conversationId: recoverConvId, cwd: project });
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: recoverConvId,
      requestId: randomUUID(),
      message: 'PARENT_RECOVERY_TEST',
    }));
    await until(() => subagentCalls >= 1, 'subagent started before restart');

    await core.close();
    holdSubagentStream = false;
    core = await openCore(root, { env: server.env() });
    const recoveredSnap = await settled(core, recoverConvId);
    assert.ok(recoveredSnap.items.some(i => i.type === 'message' && i.text.includes('Recovered subagent answer!')));
    const recoveredTaskCalls = recoveredSnap.items.filter(i => i.type === 'tool' && i.name === 'task');
    assert.equal(recoveredTaskCalls.length, 1, 'reused the single child task call without duplicating');
  } finally {
    await core.close().catch(() => {});
    if (parentPid) try { process.kill(-parentPid, 'SIGKILL'); } catch {}
    if (childPid) try { process.kill(-childPid, 'SIGKILL'); } catch {}
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('parallel general subagents run in isolated LayerFS 2.0 workspaces, auto-merge clean edits and surface conflicts without overwriting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-layerfs-'));
  const project = join(root, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  await writeFile(join(project, 'shared.txt'), 'base-shared\n');
  await writeFile(join(project, 'keep.txt'), 'unchanged\n');

  let releaseSubA!: () => void;
  let releaseSubB!: () => void;
  const subAReady = new Promise<void>(r => { releaseSubA = r; });
  const subBReady = new Promise<void>(r => { releaseSubB = r; });
  let subAStarted = false;
  let subBStarted = false;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('PARALLEL_SUB_A')) {
      if (!toolMsgs.length) {
        subAStarted = true;
        if (subBStarted) { releaseSubA(); releaseSubB(); }
        await subAReady;
        response.end(toolCalls(
          // Deliberately pass host absolute paths to verify they are remapped into A's LayerFS workspace!
          { id: 'a_w1', name: 'write', arguments: { path: join(project, 'only-a.txt'), content: 'from-a\n' } },
          { id: 'a_w2', name: 'write', arguments: { path: join(project, 'shared.txt'), content: 'shared-from-a\n' } },
        ));
        return;
      }
      response.end(streamed('Subagent A done.'));
      return;
    }

    if (lastUser.includes('PARALLEL_SUB_B')) {
      if (!toolMsgs.length) {
        subBStarted = true;
        if (subAStarted) { releaseSubA(); releaseSubB(); }
        await subBReady;
        response.end(toolCalls(
          { id: 'b_w1', name: 'write', arguments: { path: 'only-b.txt', content: 'from-b\n' } },
          { id: 'b_w2', name: 'write', arguments: { path: 'shared.txt', content: 'shared-from-b\n' } },
          { id: 'b_chk', name: 'bash', arguments: { command: 'test ! -f only-a.txt && echo ISOLATED_FROM_A' } },
        ));
        return;
      }
      const isoOk = JSON.stringify(toolMsgs).includes('ISOLATED_FROM_A');
      response.end(streamed(isoOk ? 'Subagent B done (isolated).' : 'Subagent B saw A!'));
      return;
    }

    if (lastUser.includes('PARENT_PARALLEL_LAYERFS')) {
      if (!toolMsgs.length) {
        response.end(toolCalls(
          { id: 't_par_a', name: 'task', arguments: { kind: 'general', description: 'Parallel worker A', prompt: 'PARALLEL_SUB_A' } },
          { id: 't_par_b', name: 'task', arguments: { kind: 'general', description: 'Parallel worker B', prompt: 'PARALLEL_SUB_B' } },
        ));
        return;
      }
      response.end(streamed('Parent merged parallel tasks.'));
      return;
    }

    response.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = randomUUID();
    await core.conversations.create({ conversationId: convId, cwd: project });

    const reqId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqId,
      message: 'PARENT_PARALLEL_LAYERFS',
    }));
    const snap = await settled(core, convId);

    assert.equal(await readFile(join(project, 'only-a.txt'), 'utf8'), 'from-a\n');
    assert.equal(await readFile(join(project, 'only-b.txt'), 'utf8'), 'from-b\n');

    const sharedContent = await readFile(join(project, 'shared.txt'), 'utf8');
    assert.ok(sharedContent === 'shared-from-a\n' || sharedContent === 'shared-from-b\n');

    const taskItems = snap.items.filter(i => i.type === 'tool' && i.name === 'task');
    assert.equal(taskItems.length, 2);
    const bItem = taskItems.find(i => i.type === 'tool' && i.callId === 't_par_b');
    assert.ok(bItem?.type === 'tool' && bItem.output.includes('Subagent B done (isolated).'));

    const conflicted = taskItems.filter(
      i => i.type === 'tool' && Array.isArray((i.details as { conflictFiles?: string[] } | undefined)?.conflictFiles)
        && ((i.details as { conflictFiles?: string[] }).conflictFiles ?? []).includes('shared.txt'),
    );
    assert.equal(conflicted.length, 1, 'exactly one of the two concurrent writers reported a conflict on shared.txt');
    assert.ok(conflicted[0]!.type === 'tool' && conflicted[0]!.output.includes('LayerFS merge conflicts'));

    const listed = await core.changes.list({ conversationId: convId });
    const turn = listed.turns.find(t => t.requestId === reqId)!;
    assert.ok(turn, 'parent turn has recorded changes');
    const paths = turn.files.map(f => f.displayPath).sort();
    assert.deepEqual(paths, ['only-a.txt', 'only-b.txt', 'shared.txt']);
    assert.ok(turn.files.every(f => f.viaSubagent === true));
  } finally {
    await core.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('single batch task({ tasks }) runs multiple general subagents concurrently on one shared LayerFS snapshot', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-batch-layerfs-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'shared.txt'), 'batch-base\n');

  let releaseA!: () => void;
  let releaseB!: () => void;
  const readyA = new Promise<void>(r => { releaseA = r; });
  const readyB = new Promise<void>(r => { releaseB = r; });
  let startedA = false;
  let startedB = false;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('BATCH_SUB_A')) {
      if (!toolMsgs.length) {
        startedA = true;
        if (startedB) { releaseA(); releaseB(); }
        await readyA;
        response.end(toolCalls(
          { id: 'ba_w1', name: 'write', arguments: { path: join(project, 'batch-a.txt'), content: 'batch-a\n' } },
          { id: 'ba_w2', name: 'write', arguments: { path: join(project, 'shared.txt'), content: 'batch-shared-a\n' } },
        ));
        return;
      }
      response.end(streamed('Batch A complete.'));
      return;
    }

    if (lastUser.includes('BATCH_SUB_B')) {
      if (!toolMsgs.length) {
        startedB = true;
        if (startedA) { releaseA(); releaseB(); }
        await readyB;
        response.end(toolCalls(
          { id: 'bb_w1', name: 'write', arguments: { path: 'batch-b.txt', content: 'batch-b\n' } },
          { id: 'bb_w2', name: 'write', arguments: { path: 'shared.txt', content: 'batch-shared-b\n' } },
          { id: 'bb_chk', name: 'bash', arguments: { command: 'test ! -f batch-a.txt && echo BATCH_ISOLATED' } },
        ));
        return;
      }
      const isoOk = JSON.stringify(toolMsgs).includes('BATCH_ISOLATED');
      response.end(streamed(isoOk ? 'Batch B complete (isolated).' : 'Batch B saw A!'));
      return;
    }

    if (lastUser.includes('PARENT_BATCH_LAYERFS')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_batch_1',
          name: 'task',
          arguments: {
            tasks: [
              { kind: 'general', description: 'Batch worker A', prompt: 'BATCH_SUB_A' },
              { kind: 'general', description: 'Batch worker B', prompt: 'BATCH_SUB_B' },
            ],
          },
        }));
        return;
      }
      response.end(streamed('Parent batch finished.'));
      return;
    }

    response.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = randomUUID();
    await core.conversations.create({ conversationId: convId, cwd: project });

    const reqId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqId,
      message: 'PARENT_BATCH_LAYERFS',
    }));
    const snap = await settled(core, convId);

    assert.equal(await readFile(join(project, 'batch-a.txt'), 'utf8'), 'batch-a\n');
    assert.equal(await readFile(join(project, 'batch-b.txt'), 'utf8'), 'batch-b\n');
    const shared = await readFile(join(project, 'shared.txt'), 'utf8');
    assert.ok(shared === 'batch-shared-a\n' || shared === 'batch-shared-b\n');

    const batchItem = snap.items.find(i => i.type === 'tool' && i.name === 'task' && i.callId === 't_batch_1');
    assert.ok(batchItem?.type === 'tool');
    assert.ok(batchItem.output.includes('Batch A complete.'));
    assert.ok(batchItem.output.includes('Batch B complete (isolated).'));
    assert.ok(batchItem.output.includes('LayerFS merge conflicts'));

    const details = batchItem.details as {
      changedFiles?: string[];
      conflictFiles?: string[];
      tasks?: Array<{ description: string; conflictFiles?: string[] }>;
    };
    assert.equal(details.tasks?.length, 2);
    assert.deepEqual(details.conflictFiles, ['shared.txt']);
    assert.ok(details.changedFiles?.includes('batch-a.txt'));
    assert.ok(details.changedFiles?.includes('batch-b.txt'));
  } finally {
    await core.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('3-way auto-merge combines non-overlapping edits on the same file while surfacing line-level conflict hunks', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-3way-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'multi.txt'), 'top\nmid1\nmid2\nmid3\nbottom\n');
  await writeFile(join(project, 'clash.txt'), 'keep-top\nvalue = 0\nkeep-bot\n');

  let releaseA!: () => void;
  let releaseB!: () => void;
  const readyA = new Promise<void>(r => { releaseA = r; });
  const readyB = new Promise<void>(r => { releaseB = r; });
  let startedA = false;
  let startedB = false;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('MERGE_SUB_A')) {
      if (!toolMsgs.length) {
        startedA = true;
        if (startedB) { releaseA(); releaseB(); }
        await readyA;
        response.end(toolCalls(
          { id: 'ma1', name: 'write', arguments: { path: 'multi.txt', content: 'top-from-A\nmid1\nmid2\nmid3\nbottom\n' } },
          { id: 'ma2', name: 'write', arguments: { path: 'clash.txt', content: 'keep-top\nvalue = 1\nkeep-bot\n' } },
        ));
        return;
      }
      response.end(streamed('Merge A done.'));
      return;
    }

    if (lastUser.includes('MERGE_SUB_B')) {
      if (!toolMsgs.length) {
        startedB = true;
        if (startedA) { releaseA(); releaseB(); }
        await readyB;
        response.end(toolCalls(
          { id: 'mb1', name: 'write', arguments: { path: 'multi.txt', content: 'top\nmid1\nmid2\nmid3\nbottom-from-B\n' } },
          { id: 'mb2', name: 'write', arguments: { path: 'clash.txt', content: 'keep-top\nvalue = 2\nkeep-bot\n' } },
        ));
        return;
      }
      response.end(streamed('Merge B done.'));
      return;
    }

    if (lastUser.includes('PARENT_3WAY')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_3way',
          name: 'task',
          arguments: {
            tasks: [
              { kind: 'general', description: 'Edit top', prompt: 'MERGE_SUB_A' },
              { kind: 'general', description: 'Edit bottom', prompt: 'MERGE_SUB_B' },
            ],
          },
        }));
        return;
      }
      response.end(streamed('3-way complete.'));
      return;
    }

    response.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = randomUUID();
    await core.conversations.create({ conversationId: convId, cwd: project });
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'PARENT_3WAY',
    }));
    const snap = await settled(core, convId);

    // Non-overlapping edits on multi.txt were automatically 3-way merged!
    assert.equal(await readFile(join(project, 'multi.txt'), 'utf8'), 'top-from-A\nmid1\nmid2\nmid3\nbottom-from-B\n');
    // Same-line clash on clash.txt preserved the first writer and surfaced conflict markers!
    const clash = await readFile(join(project, 'clash.txt'), 'utf8');
    assert.ok(clash === 'keep-top\nvalue = 1\nkeep-bot\n' || clash === 'keep-top\nvalue = 2\nkeep-bot\n');

    const item = snap.items.find(i => i.type === 'tool' && i.callId === 't_3way');
    assert.ok(item?.type === 'tool');
    assert.ok(item.output.includes('LayerFS 3-way auto-merged cleanly'));
    assert.ok(item.output.includes('<<<<<<<'));
    assert.ok(item.output.includes('>>>>>>>'));
    const details = item.details as { mergedFiles?: string[]; conflictFiles?: string[] };
    assert.deepEqual(details.mergedFiles, ['multi.txt']);
    assert.deepEqual(details.conflictFiles, ['clash.txt']);
  } finally {
    await core.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('speculative dry_run racing stages competing branches without touching host, then applies winner and discards loser', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-race-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'app.txt'), 'original\n');

  let winnerBranch = '';
  let loserBranch = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    if (lastUser.includes('RACE_PLAN_A')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({ id: 'ra1', name: 'write', arguments: { path: 'app.txt', content: 'solution-A\n' } }));
        return;
      }
      response.end(streamed('Plan A ready.'));
      return;
    }

    if (lastUser.includes('RACE_PLAN_B')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({ id: 'rb1', name: 'write', arguments: { path: 'app.txt', content: 'solution-B\n' } }));
        return;
      }
      response.end(streamed('Plan B ready.'));
      return;
    }

    if (lastUser.includes('PARENT_RACE')) {
      if (toolMsgs.length === 0) {
        response.end(toolCalls({
          id: 't_race',
          name: 'task',
          arguments: {
            tasks: [
              { kind: 'general', mode: 'dry_run', description: 'Plan A', prompt: 'RACE_PLAN_A' },
              { kind: 'general', mode: 'dry_run', description: 'Plan B', prompt: 'RACE_PLAN_B' },
            ],
          },
        }));
        return;
      }
      if (toolMsgs.length === 1) {
        // Host must still be completely untouched after dry_run!
        const hostContent = await readFile(join(project, 'app.txt'), 'utf8');
        assert.equal(hostContent, 'original\n');
        const text = JSON.stringify(toolMsgs[0]);
        const matches = [...text.matchAll(/staged on branch `(t-[0-9a-f]+)`/g)].map(m => m[1]!);
        const unique = [...new Set(matches)];
        winnerBranch = unique[0]!;
        loserBranch = unique[1]!;
        response.end(toolCalls(
          { id: 't_apply', name: 'task', arguments: { action: 'apply', branch: winnerBranch } },
          { id: 't_discard', name: 'task', arguments: { action: 'discard', branch: loserBranch } },
        ));
        return;
      }
      response.end(streamed('Applied winner and discarded loser.'));
      return;
    }

    response.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = randomUUID();
    await core.conversations.create({ conversationId: convId, cwd: project });
    const reqId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqId,
      message: 'PARENT_RACE',
    }));
    await settled(core, convId);

    assert.ok(winnerBranch.startsWith('t-'));
    assert.ok(loserBranch.startsWith('t-'));
    assert.equal(await readFile(join(project, 'app.txt'), 'utf8'), 'solution-A\n');

    const listed = await core.changes.list({ conversationId: convId });
    const turn = listed.turns.find(item => item.requestId === reqId)!;
    assert.ok(turn.files.some(f => f.displayPath === 'app.txt'));
  } finally {
    await core.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('persistent project LayerFS Store warms up on subsequent turns and syncs incremental host edits', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-warm-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'a.txt'), 'v1\n');

  const manager = new TurnWorkspaceManager(() => root);
  try {
    // 1st acquire: cold build.
    const l1 = await manager.acquire({ turnKey: 'turn-1', projectCwd: project, branch: 'b-cold' });
    assert.equal(l1.warmStart, false);
    assert.equal(await readFile(join(l1.mountPath, 'a.txt'), 'utf8'), 'v1\n');
    await l1.release();

    // 2nd acquire with no host changes: warm start with 0 synced files!
    const l2 = await manager.acquire({ turnKey: 'turn-2', projectCwd: project, branch: 'b-warm-0' });
    assert.equal(l2.warmStart, true);
    assert.equal(l2.syncedFiles, 0);
    await l2.release();

    // Modify 1 file on host -> 3rd acquire incrementally syncs just that 1 file!
    await writeFile(join(project, 'a.txt'), 'v2-from-host\n');
    const l3 = await manager.acquire({ turnKey: 'turn-3', projectCwd: project, branch: 'b-warm-1' });
    assert.equal(l3.warmStart, true);
    assert.equal(l3.syncedFiles, 1);
    assert.equal(await readFile(join(l3.mountPath, 'a.txt'), 'utf8'), 'v2-from-host\n');
    await l3.release();
  } finally {
    await manager.cleanupAll({ removePersistentStores: true });
    await rm(root, { recursive: true, force: true });
  }
});
